import { create } from 'zustand';
import { api } from '../utils/api';

const NOTES_CACHE_KEY = 'beequ_notes_cache_v1';

function getNotesCacheKey() {
  try {
    const token = localStorage.getItem('token') || 'anon';
    return `${NOTES_CACHE_KEY}:${token.slice(0, 24)}`;
  } catch {
    return `${NOTES_CACHE_KEY}:anon`;
  }
}

function readNotesCache() {
  try {
    const raw = localStorage.getItem(getNotesCacheKey());
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// Zwischenspeicher gebuendelt schreiben: JSON.stringify aller Notizen bei
// JEDEM Auto-Save blockiert bei langen Notizen den Handy-Hauptthread.
let notesCacheTimer = null;
let notesCachePending = null;
function flushNotesCache() {
  notesCacheTimer = null;
  const pending = notesCachePending;
  notesCachePending = null;
  if (!pending) return;
  try {
    localStorage.setItem(pending.key, JSON.stringify(pending.notes));
  } catch {
    // ignore quota/security errors
  }
}
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushNotesCache);
  document.addEventListener?.('visibilitychange', () => { if (document.visibilityState === 'hidden') flushNotesCache(); });
}
function writeNotesCache(notes) {
  notesCachePending = { key: getNotesCacheKey(), notes: Array.isArray(notes) ? notes : [] };
  if (notesCacheTimer) clearTimeout(notesCacheTimer);
  notesCacheTimer = setTimeout(flushNotesCache, 1500);
}

// ─────────────────────────────────────────────────────────────────────────
// Sofort-Reaktion (optimistisch): Jede Aktion wirkt SOFORT im UI, der
// Server wird im Hintergrund nachgezogen.
//
//  • Neue Notiz bekommt eine vorlaeufige ID ("tmp-…"). Sobald der Server
//    antwortet, wird sie gegen die echte ID getauscht (tempAlias merkt sich
//    die Zuordnung, damit offene Editoren/Aktionen weiterlaufen).
//  • overrides: lokale Aenderungen, die der Server noch nicht bestaetigt hat
//    bzw. die ein gerade laufender Abruf noch nicht enthalten kann. Ein
//    Abruf, der VOR der Bestaetigung gestartet wurde, darf sie nicht
//    ueberschreiben (sonst springt Text/Position zurueck oder eine
//    geloeschte Notiz taucht wieder auf).
// ─────────────────────────────────────────────────────────────────────────
const TEMP_PREFIX = 'tmp-';
export const isTempNoteId = (id) => typeof id === 'string' && id.startsWith(TEMP_PREFIX);

const tempAlias = new Map();      // tempId -> echte ID
const pendingCreates = new Map(); // tempId -> Promise<echte ID | null>
const overrides = new Map();      // String(id) -> { pending, confirmedAt, removed, fields, note }

export function resolveNoteId(id) {
  if (id == null) return id;
  return tempAlias.has(String(id)) ? tempAlias.get(String(id)) : id;
}

export function noteMatchesId(note, id) {
  if (!note || id == null) return false;
  const s = String(id);
  if (String(note.id) === s) return true;
  if (note.__tempId != null && String(note.__tempId) === s) return true;
  const real = tempAlias.get(s);
  return real != null && String(note.id) === String(real);
}

async function awaitRealId(id) {
  if (!isTempNoteId(id)) return id;
  if (tempAlias.has(id)) return tempAlias.get(id);
  const p = pendingCreates.get(id);
  return p ? p : null;
}

function beginOverride(id, patch = {}) {
  const key = String(id);
  const cur = overrides.get(key) || { pending: 0, confirmedAt: null };
  const next = { ...cur, pending: cur.pending + 1, confirmedAt: null };
  if (patch.removed !== undefined) next.removed = patch.removed;
  if (patch.fields) next.fields = { ...(cur.fields || {}), ...patch.fields };
  if (patch.note) next.note = patch.note;
  overrides.set(key, next);
}

function endOverride(id, ok) {
  const key = String(id);
  const cur = overrides.get(key);
  if (!cur) return;
  const pending = Math.max(0, cur.pending - 1);
  if (!ok && pending === 0) { overrides.delete(key); return; }
  overrides.set(key, { ...cur, pending, confirmedAt: pending === 0 ? Date.now() : null });
}

