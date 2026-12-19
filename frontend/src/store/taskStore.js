import { create } from 'zustand';
import { api, clearApiCacheForCurrentUser } from '../utils/api';
import { getAllQueued, removeQueued, incrementRetry } from '../utils/offlineQueue';
import { useGroupStore } from './groupStore';
import { getSeriesParentId, belongsToSeries } from '../lib/taskSeries';
import { excludeOccurrence, excludeSeries } from '../lib/recurrenceExpand';

const TASK_CACHE_KEY = 'beequ_tasks_cache_v1';
const TASK_RANGE_CACHE_KEY = 'beequ_tasks_range_cache_v3';

function getTasksCacheKey() {
  try {
    const token = localStorage.getItem('token') || 'anon';
    return `${TASK_CACHE_KEY}:${token.slice(0, 24)}`;
  } catch {
    return `${TASK_CACHE_KEY}:anon`;
  }
}

function getTaskRangesCacheKey() {
  try {
    const token = localStorage.getItem('token') || 'anon';
    return `${TASK_RANGE_CACHE_KEY}:${token.slice(0, 24)}`;
  } catch {
    return `${TASK_RANGE_CACHE_KEY}:anon`;
  }
}

const TASK_RANGE_CACHE_MAX_AGE_MS = 5 * 60 * 1000;
const TASK_RANGE_CACHE_MAX_ENTRIES = 12;
const TASK_RANGE_CACHE_PERSIST_MS = 90 * 24 * 60 * 60 * 1000;
const QUICK_UNDO_FIELDS = new Set(['title', 'description', 'date', 'date_end', 'time', 'time_end', 'priority', 'category_id', 'reminder_at', 'type']);
const pendingTaskDeletes = new Map();
// Zusaetzliche IDs, die aktuell geloescht/dismissed werden (auch ohne Timer).
// Verhindert, dass parallele Refetches eine bereits optimistisch entfernte
// Task wieder einblenden, bevor der Server-Delete durch ist.
const pendingDeleteIds = new Set();

function isPendingDelete(id) {
  const key = String(id);
  return pendingDeleteIds.has(key) || pendingTaskDeletes.has(key);
}

function stripPendingDeletes(tasks) {
  if (!Array.isArray(tasks)) return tasks;
  if (pendingDeleteIds.size === 0 && pendingTaskDeletes.size === 0) return tasks;
  return tasks.filter((t) => !isPendingDelete(t?.id));
}

function readCachedTasks() {
  try {
    const raw = localStorage.getItem(getTasksCacheKey());
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeCachedTasks(tasks) {
  try {
    localStorage.setItem(getTasksCacheKey(), JSON.stringify(Array.isArray(tasks) ? tasks : []));
  } catch {
    // ignore quota/security errors
  }
}

function readCachedTaskRanges() {
  try {
    const raw = localStorage.getItem(getTaskRangesCacheKey());
    const parsed = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const now = Date.now();
    return Object.fromEntries(
      Object.entries(parsed).filter(([, entry]) => {
        if (!entry || typeof entry !== 'object') return false;
        if (!Array.isArray(entry.tasks)) return false;
        if (typeof entry.fetchedAt !== 'number') return false;
        return now - entry.fetchedAt <= TASK_RANGE_CACHE_PERSIST_MS;
      })
    );
  } catch {
    return {};
  }
}

function writeCachedTaskRanges(rangeCache) {
  try {
    const normalized = Object.entries(rangeCache || {})
      .filter(([, entry]) => entry && Array.isArray(entry.tasks) && typeof entry.fetchedAt === 'number')
      .sort((a, b) => b[1].fetchedAt - a[1].fetchedAt)
      .slice(0, TASK_RANGE_CACHE_MAX_ENTRIES);
    localStorage.setItem(getTaskRangesCacheKey(), JSON.stringify(Object.fromEntries(normalized)));
  } catch {
    // ignore quota/security errors
  }
}

// Behält die Daten (zum sofortigen Anzeigen), markiert sie aber als veraltet:
// getCachedTasksRange liefert sie dann nicht mehr als "frisch", der nächste
// fetchTasksRange lädt also neu vom Server.
function markRangesStale(rangeCache) {
  return Object.fromEntries(
    Object.entries(rangeCache || {}).map(([key, entry]) => [key, { ...entry, stale: true }])
  );
}

function buildNextRangeCache(prevCache, key, tasks) {
  const now = Date.now();
  const next = {
    ...(prevCache || {}),
    [key]: { tasks: Array.isArray(tasks) ? tasks : [], fetchedAt: now },
  };

  return Object.fromEntries(
    Object.entries(next)
      .filter(([, entry]) => now - (entry.fetchedAt || 0) <= TASK_RANGE_CACHE_PERSIST_MS)
      .sort((a, b) => b[1].fetchedAt - a[1].fetchedAt)
      .slice(0, TASK_RANGE_CACHE_MAX_ENTRIES)
  );
}

function emitTasksChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('beequ:tasks-changed'));
  }
}