function moveOverride(fromId, toId) {
  const from = overrides.get(String(fromId));
  if (!from) return;
  const to = overrides.get(String(toId));
  overrides.delete(String(fromId));
  overrides.set(String(toId), {
    pending: from.pending + (to?.pending || 0),
    confirmedAt: null,
    removed: from.removed || to?.removed,
    fields: { ...(to?.fields || {}), ...(from.fields || {}) },
    note: from.note ? { ...from.note, id: toId } : to?.note,
  });
}

function applyOverrides(list, fetchStartedAt) {
  let out = list;
  for (const [key, ov] of [...overrides.entries()]) {
    if (ov.pending === 0 && ov.confirmedAt != null && fetchStartedAt > ov.confirmedAt) {
      overrides.delete(key);
      continue;
    }
    const idx = out.findIndex((n) => String(n.id) === key);
    if (ov.removed) {
      if (idx >= 0) out = out.filter((_, i) => i !== idx);
      continue;
    }
    if (idx >= 0) {
      if (ov.fields) {
        out = out.slice();
        out[idx] = { ...out[idx], ...ov.fields };
      }
    } else if (ov.note) {
      out = [...out, { ...ov.note, ...(ov.fields || {}) }];
    }
  }
  return out;
}

// Netzwerk-/Serverfehler kurz wiederholen (nicht bei 4xx).
async function withRetry(fn, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const status = err?.status;
      if (status && status >= 400 && status < 500) throw err;
      if (i < tries - 1) await new Promise((r) => setTimeout(r, 400 * (i + 1) * (i + 1)));
    }
  }
  throw lastErr;
}

function toastError(message) {
  import('./taskStore')
    .then((m) => m.useTaskStore?.getState?.().addToast?.(message, 'error'))
    .catch(() => {});
}

let fetchSeq = 0;
let appliedFetchSeq = 0;