function buildTaskRestorePayload(task) {
  if (!task) return null;

  return {
    title: task.title,
    description: task.description || '',
    date: task.date || null,
    date_end: task.date_end || null,
    time: task.time || null,
    time_end: task.time_end || null,
    priority: task.priority || 'medium',
    category_id: task.category_id || null,
    reminder_at: task.reminder_at || null,
    recurrence_rule: task.recurrence_rule || null,
    recurrence_interval: task.recurrence_interval || null,
    recurrence_end: task.recurrence_end || null,
    group_id: task.group_id || null,
    group_category_id: task.group_category_id || null,
    visibility: task.visibility || 'private',
    permissions: task.permissions || null,
    type: task.type || 'task',
  };
}

function buildCategoryRestorePayload(category) {
  if (!category) return null;

  return {
    name: category.name,
    color: category.color || '#007AFF',
    icon: category.icon || 'folder',
  };
}

function buildTaskUpdateRevertPayload(previousTask, updates) {
  if (!previousTask || !updates) return null;

  return Object.keys(updates).reduce((acc, key) => {
    acc[key] = Object.prototype.hasOwnProperty.call(previousTask, key) ? previousTask[key] : null;
    return acc;
  }, {});
}

function isUndoableTaskUpdate(previousTask, updates, options = {}) {
  if (!previousTask || !updates) return false;
  if (options.undoable === false) return false;
  if (options.undoable === true) return true;

  const keys = Object.keys(updates);
  if (keys.length === 0 || keys.length > 4) return false;
  return keys.every((key) => QUICK_UNDO_FIELDS.has(key));
}

function restoreTaskAtIndex(tasks, task, index) {
  const list = Array.isArray(tasks) ? [...tasks] : [];
  const safeIndex = Math.max(0, Math.min(Number.isInteger(index) ? index : list.length, list.length));
  list.splice(safeIndex, 0, task);
  return list;
}

export const useTaskStore = create((set, get) => ({
  tasks: readCachedTasks(),
  rangeCache: readCachedTaskRanges(),
  taskSummary: { open: 0, completed: 0, today: 0, urgent: 0 },
  categories: [],
  loading: false,
  error: null,
  lastTasksFetchAt: 0,
  lastTasksFetchKey: '',
  filter: { category: null, priority: null, completed: null, search: '', source: 'all' },
  toasts: [],

  // Toast management
  addToast: (message, type = 'success', options = {}) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const duration = typeof options.duration === 'number' ? options.duration : 4000;
    const hasAction = !!(options.actionLabel && typeof options.onAction === 'function');
    const norm = (m) => String(m ?? '').replace(/^[^\p{L}\p{N}]+/u, '').trim().toLowerCase();
    const isSaved = (m) => /gespeichert/.test(norm(m));
    const current = get().toasts;
    // Doppelte Meldungen vermeiden: gleicher Text schon sichtbar, oder ein
    // schlichtes „Gespeichert“ neben „Änderung gespeichert – Rückgängig“.
    if (!hasAction && current.some((t) => norm(t.message) === norm(message))) return;
    if (!hasAction && type !== 'error' && isSaved(message) && current.some((t) => t.onAction && isSaved(t.message))) return;
    const pruned = hasAction && isSaved(message)
      ? current.filter((t) => t.onAction || !isSaved(t.message))
      : current;
    const toast = {
      id,
      message,
      type,
      duration,
      actionLabel: options.actionLabel || null,
      onAction: typeof options.onAction === 'function' ? options.onAction : null,
    };
    // Höchstens 3 gleichzeitig – die älteste fällt weg.
    set({ toasts: [...pruned, toast].slice(-3) });
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, duration);
  },
  removeToast: (id) => {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },
  restoreDeletedTask: async (task) => {
    const payload = buildTaskRestorePayload(task);
    if (!payload) return false;

    try {
      const data = await api.createTask(payload);
      const restored = Array.isArray(data.created_tasks) && data.created_tasks.length > 0
        ? data.created_tasks
        : [data.task];
      set((s) => ({ tasks: [...restored, ...s.tasks], rangeCache: {} }));
      writeCachedTaskRanges({});
      emitTasksChanged();
      get().addToast('Löschen rückgängig gemacht');
      return true;
    } catch (err) {
      get().addToast('Wiederherstellen fehlgeschlagen', 'error');
      return false;
    }
  },
  restoreDeletedCategory: async (category, affectedTasks = []) => {
    const payload = buildCategoryRestorePayload(category);
    if (!payload) return false;

    try {
      const data = await api.createCategory(payload);
      const restoredCategory = data.category;
      const restoredTasks = [];

      for (const task of affectedTasks) {
        try {
          const updated = await api.updateTask(task.id, { category_id: restoredCategory.id });
          if (updated?.task) restoredTasks.push(updated.task);
        } catch {
          // keep restoring remaining tasks even if one fails
        }
      }

      set((s) => ({
        categories: [...s.categories, restoredCategory].sort((a, b) => a.name.localeCompare(b.name)),
        tasks: s.tasks.map((task) => restoredTasks.find((item) => String(item.id) === String(task.id)) || task),
        rangeCache: {},
      }));
      writeCachedTaskRanges({});
      emitTasksChanged();
      get().addToast('Kategorie wiederhergestellt');
      return true;
    } catch (err) {
      get().addToast('Kategorie konnte nicht wiederhergestellt werden', 'error');
      return false;
    }
  },
  restoreTaskCompletion: async (taskId) => {
    try {
      const data = await api.toggleTask(taskId);
      set((s) => ({
        tasks: s.tasks.map((task) => (String(task.id) === String(taskId) ? data.task : task)),
        rangeCache: {},
      }));
      writeCachedTaskRanges({});
      emitTasksChanged();
      get().addToast('Erledigt rückgängig gemacht');
      return true;
    } catch (err) {
      get().addToast('Rückgängig fehlgeschlagen', 'error');
      return false;
    }
  },

  // Task CRUD
  fetchTasks: async (params = {}, options = {}) => {
    const fetchKey = JSON.stringify(params || {});
    const now = Date.now();
    const maxAgeMs = 15000;
    const force = options?.force === true;
    const sameParams = get().lastTasksFetchKey === fetchKey;
    const stillFresh = now - (get().lastTasksFetchAt || 0) < maxAgeMs;

    if (!force && sameParams && stillFresh) {
      return;
    }

    set({ loading: get().tasks.length === 0, error: null });
    try {
      // Keep one canonical task source for dashboard/calendar sync.
      // Only explicit lite mode may use the dashboard endpoint.
      const useDashboardEndpoint = params?.lite === 'true' || params?.lite === true;
      const requestParams = { ...params };
      delete requestParams.dashboard;
      // fresh: Server-Zwischenspeicher umgehen (z. B. nach einem Realtime-Ping,
      // wenn ein anderes Mitglied etwas geaendert hat). Nicht Teil von fetchKey.
      if (options?.fresh === true) requestParams.fresh = '1';
      const data = useDashboardEndpoint ? await api.getDashboardTasks(requestParams) : await api.getTasks(requestParams);
      // Optimistisch geloeschte Tasks aus dem Server-Response herausfiltern,
      // damit ein paralleler Refetch keine bereits entfernte Task wieder einblendet.
      const filteredTasks = stripPendingDeletes(data.tasks);
      // Kalender-Ausschnitte NICHT wegwerfen, nur als veraltet markieren:
      // der Kalender zeigt sie beim Öffnen sofort an und lädt im Hintergrund nach.
      const staleRanges = markRangesStale(get().rangeCache);
      set({
        tasks: filteredTasks,
        rangeCache: staleRanges,
        loading: false,
        lastTasksFetchAt: Date.now(),
        lastTasksFetchKey: fetchKey,
        ...(useDashboardEndpoint ? { dashboardHasMore: data?.has_more === true } : {}),
      });
      writeCachedTasks(filteredTasks);
      writeCachedTaskRanges(staleRanges);
    } catch (err) {
      set({ error: err.message, loading: false });
    }
  },

  // Alle Aufgaben-Caches verwerfen und Home/Kalender sofort neu laden lassen
  // (z. B. nach einem Gruppenbeitritt: die Gruppeneintraege muessen sofort
  // erscheinen). Kalender-Ausschnitte werden als veraltet markiert, damit sie
  // auch beim naechsten Oeffnen frisch geladen werden.
  invalidateTaskCaches: () => {
    const staleRanges = markRangesStale(get().rangeCache);
    set({ rangeCache: staleRanges, lastTasksFetchKey: '', lastTasksFetchAt: 0 });
    writeCachedTaskRanges(staleRanges);
    emitTasksChanged();
  },

  // Felder eines Eintrags nur lokal aktualisieren (z. B. Abstimmungszahlen
  // direkt nach dem Abstimmen), in Liste UND Kalender-Ausschnitten – so zeigt
  // die Uebersicht sofort dieselben Werte wie die Detailansicht.
  patchTaskLocal: (taskId, patch) => {
    if (taskId == null || !patch) return;
    const id = String(taskId);
    const apply = (t) => (t && String(t.id) === id ? { ...t, ...patch } : t);
    const nextTasks = get().tasks.map(apply);
    const nextRanges = {};
    Object.entries(get().rangeCache || {}).forEach(([key, entry]) => {
      nextRanges[key] = entry && Array.isArray(entry.tasks) ? { ...entry, tasks: entry.tasks.map(apply) } : entry;
    });
    set({ tasks: nextTasks, rangeCache: nextRanges });
    writeCachedTasks(nextTasks);
    writeCachedTaskRanges(nextRanges);
    // Kein emitTasksChanged: das wuerde Kalender/Liste komplett neu laden.
  },

  // Aus einer Gruppe entfernt / Gruppe verlassen oder aufgeloest: alle
  // Eintraege dieser Gruppe SOFORT aus Liste, Kalender-Ausschnitten und den
  // gespeicherten Caches werfen – nicht erst nach dem Nachladen.
  purgeGroupTasks: (groupId) => {
    if (groupId == null || groupId === '') return;
    const gid = String(groupId);
    const keep = (t) => !(t && t.group_id != null && String(t.group_id) === gid);
    const nextTasks = get().tasks.filter(keep);
    const nextRanges = {};
    Object.entries(get().rangeCache || {}).forEach(([key, entry]) => {
      nextRanges[key] = entry && Array.isArray(entry.tasks)
        ? { ...entry, tasks: entry.tasks.filter(keep), stale: true }
        : entry;
    });
    set({ tasks: nextTasks, rangeCache: nextRanges, lastTasksFetchKey: '', lastTasksFetchAt: 0 });
    writeCachedTasks(nextTasks);
    writeCachedTaskRanges(nextRanges);
    try { clearApiCacheForCurrentUser(); } catch { /* ignore */ }
    emitTasksChanged();
  },

  // Letzter bekannter Stand eines Kalender-Ausschnitts, egal wie alt
  // (nur zum sofortigen Anzeigen; frische Daten kommen über fetchTasksRange).
  getStaleTasksRange: (start, end) => {
    const key = `${String(start).slice(0, 10)}|${String(end).slice(0, 10)}`;
    const entry = get().rangeCache[key];
    return entry && Array.isArray(entry.tasks) ? stripPendingDeletes(entry.tasks) : null;
  },

  getCachedTasksRange: (start, end, maxAgeMs = 30000) => {
    const key = `${String(start).slice(0, 10)}|${String(end).slice(0, 10)}`;
    const entry = get().rangeCache[key];
    if (!entry || entry.stale) return null;
    if (Date.now() - (entry.fetchedAt || 0) > maxAgeMs) return null;
    return Array.isArray(entry.tasks) ? entry.tasks : null;
  },

  primeTasksRangeCache: (start, end, tasks) => {
    const key = `${String(start).slice(0, 10)}|${String(end).slice(0, 10)}`;
    const filteredTasks = stripPendingDeletes(tasks);
    set((s) => {
      const rangeCache = buildNextRangeCache(s.rangeCache, key, filteredTasks);
      writeCachedTaskRanges(rangeCache);
      return { rangeCache };
    });
  },

  fetchTasksRange: async (start, end, options = {}) => {
    const key = `${String(start).slice(0, 10)}|${String(end).slice(0, 10)}`;
    const force = options?.force === true;
    const cached = get().getCachedTasksRange(start, end, options?.maxAgeMs ?? 30000);
    if (!force && cached) {
      return cached;
    }

    try {
      const data = await api.getTasksRange(start, end);
      const filteredTasks = stripPendingDeletes(data.tasks);
      set((s) => {
        const rangeCache = buildNextRangeCache(s.rangeCache, key, filteredTasks);
        writeCachedTaskRanges(rangeCache);
        return { rangeCache };
      });
      return filteredTasks;
    } catch (err) {
      set({ error: err.message });
      const startDay = String(start).slice(0, 10);
      const endDay = String(end).slice(0, 10);
      const state = get();
      const rangeTasks = Object.values(state.rangeCache || {}).flatMap((entry) => entry.tasks || []);
      const cachedTasks = [...(state.tasks || []), ...rangeTasks].filter((task) => {
        if (!task?.date) return false;
        const taskStart = String(task.date).slice(0, 10);
        const taskEnd = String(task.date_end || task.date).slice(0, 10);
        return taskStart <= endDay && taskEnd >= startDay;
      });
      const uniqueTasks = new Map(cachedTasks.map((task) => [String(task.id), task]));
      return stripPendingDeletes([...uniqueTasks.values()].sort((a, b) => {
        const dateCompare = String(a.date).slice(0, 10).localeCompare(String(b.date).slice(0, 10));
        if (dateCompare !== 0) return dateCompare;
        return String(a.time || '').localeCompare(String(b.time || ''));
      }));
    }
  },

  fetchTasksSummary: async () => {
    try {
      const data = await api.getTasksSummary();
      set({
        taskSummary: {
          open: Number(data.open || 0),
          completed: Number(data.completed || 0),
          today: Number(data.today || 0),
          urgent: Number(data.urgent || 0),
        },
      });
      return data;
    } catch (err) {
      set({ error: err.message });
      return null;
    }
  },

  createTask: async (task) => {
    try {
      const data = await api.createTask(task);

      // Offline: task wurde in Queue eingereiht → optimistisch als Platzhalter einfügen
      if (data?.__queued) {
        const tempTask = {
          id: data.tempId,
          ...task,
          completed: false,
          __offline: true,
        };
        set((s) => ({ tasks: [tempTask, ...s.tasks], rangeCache: {} }));
        writeCachedTaskRanges({});
        get().addToast('Offline gespeichert – wird synchronisiert sobald du online bist', 'info');
        return { task: tempTask };
      }

      const created = Array.isArray(data.created_tasks) && data.created_tasks.length > 0
        ? data.created_tasks
        : [data.task];
      // WICHTIG: lastTasksFetchKey/At hier (vor emitTasksChanged) reseten,
      // damit Subscriber die ohne {force:true} fetchen wuerden, garantiert
      // einen frischen Server-Roundtrip machen und nicht versehentlich den
      // stillFresh-Skip ausloesen (Symptom war: neuer Termin/Aufgabe
      // erscheint erst nach App-Neustart oder manuellem Refresh).
      set((s) => ({
        tasks: [...created, ...s.tasks],
        rangeCache: {},
        lastTasksFetchKey: '',
        lastTasksFetchAt: 0,
      }));
      writeCachedTaskRanges({});
      emitTasksChanged();
      const groupMsg = data.group?.name ? ` · Gruppe: ${data.group.name}` : '';
      const recurrenceMsg = (data.created_count || 0) > 1
        ? ` · ${data.created_count} Termine erstellt`
        : '';
      const typeMsg = task.type === 'event' ? '📅 Termin' : '✅ Aufgabe';
      get().addToast(`${typeMsg} erstellt${groupMsg}${recurrenceMsg}`);
      return data;
    } catch (err) {
      get().addToast(err.message, 'error');
      return null;
    }
  },

  /**
   * Offline-Queue abspielen: alle wartenden Requests an die API senden.
   * Wird aufgerufen sobald die App wieder online ist.
   */
  syncOfflineQueue: async () => {
    const entries = await getAllQueued();
    if (entries.length === 0) return;

    get().addToast(`${entries.length} Offline-Änderung(en) werden synchronisiert…`, 'info');

    for (const entry of entries) {
      try {
        // Direkt per fetch ohne nochmal in Queue einzureihen
        const token = localStorage.getItem('token');
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers['Authorization'] = `Bearer ${token}`;

        const res = await fetch(`/api${entry.endpoint}`, {
          method: entry.method,
          headers,
          body: entry.body ? JSON.stringify(entry.body) : undefined,
        });

        if (res.ok) {
          await removeQueued(entry.id);
          // Temp-Task aus Store entfernen wenn vorhanden (wird durch fetchTasks ersetzt)
          if (entry.tempId) {
            set((s) => ({ tasks: s.tasks.filter((t) => t.id !== entry.tempId) }));
          }
        } else if (res.status === 401) {
          // Auth-Fehler: Queue leeren macht keinen Sinn
          break;
        } else {
          await incrementRetry(entry.id);
        }
      } catch {
        await incrementRetry(entry.id);
      }
    }

    // Tasks neu laden um echte IDs zu bekommen
    await get().fetchTasks({ dashboard: 'true' }, { force: true });
    get().addToast('Offline-Änderungen synchronisiert');
  },

  aiCreateTask: async (input) => {
    try {
      // Step 1: Classify intent
      const smart = await api.smartAction(input);

      // Delete
      if (smart.intent === 'delete') {
        if (smart.success && smart.deleted_task) {
          set((s) => ({ tasks: s.tasks.filter((t) => t.id !== smart.deleted_task.id && t.recurrence_parent_id !== smart.deleted_task.id), rangeCache: {} }));
          writeCachedTaskRanges({});
          get().addToast(smart.message);
        } else {
          get().addToast(smart.message, 'error');
        }
        return smart;
      }

      // Move
      if (smart.intent === 'move') {
        if (smart.success && smart.task) {
          set((s) => ({
            tasks: s.tasks.map((t) => t.id === smart.task.id ? { ...t, ...smart.task } : t),
            rangeCache: {},
          }));
          writeCachedTaskRanges({});
          get().addToast(smart.message);
        } else {
          get().addToast(smart.message, 'error');
        }
        return smart;
      }

      // Update
      if (smart.intent === 'update') {
        if (smart.success && smart.task) {
          set((s) => ({
            tasks: s.tasks.map((t) => t.id === smart.task.id ? { ...t, ...smart.task } : t),
            rangeCache: {},
          }));
          writeCachedTaskRanges({});
          get().addToast(smart.message);
        } else {
          get().addToast(smart.message, 'error');
        }
        return smart;
      }

      // Attach – return task info so frontend can open file picker
      if (smart.intent === 'attach') {
        if (smart.success && smart.task) {
          get().addToast(smart.message);
        } else {
          get().addToast(smart.message, 'error');
        }
        return smart;
      }

      // Query – return answer for UI to display as chat bubble
      if (smart.intent === 'query') {
        return smart;
      }

      // Create (default / redirect)
      const data = await api.parseAndCreateTask(input);
      const created = Array.isArray(data.created_tasks) && data.created_tasks.length > 0
        ? data.created_tasks
        : [data.task];
      set((s) => ({ tasks: [...created, ...s.tasks], rangeCache: {} }));
      writeCachedTaskRanges({});
      emitTasksChanged();
      const cat = data.parsed.category ? ` → ${data.parsed.category}` : '';
      const range = data.parsed.date_end ? ` (${data.parsed.date} bis ${data.parsed.date_end})` : '';
      const shared = data.shared_with && data.shared_with.length > 0
        ? ` 👥 Geteilt mit ${data.shared_with.join(', ')}`
        : '';
      const groupMsg = data.group ? ` 📋 Gruppe: ${data.group.name}` : '';
      const recMsg = (data.created_count || 0) > 1
        ? ` 🔄 ${data.created_count} Termine erstellt`
        : (data.parsed.recurrence_rule ? ' 🔄 Wiederkehrend' : '');
      const shareErr = data.parsed.share_error ? `\n⚠️ ${data.parsed.share_error}` : '';
      get().addToast(`"${data.parsed.title}"${cat}${range}${shared}${groupMsg}${recMsg} gespeichert${shareErr}`);
      if (data.conflict_info?.has_conflict) {
        get().addToast(data.conflict_info.message, 'error');
      }
      return data;
    } catch (err) {
      get().addToast(err.message || 'Fehler', 'error');
      return null;
    }
  },

  aiParseOnly: async (input) => {
    try {
      const data = await api.parseInput(input);
      return data.parsed;
    } catch (err) {
      get().addToast(err.message, 'error');
      return null;
    }
  },

  updateTask: async (id, updates, options = {}) => {
    const previousTask = get().tasks.find((t) => String(t.id) === String(id));
    try {
      console.log(`[taskStore] Updating task ${id} with:`, updates);
      const data = await api.updateTask(id, updates);
      console.log(`[taskStore] Update successful, got:`, data.task);
      
      // Update store immediately (optimistic update)
      set((s) => ({
        tasks: s.tasks.map((t) => (t.id === id ? { ...t, ...data.task } : t)),
        rangeCache: {},
      }));
      writeCachedTaskRanges({});
      
      // Reset fetch cache to force next load from server (ensures consistency)
      set({ lastTasksFetchKey: '', lastTasksFetchAt: 0 });
      console.log(`[taskStore] Invalidated fetch cache, next load will fetch fresh data`);
      emitTasksChanged();

      if (isUndoableTaskUpdate(previousTask, updates, options)) {
        const revertPayload = buildTaskUpdateRevertPayload(previousTask, updates);
        if (revertPayload) {
          get().addToast(options.toastMessage || 'Änderung gespeichert', 'info', {
            actionLabel: 'Rückgängig',
            duration: 6000,
            onAction: async () => {
              const reverted = await get().updateTask(id, revertPayload, { undoable: false, silentSuccess: true });
              if (reverted) {
                get().addToast('Bearbeitung rückgängig gemacht');
              }
            },
          });
        }
      }
      
      const current = get().tasks.find((t) => t.id === id);
      return current || data.task;
    } catch (err) {
      console.error('[taskStore] updateTask error:', err);
      get().addToast(err.message, 'error');
      // On error: also reset cache to ensure fresh data on retry
      set({ lastTasksFetchKey: '', lastTasksFetchAt: 0 });
      return null;
    }
  },

  toggleTask: async (id) => {
    const previousTask = get().tasks.find((task) => String(task.id) === String(id));
    // Optimistic update
    set((s) => ({
      tasks: s.tasks.map((t) =>
        t.id === id ? { ...t, completed: !t.completed } : t
      ),
      rangeCache: {},
    }));
    writeCachedTaskRanges({});
    try {
      const data = await api.toggleTask(id);
      let tasks = get().tasks.map((t) => (t.id === id ? data.task : t));
      // If a recurring task generated a next occurrence, add it
      if (data.nextTask) {
        tasks = [data.nextTask, ...tasks];
      }
      set({ tasks, rangeCache: {} });
      writeCachedTaskRanges({});
      emitTasksChanged();
      const task = data.task;
      if (task.completed && data.nextTask) {
        get().addToast('Erledigt. Nächste Wiederholung erstellt');
      } else if (task.completed && previousTask) {
        get().addToast('Als erledigt markiert', 'info', {
          actionLabel: 'Rückgängig',
          duration: 6000,
          onAction: async () => {
            await get().restoreTaskCompletion(task.id);
          },
        });
      } else {
        get().addToast(task.completed ? 'Erledigt' : 'Wieder offen');
      }
      return data.task;
    } catch (err) {
      // Revert
      set((s) => ({
        tasks: s.tasks.map((t) =>
          t.id === id ? { ...t, completed: !t.completed } : t
        ),
      }));
      get().addToast(err.message, 'error');
      return null;
    }
  },

  reorderTasks: async (taskIds) => {
    try {
      await api.reorderTasks(taskIds);
      emitTasksChanged();
    } catch (err) {
      get().addToast(err.message, 'error');
    }
  },

  deleteTask: async (id, options = {}) => {
    const key = String(id);
    const prev = get().tasks;
    const deletedTaskIndex = prev.findIndex((task) => String(task.id) === key);
    const deletedTask = deletedTaskIndex >= 0 ? prev[deletedTaskIndex] : null;
    if (pendingTaskDeletes.has(key)) return;

    const mode = options.mode || null; // 'full' | 'dismiss' | null

    // Kalender-Vorschau (lokal berechnete Serien-Vorkommen) soll Geloeschtes
    // nicht kurz wieder einblenden, bis der Server geantwortet hat.
    try {
      const seriesSource = options.task || deletedTask || { id };
      const seriesOfTask = getSeriesParentId(seriesSource);
      if (seriesOfTask) {
        if (mode === 'series' || mode === 'series_dismiss' || key === String(seriesOfTask)) {
          excludeSeries(seriesOfTask);
        } else {
          const occDate = seriesSource.date || (key.startsWith('v_') ? key.split('_').pop() : null);
          if (occDate) excludeOccurrence(seriesOfTask, occDate);
        }
      }
    } catch { /* nur Vorschau */ }

    // ───────────────────────────────────────────────────────────────
    // GANZE SERIE: 'series' (fuer alle loeschen) bzw. 'series_dismiss'
    // (nur aus dem eigenen Kalender). Entfernt Vorlage + alle Vorkommen
    // sofort lokal und ruft den Server direkt auf (kein Undo-Timer, die
    // Auswahl im Dialog ist die Bestaetigung).
    // ───────────────────────────────────────────────────────────────
    if (mode === 'series' || mode === 'series_dismiss') {
      const sourceTask = options.task || deletedTask || { id };
      const seriesId = getSeriesParentId(sourceTask);
      const prevTasks = get().tasks;
      const removedKeys = new Set([key]);
      for (const t of prevTasks) {
        if (seriesId && belongsToSeries(t, seriesId)) removedKeys.add(String(t.id));
      }
      removedKeys.forEach((k) => pendingDeleteIds.add(k));
      set((s) => ({ tasks: s.tasks.filter((t) => !removedKeys.has(String(t.id))), rangeCache: {} }));
      writeCachedTaskRanges({});
      removedKeys.forEach((k) => {
        try { useGroupStore.getState().removeTaskLocally(k); } catch { /* groupStore optional */ }
      });
      try {
        await api.deleteTask(id, { mode });
      } catch (err) {
        removedKeys.forEach((k) => pendingDeleteIds.delete(k));
        set({ tasks: prevTasks, rangeCache: {} });
        writeCachedTaskRanges({});
        emitTasksChanged();
        get().addToast(err.message || 'Serie konnte nicht entfernt werden', 'error');
        return;
      }
      removedKeys.forEach((k) => pendingDeleteIds.delete(k));
      set({ rangeCache: {}, lastTasksFetchKey: '', lastTasksFetchAt: 0 });
      writeCachedTaskRanges({});
      emitTasksChanged();
      get().addToast(mode === 'series' ? 'Ganze Serie gelöscht' : 'Serie aus deinem Kalender entfernt', 'info');
      return;
    }

    // Sofort als "in Löschung" markieren, damit parallele Refetches
    // (z. B. durch beequ:tasks-changed, Fokus-Refetch) die Task nicht
    // zurueckholen, solange Server-Delete/Dismiss noch nicht durch ist.
    pendingDeleteIds.add(key);

    // Optimistische Updates in beiden Stores
    if (deletedTaskIndex >= 0) {
      set((s) => ({ tasks: s.tasks.filter((t) => String(t.id) !== key), rangeCache: {} }));
      writeCachedTaskRanges({});
    }
    try { useGroupStore.getState().removeTaskLocally(id); } catch { /* groupStore optional */ }

    // Event für GroupsPage "Entfernte"-Liste
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('beequ:task-removed', {
        detail: { taskId: id, task: deletedTask, mode },
      }));
    }

    // ───────────────────────────────────────────────────────────────
    // DISMISS: API-Call sofort. Sonst würde ein paralleler Refetch
    // (Calendar/Dashboard hören auf 'beequ:tasks-changed') die Task
    // wieder reinholen, weil die Dismissal serverseitig noch fehlt.
    // Undo geht über restoreTaskDismissal (REST: DELETE /tasks/:id/dismissal).
    // ───────────────────────────────────────────────────────────────
    if (mode === 'dismiss') {
      try {
        await api.deleteTask(id, { mode: 'dismiss' });
      } catch (err) {
        // Rollback der optimistischen Änderung
        pendingDeleteIds.delete(key);
        if (deletedTask) {
          set((s) => ({ tasks: restoreTaskAtIndex(s.tasks, deletedTask, deletedTaskIndex), rangeCache: {} }));
          writeCachedTaskRanges({});
        }
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('beequ:task-restored', { detail: { taskId: id } }));
        }
        emitTasksChanged();
        get().addToast(err.message || 'Aus Kalender entfernen fehlgeschlagen', 'error');
        return;
      }
      // Server hat den Dismissal-Eintrag jetzt -> Schutz aufheben und refetch erlauben.
      pendingDeleteIds.delete(key);
      emitTasksChanged();

      get().addToast('Aus deinem Kalender entfernt', 'info', {
        actionLabel: 'Rückgängig',
        duration: 6000,
        onAction: async () => {
          try {
            await api.restoreTaskDismissal(id);
            // Lokal optimistisch wiederherstellen + Fetch-Cache leeren, damit
            // der nächste fetchTasks/fetchTasksRange wirklich vom Server lädt.
            if (deletedTask) {
              set((s) => ({
                tasks: restoreTaskAtIndex(s.tasks, deletedTask, deletedTaskIndex),
                rangeCache: {},
                lastTasksFetchKey: '',
                lastTasksFetchAt: 0,
              }));
              writeCachedTaskRanges({});
            } else {
              set({ rangeCache: {}, lastTasksFetchKey: '', lastTasksFetchAt: 0 });
              writeCachedTaskRanges({});
            }
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('beequ:task-restored', { detail: { taskId: id } }));
            }
            emitTasksChanged();
            get().addToast('Wieder in deinem Kalender');
          } catch (err) {
            get().addToast(err.message || 'Wiederherstellen fehlgeschlagen', 'error');
          }
        },
      });
      return;
    }

    // ───────────────────────────────────────────────────────────────
    // FULL DELETE / Legacy: 6s Verzögerung für Undo (Task vor Server-Delete
    // noch wiederherstellbar). emitTasksChanged() erst nach API-Success,
    // damit Refetcher die Task nicht zurückholen, solange sie auf dem Server
    // noch existiert.
    // ───────────────────────────────────────────────────────────────
    const timeoutMs = 6000;
    const finalizeDelete = async () => {
      try {
        await api.deleteTask(id, mode ? { mode } : {});
        pendingDeleteIds.delete(key);
        emitTasksChanged();
      } catch (err) {
        pendingDeleteIds.delete(key);
        if (deletedTask) {
          set((s) => ({ tasks: restoreTaskAtIndex(s.tasks, deletedTask, deletedTaskIndex), rangeCache: {} }));
          writeCachedTaskRanges({});
        }
        emitTasksChanged();
        get().addToast(err.message || 'Löschen fehlgeschlagen', 'error');
      } finally {
        pendingTaskDeletes.delete(key);
      }
    };

    const timerId = setTimeout(finalizeDelete, timeoutMs);
    pendingTaskDeletes.set(key, { timerId, task: deletedTask, index: deletedTaskIndex });

    get().addToast('Gelöscht', 'info', {
      actionLabel: 'Rückgängig',
      duration: timeoutMs,
      onAction: async () => {
        const pending = pendingTaskDeletes.get(key);
        if (!pending) return;
        clearTimeout(pending.timerId);
        pendingTaskDeletes.delete(key);
        pendingDeleteIds.delete(key);
        if (pending.task && pending.index >= 0) {
          set((s) => ({ tasks: restoreTaskAtIndex(s.tasks, pending.task, pending.index), rangeCache: {} }));
          writeCachedTaskRanges({});
        }
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('beequ:task-restored', { detail: { taskId: id } }));
        }
        emitTasksChanged();
        get().addToast('Rückgängig gemacht');
      },
    });
  },

  restoreDismissedTask: async (taskId) => {
    try {
      await api.restoreTaskDismissal(taskId);
      set({ lastTasksFetchKey: '', lastTasksFetchAt: 0, rangeCache: {} });
      writeCachedTaskRanges({});
      emitTasksChanged();
      get().addToast('Aufgabe wieder in deinem Kalender');
      return true;
    } catch (err) {
      get().addToast(err.message || 'Wiederherstellen fehlgeschlagen', 'error');
      return false;
    }
  },

  // Categories
  fetchCategories: async () => {
    try {
      const data = await api.getCategories();
      set({ categories: data.categories });
    } catch (err) {
      set({ error: err.message });
    }
  },

  createCategory: async (category) => {
    try {
      const data = await api.createCategory(category);
      set((s) => ({ categories: [...s.categories, data.category].sort((a, b) => a.name.localeCompare(b.name)) }));
      get().addToast('Kategorie erstellt');
      return data.category;
    } catch (err) {
      get().addToast(err.message, 'error');
      return null;
    }
  },

  updateCategory: async (id, updates) => {
    try {
      const data = await api.updateCategory(id, updates);
      set((s) => ({
        categories: s.categories.map((c) => (c.id === id ? data.category : c)).sort((a, b) => a.name.localeCompare(b.name)),
      }));
      get().addToast('Kategorie aktualisiert');
      return data.category;
    } catch (err) {
      get().addToast(err.message, 'error');
      return null;
    }
  },

  deleteCategory: async (id) => {
    try {
      const deletedCategory = get().categories.find((category) => String(category.id) === String(id)) || null;
      const affectedTasks = get().tasks.filter((task) => String(task.category_id) === String(id));
      await api.deleteCategory(id);
      set((s) => ({
        categories: s.categories.filter((c) => c.id !== id),
        tasks: s.tasks.map((t) => (t.category_id === id ? { ...t, category_id: null, category_name: null, category_color: null } : t)),
        rangeCache: {},
      }));
      writeCachedTaskRanges({});
      get().addToast('Kategorie gelöscht', 'info', deletedCategory ? {
        actionLabel: 'Rückgängig',
        duration: 6000,
        onAction: async () => {
          await get().restoreDeletedCategory(deletedCategory, affectedTasks);
        },
      } : undefined);
      return true;
    } catch (err) {
      get().addToast(err.message, 'error');
      return false;
    }
  },

  // Filters
  setFilter: (key, value) => {
    set((s) => ({ filter: { ...s.filter, [key]: value } }));
  },

  clearFilters: () => {
    set({ filter: { category: null, priority: null, completed: null, search: '', source: 'all' } });
  },

  // Get filtered tasks
  getFilteredTasks: () => {
    const { tasks, filter } = get();
    return tasks.filter((t) => {
      if (filter.category && t.category_id !== filter.category) return false;
      if (filter.priority && t.priority !== filter.priority) return false;
      if (filter.completed !== null && t.completed !== filter.completed) return false;
      if (filter.search && !t.title.toLowerCase().includes(filter.search.toLowerCase())) return false;
      return true;
    });
  },
}));

// Tasks dauerhaft lokal halten, damit sie nach App-Neustart offline sichtbar bleiben.
useTaskStore.subscribe((state) => {
  writeCachedTasks(state.tasks);
});