export const useNotesStore = create((set, get) => ({
  notes: readNotesCache(),
  archivedNotes: [],
  archivedLoading: false,
  loading: false,
  error: null,
  lastFetchAt: 0,
  // true, sobald der erste Abruf (Erfolg oder Fehler) durch ist. Vorher
  // zeigt die Seite einen Lader statt "Erste Notiz erstellen".
  notesLoaded: readNotesCache().length > 0,

  // Mindmap-Verbindungen zwischen Notes (note_connections-Tabelle)
  connections: [],
  connectionsLoading: false,

  // Fetch notes from backend
  // options.force = true  → Throttle umgehen (Hard-Refresh)
  // options.maxAgeMs    → eigener Stale-Schwellwert (default 30 s)
  fetchNotes: async (options = {}) => {
    const now = Date.now();
    const maxAgeMs = Number.isFinite(options?.maxAgeMs) ? options.maxAgeMs : 30000;
    const force = options?.force === true;

    if (!force && now - get().lastFetchAt < maxAgeMs) {
      return get().notes;
    }

    const mySeq = ++fetchSeq;
    const startedAt = Date.now();
    // SWR-Pattern: bestehende Notes bleiben sichtbar während Refetch.
    const hadNotes = (get().notes?.length || 0) > 0;
    if (!hadNotes) set({ loading: true });
    try {
      const [ownData, sharedData] = await Promise.all([
        api.getNotes?.(),
        api.getSharedNotes?.().catch((err) => {
          console.warn('[notesStore] getSharedNotes failed:', err?.message || err);
          return { notes: [] };
        }),
      ]);

      // Eine aeltere Antwort darf eine neuere nicht ueberschreiben.
      if (mySeq < appliedFetchSeq) return get().notes;
      appliedFetchSeq = mySeq;

      const ownNotes = ownData?.notes || [];
      const sharedNotes = sharedData?.notes || [];

      const mergedById = new Map();
      ownNotes.forEach((note) => {
        mergedById.set(String(note.id), note);
      });
      sharedNotes.forEach((note) => {
        const key = String(note.id);
        if (mergedById.has(key)) return;
        mergedById.set(key, { ...note, is_shared_note: true });
      });

      // Vorlaeufige IDs (fuer stabile Keys) aus dem aktuellen Stand uebernehmen
      const tempByReal = new Map();
      get().notes.forEach((n) => { if (n?.__tempId) tempByReal.set(String(n.id), n.__tempId); });

      let notes = [...mergedById.values()].map((n) => {
        const t = tempByReal.get(String(n.id));
        return t ? { ...n, __tempId: t } : n;
      });
      notes = applyOverrides(notes, startedAt);
      writeNotesCache(notes);
      set({ notes, loading: false, error: null, lastFetchAt: now, notesLoaded: true });
      return notes;
    } catch (err) {
      if ((get().notes?.length || 0) > 0) {
        set({ error: null, loading: false, notesLoaded: true });
        return get().notes;
      }
      const cached = readNotesCache();
      if (cached.length > 0) {
        set({ notes: cached, error: null, loading: false, notesLoaded: true });
        return cached;
      }
      set({ error: err.message, loading: false, notesLoaded: true });
      return get().notes;
    }
  },

  // Neue Notiz: erscheint SOFORT (vorlaeufige ID), Server im Hintergrund.
  createNote: async (noteData) => {
    const tempId = `${TEMP_PREFIX}${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const nowIso = new Date().toISOString();
    const tempNote = {
      ...noteData,
      id: tempId,
      __tempId: tempId,
      __pending: true,
      created_at: nowIso,
      updated_at: nowIso,
    };
    set((s) => {
      const updated = [...s.notes, tempNote];
      writeNotesCache(updated);
      return { notes: updated, notesLoaded: true };
    });
    beginOverride(tempId, { note: tempNote });

    let resolveReal;
    pendingCreates.set(tempId, new Promise((r) => { resolveReal = r; }));

    (async () => {
      try {
        const result = await withRetry(() => api.createNote?.(noteData), 2);

        // Offline: Anfrage liegt in der Offline-Queue. Notiz bleibt lokal.
        if (result && result.__queued) {
          set((s) => ({
            notes: s.notes.map((n) => (String(n.id) === tempId ? { ...n, __offline: true, __pending: false } : n)),
          }));
          resolveReal(null);
          return;
        }

        const serverNote = result?.note;
        if (!serverNote || serverNote.id == null) {
          throw new Error('Notiz konnte nicht erstellt werden (leere Server-Antwort).');
        }
        const realId = serverNote.id;
        tempAlias.set(tempId, realId);
        moveOverride(tempId, realId);

        set((s) => {
          const local = s.notes.find((n) => String(n.id) === tempId);
          // Zwischenzeitlich (lokal) geloescht -> nicht wieder einfuegen
          if (!local) return s;
          const merged = {
            ...serverNote,
            // Lokale Eingaben (seit dem Erstellen) haben Vorrang
            ...Object.fromEntries(Object.entries(local).filter(([k]) => !['id', 'created_at', 'updated_at', '__pending'].includes(k))),
            id: realId,
            __tempId: tempId,
            created_at: serverNote.created_at || local.created_at,
            updated_at: serverNote.updated_at || local.updated_at,
            participant_ids: serverNote.participant_ids ?? noteData.participant_ids ?? [],
            responsible_user_id: serverNote.responsible_user_id ?? noteData.responsible_user_id ?? null,
          };
          delete merged.__pending;
          const ov = overrides.get(String(realId));
          if (ov) ov.note = merged;
          const updated = s.notes
            .filter((n) => String(n.id) !== String(realId))
            .map((n) => (String(n.id) === tempId ? merged : n));
          writeNotesCache(updated);
          return { notes: updated };
        });
        resolveReal(realId);
        endOverride(realId, true);
      } catch (err) {
        console.error('[notesStore] createNote failed:', err);
        overrides.delete(tempId);
        set((s) => {
          const updated = s.notes.filter((n) => String(n.id) !== tempId);
          writeNotesCache(updated);
          return { notes: updated, error: err?.message || 'create failed' };
        });
        resolveReal(null);
        toastError('Notiz konnte nicht gespeichert werden. Bitte Verbindung prüfen.');
      } finally {
        // Promise bleibt kurz abrufbar fuer spaete Aufrufer
        setTimeout(() => pendingCreates.delete(tempId), 60000);
      }
    })();

    return tempNote;
  },

  // Aenderung: wirkt sofort lokal, Server im Hintergrund (mit Wiederholung).
  updateNote: async (noteId, updates) => {
    const patch = { ...(updates || {}) };
    const applyLocal = (s) => {
      const notes = s.notes.map((n) => (noteMatchesId(n, noteId) ? { ...n, ...patch } : n));
      const archivedNotes = s.archivedNotes.map((n) => (noteMatchesId(n, noteId) ? { ...n, ...patch } : n));
      writeNotesCache(notes);
      return { notes, archivedNotes };
    };
    set(applyLocal);
    beginOverride(resolveNoteId(noteId), { fields: patch });

    try {
      const realId = await awaitRealId(resolveNoteId(noteId));
      if (realId == null) {
        // Erstellen fehlgeschlagen/offline: nur lokal behalten
        endOverride(resolveNoteId(noteId), true);
        return patch;
      }
      const result = await withRetry(() => api.updateNote?.(realId, updates));
      const serverNote = result?.note;

      if (serverNote) {
        // Felder, die lokal (noch) neuer sind, NICHT mit dem Server-Echo
        // ueberschreiben (z. B. weiter getippter Text).
        const ov = overrides.get(String(realId));
        const protectedKeys = new Set(Object.keys(ov?.fields || patch));
        const serverFields = Object.fromEntries(
          Object.entries(serverNote).filter(([k]) => !protectedKeys.has(k) && k !== 'id'),
        );
        set((s) => {
          const notes = s.notes.map((n) => (noteMatchesId(n, realId) ? { ...n, ...serverFields } : n));
          writeNotesCache(notes);
          return { notes };
        });
      }
      endOverride(realId, true);
      return serverNote
        ? {
            ...patch,
            ...serverNote,
            participant_ids: serverNote.participant_ids ?? patch.participant_ids,
            responsible_user_id: serverNote.responsible_user_id ?? patch.responsible_user_id,
          }
        : patch;
    } catch (err) {
      endOverride(resolveNoteId(noteId), false);
      set({ error: err.message });
      throw err;
    }
  },

  // Mehrere Notizen auf einmal verschieben (Auto-Anordnen): ALLE neuen
  // Positionen sofort lokal setzen und als Override schuetzen, BEVOR der
  // erste Request rausgeht. So kann kein Zwischen-Refetch (Realtime, Fokus,
  // Polling) die Notizen auf die alten Plaetze zuruecksetzen. Gespeichert
  // wird parallel in kleinen Paketen; schlaegt eine Notiz fehl, springt nur
  // diese zurueck. Rueckgabe: Anzahl fehlgeschlagener Notizen.
  moveNotes: async (moves) => {
    const list = (moves || []).filter((m) => m && m.id != null);
    if (list.length === 0) return { failed: 0 };
    const before = new Map();
    get().notes.forEach((n) => {
      const m = list.find((mv) => noteMatchesId(n, mv.id));
      if (m) before.set(String(m.id), { x: n.x, y: n.y });
    });
    set((s) => {
      const notes = s.notes.map((n) => {
        const m = list.find((mv) => noteMatchesId(n, mv.id));
        return m ? { ...n, x: m.x, y: m.y } : n;
      });
      writeNotesCache(notes);
      return { notes };
    });
    list.forEach((m) => beginOverride(resolveNoteId(m.id), { fields: { x: m.x, y: m.y } }));

    let failed = 0;
    const saveOne = async (m) => {
      try {
        const realId = await awaitRealId(resolveNoteId(m.id));
        if (realId == null) { endOverride(resolveNoteId(m.id), true); return; }
        await withRetry(() => api.updateNote?.(realId, { x: m.x, y: m.y }));
        endOverride(realId, true);
      } catch (err) {
        failed += 1;
        console.warn('[notesStore] moveNotes failed for', m.id, err?.message || err);
        endOverride(resolveNoteId(m.id), false);
        const prev = before.get(String(m.id));
        if (prev) {
          set((s) => {
            const notes = s.notes.map((n) => (
              noteMatchesId(n, m.id) && n.x === m.x && n.y === m.y ? { ...n, x: prev.x, y: prev.y } : n
            ));
            writeNotesCache(notes);
            return { notes };
          });
        }
      }
    };
    const CONCURRENCY = 4;
    let cursor = 0;
    const worker = async () => {
      while (cursor < list.length) {
        const m = list[cursor];
        cursor += 1;
        await saveOne(m);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, worker));
    return { failed };
  },

  // Loeschen: sofort weg, bei echtem Fehler wieder zurueck.
  deleteNote: async (noteId) => {
    const before = get();
    const removed = before.notes.find((n) => noteMatchesId(n, noteId));
    const removedIndex = before.notes.findIndex((n) => noteMatchesId(n, noteId));
    const removedArchived = before.archivedNotes.find((n) => noteMatchesId(n, noteId));

    set((s) => {
      const notes = s.notes.filter((n) => !noteMatchesId(n, noteId));
      const archivedNotes = s.archivedNotes.filter((n) => !noteMatchesId(n, noteId));
      writeNotesCache(notes);
      return { notes, archivedNotes };
    });
    beginOverride(resolveNoteId(noteId), { removed: true });

    const restore = () => set((s) => {
      let notes = s.notes;
      if (removed && !notes.some((n) => noteMatchesId(n, noteId))) {
        notes = [...notes];
        notes.splice(Math.min(Math.max(removedIndex, 0), notes.length), 0, removed);
      }
      const archivedNotes = removedArchived && !s.archivedNotes.some((n) => noteMatchesId(n, noteId))
        ? [removedArchived, ...s.archivedNotes]
        : s.archivedNotes;
      writeNotesCache(notes);
      return { notes, archivedNotes };
    });

    const realId = await awaitRealId(resolveNoteId(noteId));
    if (realId == null) {
      // Nie auf dem Server angekommen -> lokal loeschen reicht
      endOverride(resolveNoteId(noteId), true);
      return;
    }
    try {
      await withRetry(() => api.deleteNote?.(realId));
      endOverride(realId, true);
    } catch (err) {
      // 404: Notiz ist schon weg (z. B. Antwort ging verloren, Retry fand nichts).
      if (err?.status === 404) {
        endOverride(realId, true);
        return;
      }
      // Unklarer Fehler: beim Server nachsehen, ob die Notiz noch existiert.
      try {
        const [open, archived] = await Promise.all([
          api.getNotes?.(),
          api.getNotes?.({ view: 'archived' }),
        ]);
        const list = Array.isArray(open?.notes) && Array.isArray(archived?.notes)
          ? [...open.notes, ...archived.notes]
          : null;
        if (list && !list.some((n) => String(n.id) === String(realId))) {
          endOverride(realId, true);
          return;
        }
      } catch { /* ignore */ }
      endOverride(realId, false);
      restore();
      set({ error: err.message });
      throw err;
    }
  },

  // Archivieren: sofort ins Archiv, bei Fehler zurueck aufs Board.
  completeNote: async (noteId) => {
    const completedAt = new Date().toISOString();
    const before = get();
    const noteToArchive = before.notes.find((n) => noteMatchesId(n, noteId));
    const index = before.notes.findIndex((n) => noteMatchesId(n, noteId));
    set((s) => {
      const remaining = s.notes.filter((n) => !noteMatchesId(n, noteId));
      const archived = noteToArchive
        ? [{ ...noteToArchive, completed: true, completed_at: completedAt }, ...s.archivedNotes.filter((n) => !noteMatchesId(n, noteId))]
        : s.archivedNotes;
      writeNotesCache(remaining);
      return { notes: remaining, archivedNotes: archived };
    });
    beginOverride(resolveNoteId(noteId), { removed: true });
    try {
      const realId = await awaitRealId(resolveNoteId(noteId));
      if (realId == null) { endOverride(resolveNoteId(noteId), true); return true; }
      await withRetry(() => api.updateNote?.(realId, { completed: true, completed_at: completedAt }));
      endOverride(realId, true);
      return true;
    } catch (err) {
      endOverride(resolveNoteId(noteId), false);
      set((s) => {
        const notes = noteToArchive && !s.notes.some((n) => noteMatchesId(n, noteId))
          ? (() => { const a = [...s.notes]; a.splice(Math.min(Math.max(index, 0), a.length), 0, noteToArchive); return a; })()
          : s.notes;
        writeNotesCache(notes);
        return { notes, archivedNotes: s.archivedNotes.filter((n) => !noteMatchesId(n, noteId)), error: err.message };
      });
      throw err;
    }
  },

  // Wiederherstellen: sofort zurueck aufs Board, bei Fehler wieder ins Archiv.
  restoreArchivedNote: async (noteId) => {
    const noteToRestore = get().archivedNotes.find((n) => noteMatchesId(n, noteId));
    const restored = noteToRestore ? { ...noteToRestore, completed: false, completed_at: null } : null;
    set((s) => {
      const archivedRemaining = s.archivedNotes.filter((n) => !noteMatchesId(n, noteId));
      const notes = restored && !s.notes.some((n) => noteMatchesId(n, noteId)) ? [...s.notes, restored] : s.notes;
      writeNotesCache(notes);
      return { notes, archivedNotes: archivedRemaining };
    });
    beginOverride(resolveNoteId(noteId), { removed: false, note: restored || undefined });
    try {
      await withRetry(() => api.updateNote?.(resolveNoteId(noteId), { completed: false, completed_at: null }));
      endOverride(resolveNoteId(noteId), true);
      return true;
    } catch (err) {
      endOverride(resolveNoteId(noteId), false);
      set((s) => {
        const notes = s.notes.filter((n) => !noteMatchesId(n, noteId));
        writeNotesCache(notes);
        return {
          notes,
          archivedNotes: noteToRestore ? [noteToRestore, ...s.archivedNotes] : s.archivedNotes,
          error: err.message,
        };
      });
      throw err;
    }
  },

  // Fetch archived (completed) notes
  fetchArchivedNotes: async () => {
    set({ archivedLoading: true });
    try {
      const data = await api.getArchivedNotes?.();
      const archivedNotes = data?.notes || [];
      set({ archivedNotes, archivedLoading: false });
      return archivedNotes;
    } catch (err) {
      set({ error: err.message, archivedLoading: false });
      return [];
    }
  },

  // Link note to task/event
  linkNoteToTask: async (noteId, taskId) => {
    try {
      await api.linkNoteToTask?.(await awaitRealId(resolveNoteId(noteId)), taskId);
      const updated = await get().updateNote(noteId, { linked_task_id: taskId });
      return updated;
    } catch (err) {
      set({ error: err.message });
      throw err;
    }
  },

  // Share note with friend
  shareNoteWithFriend: async (noteId, friendId, permission = 'view') => {
    try {
      const result = await api.shareNote?.(await awaitRealId(resolveNoteId(noteId)), { friend_id: friendId, permission });
      return result;
    } catch (err) {
      set({ error: err.message });
      throw err;
    }
  },

  // Remove note share for friend
  unshareNoteForFriend: async (noteId, friendId) => {
    try {
      const result = await api.unshareNote?.(await awaitRealId(resolveNoteId(noteId)), friendId);
      return result;
    } catch (err) {
      set({ error: err.message });
      throw err;
    }
  },

  // Eingehende Share-Anfragen ("X möchte eine Notiz mit dir teilen").
  shareRequests: [],
  shareRequestsLoading: false,

  fetchShareRequests: async () => {
    set({ shareRequestsLoading: true });
    try {
      const data = await api.getNoteShareRequests?.();
      const requests = data?.requests || [];
      set({ shareRequests: requests, shareRequestsLoading: false });
      return requests;
    } catch (err) {
      console.warn('[notesStore] fetchShareRequests failed:', err?.message || err);
      set({ shareRequestsLoading: false });
      return [];
    }
  },

  acceptShareRequest: async (noteId) => {
    try {
      await api.acceptNoteShareRequest?.(noteId);
      // Anfrage aus Liste entfernen und Notes neu laden, damit die
      // jetzt akzeptierte Notiz in der Hauptliste erscheint.
      set((state) => ({
        shareRequests: state.shareRequests.filter(
          (r) => String(r.note_id) !== String(noteId)
        ),
      }));
      await get().fetchNotes({ force: true });
      return true;
    } catch (err) {
      set({ error: err.message });
      throw err;
    }
  },

  declineShareRequest: async (noteId) => {
    try {
      await api.declineNoteShareRequest?.(noteId);
      set((state) => ({
        shareRequests: state.shareRequests.filter(
          (r) => String(r.note_id) !== String(noteId)
        ),
      }));
      return true;
    } catch (err) {
      set({ error: err.message });
      throw err;
    }
  },

  // Get notes shared with me
  getSharedNotes: async () => {
    try {
      const data = await api.getSharedNotes?.();
      return data?.notes || [];
    } catch (err) {
      set({ error: err.message });
      return [];
    }
  },

  // Create note connection
  connectNotes: async (noteId1, noteId2, relationshipType = 'related') => {
    try {
      await api.connectNotes?.(noteId1, noteId2, relationshipType);
      return true;
    } catch (err) {
      set({ error: err.message });
      throw err;
    }
  },

  // Remove note connection
  disconnectNotes: async (noteId1, noteId2) => {
    try {
      await api.disconnectNotes?.(noteId1, noteId2);
      return true;
    } catch (err) {
      set({ error: err.message });
      throw err;
    }
  },

  // Get note connections
  getNoteConnections: async (noteId) => {
    try {
      const data = await api.getNoteConnections?.(noteId);
      return data?.connections || [];
    } catch (err) {
      return [];
    }
  },

  // ──────────────────────────────────────────────────────────────────────
  // Mindmap-Verbindungen (alle Connections auf dem Board)
  // ──────────────────────────────────────────────────────────────────────
  fetchConnections: async () => {
    set({ connectionsLoading: true });
    try {
      const data = await api.listNoteConnections?.();
      const connections = Array.isArray(data?.connections) ? data.connections : [];
      set({ connections, connectionsLoading: false });
      return connections;
    } catch (err) {
      console.warn('[notesStore] fetchConnections failed:', err?.message || err);
      set({ connectionsLoading: false });
      return get().connections;
    }
  },

  addConnection: async (noteId1, noteId2, relationshipType = 'related') => {
    if (!noteId1 || !noteId2 || String(noteId1) === String(noteId2)) return null;
    try {
      const [r1, r2] = await Promise.all([awaitRealId(resolveNoteId(noteId1)), awaitRealId(resolveNoteId(noteId2))]);
      if (r1 == null || r2 == null) return null;
      const data = await api.addNoteConnection?.(r1, r2, relationshipType);
      const conn = data?.connection;
      if (!conn) return null;

      set((s) => {
        // Doppelte vermeiden
        const exists = s.connections.some(
          (c) =>
            String(c.id) === String(conn.id) ||
            (String(c.note_id_1) === String(conn.note_id_1) &&
              String(c.note_id_2) === String(conn.note_id_2))
        );
        return exists ? s : { connections: [...s.connections, conn] };
      });
      return conn;
    } catch (err) {
      set({ error: err.message });
      throw err;
    }
  },

  removeConnection: async (connectionOrPair) => {
    const matches = (c) => {
      if (connectionOrPair?.id) return String(c.id) === String(connectionOrPair.id);
      const a = String(connectionOrPair?.note_id_1);
      const b = String(connectionOrPair?.note_id_2);
      const ca = String(c.note_id_1);
      const cb = String(c.note_id_2);
      return (ca === a && cb === b) || (ca === b && cb === a);
    };
    if (!connectionOrPair?.id && !(connectionOrPair?.note_id_1 && connectionOrPair?.note_id_2)) {
      return false;
    }

    // Optimistisch sofort entfernen; bei Fehler wiederherstellen.
    const previous = get().connections;
    set((s) => ({ connections: s.connections.filter((c) => !matches(c)) }));

    try {
      const data = connectionOrPair?.id
        ? await api.removeNoteConnectionById?.(connectionOrPair.id)
        : await api.removeNoteConnection?.(connectionOrPair.note_id_1, connectionOrPair.note_id_2);
      // Server hat nichts gelöscht (z. B. schon weg oder keine Rechte):
      // Stand vom Server holen, damit die Linie nicht später "zurückkommt".
      if (data && data.removed === false) {
        get().fetchConnections?.();
      }
      return true;
    } catch (err) {
      set({ connections: previous, error: err.message });
      throw err;
    }
  },

  // Clear cache
  clearCache: () => {
    if (notesCacheTimer) { clearTimeout(notesCacheTimer); notesCacheTimer = null; }
    notesCachePending = null;
    localStorage.removeItem(getNotesCacheKey());
    set({ notes: [], lastFetchAt: 0, notesLoaded: false });
  },
}));

