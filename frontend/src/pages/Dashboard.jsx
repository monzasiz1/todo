import { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTaskStore } from '../store/taskStore';
import { useGroupStore } from '../store/groupStore';
import AIInput from '../components/AIInput';
import DashboardFilter from '../components/DashboardFilter';
import TaskCard from '../components/TaskCard';
import TaskDetailModal from '../components/TaskDetailModal';
import { useOpenTask } from '../hooks/useOpenTask';
import DayCreateModal from '../components/DayCreateModal';
import FocusTimer from '../components/FocusTimer';
import { CheckCircle2, Circle, Clock, ChevronDown, CalendarDays, AlertTriangle, Target, Plus, X, ChevronsDown, Flame, Zap, TrendingUp, CheckCheck, Coffee, Sunset, Moon, Cake, Repeat } from 'lucide-react';
import { isToday, isTomorrow, isThisWeek, isPast, parseISO, format, startOfDay, compareAsc } from 'date-fns';
import { de } from 'date-fns/locale';
import { usePlan } from '../hooks/usePlan';
import UpgradeModal from '../components/UpgradeModal';
import { isRecurringTask } from '../lib/taskSeries';

const SECTIONS_OPEN_BY_DEFAULT = new Set(['today', 'tomorrow', 'week', 'later']);

function getSeriesKey(task) {
  // Use user_id + normalized title + recurrence_rule as key.
  // This groups ALL instances of the same series regardless of whether they are
  // properly linked via recurrence_parent_id or are standalone roots (legacy data).
  if (!task.recurrence_rule) return null;
  const ownerId = task.user_id || 'u';
  const title = (task.title || '').toLowerCase().trim();
  return `${ownerId}::${title}::${task.recurrence_rule}`;
}

function deduplicateRecurring(tasks) {
  const today = startOfDay(new Date());

  // Step 1: Remove duplicate task rows caused by SQL JOIN on group_tasks/permissions
  const seenIds = new Set();
  const uniqueTasks = tasks.filter((t) => {
    if (seenIds.has(t.id)) return false;
    seenIds.add(t.id);
    return true;
  });

  // Step 2: Per recurring series keep only the next upcoming (or most recent past) instance
  const seriesMap = new Map(); // seriesKey → best task

  for (const task of uniqueTasks) {
    const seriesKey = getSeriesKey(task);
    if (!seriesKey) continue;

    const existing = seriesMap.get(seriesKey);
    if (!existing) {
      seriesMap.set(seriesKey, task);
      continue;
    }

    const tDateStr = task.date ? String(task.date).substring(0, 10) : null;
    const eDateStr = existing.date ? String(existing.date).substring(0, 10) : null;

    const tDate = tDateStr ? parseISO(tDateStr) : null;
    const eDate = eDateStr ? parseISO(eDateStr) : null;

    if (!tDate || isNaN(tDate.getTime())) continue;
    if (!eDate || isNaN(eDate.getTime())) { seriesMap.set(seriesKey, task); continue; }

    const tFuture = tDate >= today;
    const eFuture = eDate >= today;

    if (tFuture && !eFuture) {
      seriesMap.set(seriesKey, task);
    } else if (tFuture && eFuture) {
      if (tDate < eDate) seriesMap.set(seriesKey, task);
    } else if (!tFuture && !eFuture) {
      if (tDate > eDate) seriesMap.set(seriesKey, task);
    }
  }

  return uniqueTasks.filter((t) => {
    const seriesKey = getSeriesKey(t);
    if (!seriesKey) return true;
    return seriesMap.get(seriesKey)?.id === t.id;
  });
}

// TITEL: nur echte Geburtstagswörter. Bewusst OHNE Jahrestags-Synonyme
// (Hochzeitstag, Jahrestag, Jubiläum …) — ein "Hochzeitstag" ist kein
// Geburtstag und soll nicht allein über den Titel hier landen.
const BIRTHDAY_TITLE_WORDS = /(geburtstag|geburi|wiegenfest|b-?day|bday|birthday)/i;
// KATEGORIE: die vom Nutzer bewusst angelegten "Geburtstag/Jahrestag"-
// Kategorien zählen — auch ohne passendes Titelwort (z.B. nur "Oma" in der
// Kategorie "Geburtstage"). Hochzeitstag bleibt bewusst draußen.
const BIRTHDAY_CATEGORY_WORDS = /(geburtstag|geburi|wiegenfest|jahrestag|ehrentag|namenstag|jubil(?:ä|ae)um|birthday|bday|b-day|anniversary)/i;
// Icon-Namen (Lucide) bzw. Emojis, die auf Geburtstag/Feier hindeuten.
const BIRTHDAY_ICONS = /(cake|gift|party|balloon|🎂|🥳|🎉|🎈)/i;

// Kategorie- bzw. Gruppen-Kategorie-Name deutet auf einen Geburtstag/Jahrestag
// hin. So werden Einträge auch erkannt, wenn im Titel nichts davon steht.
function isBirthdayCategoryName(name) {
  return !!name && BIRTHDAY_CATEGORY_WORDS.test(String(name));
}

function isBirthdayTask(task) {
  if (!task) return false;
  const raw = String(task.title || '');

  // 🎂 / 🥳 im Titel = eindeutiger Marker, immer Treffer.
  // (Exakte includes-Prüfung statt Zeichenklasse — eine Emoji-Zeichenklasse
  //  ohne u-Flag matcht über geteilte Surrogate fälschlich andere Emojis wie 🤵.)
  if (raw.includes('🎂') || raw.includes('🥳')) return true;

  const t = raw.toLowerCase();

  // Signal über die Kategorie/Gruppen-Kategorie (Name oder gesetztes Icon).
  const byCategory = isBirthdayCategoryName(task.category_name)
    || isBirthdayCategoryName(task.group_category_name)
    || (task.category_icon && BIRTHDAY_ICONS.test(String(task.category_icon)));

  // Signal über den Titel: ein echtes Geburtstagswort ODER eine Altersangabe
  // wie "wird 30", "wird 80 Jahre alt" bzw. "30. Geburtstag".
  const byWord = BIRTHDAY_TITLE_WORDS.test(t);
  const byAge = /(^|\W)wird\s+\d{1,3}(\s+jahre)?(\s+alt)?(\s*[!?.…]|\s*$)/.test(t)
    || /(^|\W)\d{1,3}(\.|ter|te|tes)\s+geburtstag/.test(t);

  if (!byCategory && !byWord && !byAge) return false;

  // Aktionen rund um einen Geburtstag sind keine Geburtstags-Termine — das gilt
  // auch für Einträge, die nur über die Kategorie erkannt wurden (z.B. ein
  // "Geschenk kaufen"-Task in der Kategorie "Geburtstage").
  const actionVerbs = /\b(kaufen|besorgen|planen|organisier\w*|vorbereiten|backen|basteln|schreiben|gestalten|buchen|reservieren|bestellen|abholen|einpacken|einkaufen|suchen|finden|ueberlegen|überlegen|gratulieren|anrufen|posten|erinnern)\b/;
  if (actionVerbs.test(t)) return false;

  // Kompositionen wie "Geburtstagsgeschenk" / "-karte" sind ebenfalls keine Termine.
  const nonEventCompounds = /\bgeburtstags(geschenk|karte|gru(ss|ß)|wunsch|liste|einladung|deko|kuchen|torte|essen|menue|menü|brunch|frühstück|fruehstueck)\w*/;
  if (nonEventCompounds.test(t)) return false;

  return true;
}

function groupTasksByDate(tasks) {
  const now = new Date();
  const nowTs = now.getTime();
  const todayStart = startOfDay(now);

  const overdue = [];
  const today = [];
  const tomorrow = [];
  const thisWeek = [];
  const later = [];
  const noDate = [];
  const pastEvents = [];
  const birthdays = [];
  const recurring = [];

  for (const task of tasks) {
    if (task.completed) continue;

    if (!task.date) {
      noDate.push(task);
      continue;
    }

    const d = parseISO(task.date);
    // Bei mehrtaegigen Eintraegen ist das Enddatum entscheidend: ein Event
    // ist erst dann ueberfaellig, wenn das letzte Datum vorbei ist; und es
    // soll auch "heute" auftauchen, solange today im Bereich [date, date_end]
    // liegt.
    const endStr = String(task.date_end || task.date).slice(0, 10);
    const dEnd = parseISO(endStr);
    const isMultiDay = endStr > String(task.date).slice(0, 10);
    const todayInRange = isMultiDay && d <= now && dEnd >= todayStart;

    const isBirthday = isBirthdayTask(task);
    // Wiederkehrende (ausser Geburtstage, die haben eine eigene Section)
    // werden ganz unten gesammelt. In den Datums-Sections bleiben sie nur,
    // wenn sie dringend sind (Ueberfaellig / Heute / Morgen).
    const isRecurring = !isBirthday && isRecurringTask(task);
    if (isRecurring) recurring.push(task);
    const isThisWeekDate = isToday(d) || isTomorrow(d) || isThisWeek(d, { weekStartsOn: 1 });

    // Geburtstage zusaetzlich in eigene Section, wenn sie Heute oder in
    // dieser Woche stattfinden (oder noch in der Zukunft liegen).
    if (isBirthday && (isThisWeekDate || d >= todayStart)) {
      birthdays.push(task);
    }

    if (todayInRange) {
      today.push(task);
    } else if (isPast(dEnd) && !isToday(dEnd)) {
      // Beendete Termine archivieren – nicht als überfällig markieren
      if (isEventEnded(task, nowTs)) {
        if (!isRecurring) pastEvents.push(task);
      } else if (!isBirthday) {
        // Geburtstage sollen nicht in "Überfällig" landen.
        overdue.push(task);
      }
    } else if (isToday(d)) {
      today.push(task);
    } else if (isTomorrow(d)) {
      tomorrow.push(task);
    } else if (isRecurring) {
      // nur in "Wiederkehrend"
    } else if (isThisWeek(d, { weekStartsOn: 1 })) {
      thisWeek.push(task);
    } else {
      later.push(task);
    }
  }

  // Sort each group by time, then priority
  const priorityOrder = { urgent: 0, high: 1, medium: 2, low: 3 };
  const sortGroup = (arr) =>
    arr.sort((a, b) => {
      if (a.date !== b.date) return compareAsc(parseISO(a.date || '9999-01-01'), parseISO(b.date || '9999-01-01'));
      if (a.time && b.time) return a.time.localeCompare(b.time);
      if (a.time) return -1;
      if (b.time) return 1;
      return (priorityOrder[a.priority] || 2) - (priorityOrder[b.priority] || 2);
    });

  // Geburtstage nach Datum sortiert (alle anstehenden zusammen).
  const sortByDate = (arr) =>
    arr.sort((a, b) => compareAsc(parseISO(a.date || '9999-01-01'), parseISO(b.date || '9999-01-01')));

  // Reihenfolge: Geburtstage erscheinen als eigene Übersicht erst NACH "Später"
  // (nicht mehr ganz oben). Sie tauchen zusätzlich in ihrer Datums-Section auf
  // (Heute / Diese Woche / Später …), je nachdem wann sie stattfinden.
  return [
    { key: 'overdue', label: 'Überfällig', icon: AlertTriangle, color: '#FF3B30', tasks: sortGroup(overdue) },
    { key: 'today', label: 'Heute', icon: Clock, color: '#FF9500', tasks: sortGroup(today) },
    { key: 'tomorrow', label: 'Morgen', icon: CalendarDays, color: '#007AFF', tasks: sortGroup(tomorrow) },
    { key: 'week', label: 'Diese Woche', icon: CalendarDays, color: '#5856D6', tasks: sortGroup(thisWeek) },
    { key: 'later', label: 'Später', icon: CalendarDays, color: '#8E8E93', tasks: sortGroup(later) },
    { key: 'birthdays', label: 'Geburtstage', icon: Cake, color: '#FF2D92', tasks: sortByDate(birthdays) },
    { key: 'nodate', label: 'Ohne Datum', icon: Circle, color: '#8E8E93', tasks: sortGroup(noDate) },
    { key: 'past_events', label: 'Vergangene Termine', icon: CalendarDays, color: '#8E8E93', tasks: sortGroup(pastEvents) },
    { key: 'recurring', label: 'Wiederkehrend', icon: Repeat, color: '#30B0C7', tasks: sortByDate(recurring) },
  ].filter((g) => g.tasks.length > 0);
}

function parseTaskDate(task) {
  if (!task?.date) return null;
  const d = parseISO(String(task.date));
  return Number.isNaN(d.getTime()) ? null : d;
}

function getEventEndDate(task) {
  if (!task) return null;
  const datePart = String(task.date_end || task.date || '').slice(0, 10);
  if (!datePart) return null;

  const rawEnd = String(task.time_end || task.time || '23:59');
  const m = rawEnd.match(/(\d{1,2}):(\d{2})/);
  const hh = String(Math.min(23, Math.max(0, Number(m?.[1]) || 23))).padStart(2, '0');
  const mm = String(Math.min(59, Math.max(0, Number(m?.[2]) || 59))).padStart(2, '0');
  const dt = new Date(`${datePart}T${hh}:${mm}:00`);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function isEventEnded(task, nowTs = Date.now()) {
  if (task?.type !== 'event') return false;
  const end = getEventEndDate(task);
  return !!end && end.getTime() < nowTs;
}

function matchesSourceFilter(task, source) {
  if (source === 'groups') {
    return !!task.group_id;
  }
  if (source === 'shared') {
    return task.is_owner === false;
  }
  if (source === 'shared_direct') {
    return task.is_owner === false && !task.group_id;
  }
  if (source === 'shared_groups') {
    return task.is_owner === false && !!task.group_id;
  }
  if (typeof source === 'string' && source.startsWith('group:')) {
    const groupId = source.slice('group:'.length);
    if (!groupId) return true;
    return String(task.group_id || '') === groupId;
  }
  if (source === 'not_owned') {
    return task.is_owner === false;
  }
  return true;
}

function getPlannedHoursRemainingToday(tasks, nowDate = new Date()) {
  const toMins = (time) => {
    if (!time) return null;
    const [h, m] = String(time).split(':').map((v) => parseInt(v, 10));
    if (Number.isNaN(h) || Number.isNaN(m)) return null;
    return (h * 60) + m;
  };

  const nowMins = nowDate.getHours() * 60 + nowDate.getMinutes();
  let total = 0;

  tasks.forEach((t) => {
    const start = toMins(t.time);
    if (start === null) return;
    const endRaw = toMins(t.time_end);
    const end = endRaw && endRaw > start ? endRaw : start + 60;

    const segStart = Math.max(start, nowMins);
    const segEnd = Math.min(24 * 60, end);
    if (segEnd <= segStart) return;

    total += (segEnd - segStart);
  });

  return total / 60;
}

function buildSmartInsights({
  overdueCount,
  todayCount,
  urgentTodayCount,
  freeHours,
  upcomingEventsCount,
  remainingHoursToday,
  weekCompletionRate,
  completedTodayCount,
  totalTodayCount,
}) {
  const hour = new Date().getHours();
  const isMorning = hour >= 5 && hour < 12;
  const isAfternoon = hour >= 12 && hour < 18;
  const isEvening = hour >= 18 || hour < 5;

  const freeHoursLabel = `${Math.max(0, freeHours).toFixed(1).replace('.', ',')}h`;
  const capacity = Math.max(1, Math.min(6, Math.round(Math.max(0, freeHours) / 1.5)));
  const todayProgress = totalTodayCount > 0 ? Math.round((completedTodayCount / totalTodayCount) * 100) : 0;

  const items = [];

  // 1. Tageszeit-Kontext (Motivation / Empfehlung)
  if (isMorning) {
    items.push({
      key: 'timeofday',
      icon: Coffee,
      color: '#FF9500',
      label: 'Morgen-Fokus',
      text: overdueCount > 0
        ? `Start mit den ${overdueCount} überfälligen Aufgaben – dann den Tag frei gestalten.`
        : urgentTodayCount > 0
          ? `${urgentTodayCount} dringende Aufgaben heute. Starte mit der wichtigsten, solange Energie hoch.`
          : totalTodayCount > 0
            ? `Guter Morgen! ${totalTodayCount} Aufgaben warten. Plane die 3 wichtigsten für heute.`
            : `Guter Morgen! Kein Druck heute – nutze die Zeit für Planung oder neue Ziele.`,
    });
  } else if (isAfternoon) {
    items.push({
      key: 'timeofday',
      icon: Zap,
      color: '#007AFF',
      label: 'Nachmittag',
      text: totalTodayCount > 0 && completedTodayCount === 0
        ? `Nachmittag läuft – ${totalTodayCount} Aufgaben noch offen. Konzentriere dich auf eine Aufgabe auf einmal.`
        : completedTodayCount > 0
          ? `Gut gemacht! ${completedTodayCount} erledigt. Noch ${totalTodayCount - completedTodayCount} übrig, du schaffst das.`
          : `Nachmittag – ${freeHoursLabel} frei. Perfekte Zeit für tiefes Arbeiten.`,
    });
  } else {
    items.push({
      key: 'timeofday',
      icon: Moon,
      color: '#5856D6',
      label: 'Abend',
      text: completedTodayCount > 0
        ? `${completedTodayCount} Aufgaben heute erledigt – starker Tag! Bereite morgen kurz vor.`
        : overdueCount > 0
          ? `${overdueCount} Aufgaben noch offen. Schließe das Wichtigste ab, der Rest wartet auf morgen.`
          : `Ruhiger Abend. Kein offener Druck – gut für Regeneration und Planung von morgen.`,
    });
  }

  // 2. Überfällig / Dringend – Alarm wenn nötig
  if (overdueCount > 0) {
    items.push({
      key: 'overdue',
      icon: AlertTriangle,
      color: '#FF3B30',
      label: 'Überfällig',
      text: overdueCount === 1
        ? `1 Aufgabe ist überfällig – erledige sie zuerst, bevor Neues dazukommt.`
        : `${overdueCount} Aufgaben sind überfällig. Priorisiere oder verschiebe sie bewusst.`,
      badge: overdueCount,
      badgeColor: '#FF3B30',
    });
  } else if (urgentTodayCount > 0) {
    items.push({
      key: 'urgent',
      icon: Flame,
      color: '#FF6B00',
      label: 'Dringend heute',
      text: `${urgentTodayCount} dringende Aufgabe${urgentTodayCount > 1 ? 'n' : ''} für heute. Konzentriere dich auf die eine wichtigste zuerst.`,
      badge: urgentTodayCount,
      badgeColor: '#FF6B00',
    });
  }

  // 3. Tagesfortschritt
  if (totalTodayCount > 0) {
    items.push({
      key: 'progress',
      icon: CheckCheck,
      color: '#34C759',
      label: 'Heute Fortschritt',
      text: todayProgress === 100
        ? `Alle Aufgaben für heute erledigt! Ausgezeichnete Leistung.`
        : todayProgress >= 50
          ? `${completedTodayCount} von ${totalTodayCount} erledigt (${todayProgress}%). Gutes Tempo – weiter so!`
          : completedTodayCount > 0
            ? `${completedTodayCount} von ${totalTodayCount} erledigt. Fokussiere die nächste Aufgabe.`
            : `${totalTodayCount} Aufgaben heute geplant. Starte mit der ersten – Momentum entsteht durch Action.`,
      progress: todayProgress,
    });
  }

  // 4. Wochenperformance / Kapazität
  if (weekCompletionRate >= 80) {
    items.push({
      key: 'week',
      icon: TrendingUp,
      color: '#30D158',
      label: 'Woche',
      text: `${weekCompletionRate}% der Wochenaufgaben erledigt – du bist im Flow!`,
    });
  } else if (upcomingEventsCount > 0) {
    items.push({
      key: 'capacity',
      icon: CalendarDays,
      color: '#5856D6',
      label: 'Termine',
      text: remainingHoursToday <= 1
        ? `Heute kaum Zeit verbleibend – nur das Wichtigste.`
        : `${freeHoursLabel} frei, ${upcomingEventsCount} Termin${upcomingEventsCount > 1 ? 'e' : ''} bald. Plane Puffer davor und danach.`,
    });
  } else if (freeHours > 0) {
    items.push({
      key: 'capacity',
      icon: CalendarDays,
      color: '#5856D6',
      label: 'Kapazität',
      text: freeHours >= 4
        ? `${freeHoursLabel} freie Zeit – genug für ${capacity} fokussierte Aufgaben.`
        : `${freeHoursLabel} verbleibend – realistisch 1–2 Aufgaben einplanen.`,
    });
  }

  return items;
}

// Server-Paging: erst die nächsten 160 Einträge, per "Weitere laden" in
// 160er-Schritten nach (Obergrenze 1000 = Server-Maximum).
const DASHBOARD_FETCH_LIMIT = 160;
const DASHBOARD_FETCH_STEP = 160;
const DASHBOARD_FETCH_MAX = 1000;
// Pro Abschnitt werden Karten in diesen Schritten eingeblendet.
const SECTION_PAGE_SIZE = 18;
// Gilt nur noch für das Aufklappen wiederkehrender Serien (virtuelle
// Termine). Echte Einträge kommen ohne Zeit-Obergrenze, begrenzt nur
// durch DASHBOARD_FETCH_LIMIT (die nächsten N nach Datum).
const DASHBOARD_HORIZON_DAYS = '28';
const DASHBOARD_COMPLETED_LOOKBACK_DAYS = '30';
const INITIAL_GROUP_VISIBLE = 18;

function initialVisibleCountMap(groups) {
  const map = {};
  groups.forEach((group) => {
    map[group.key] = INITIAL_GROUP_VISIBLE;
  });
  return map;
}

function DashboardLoadingState() {
  return (
    <div className="dashboard-loading-wrap" aria-live="polite" aria-busy="true">
      {[0, 1, 2].map((section) => (
        <div key={section} className="dash-loading-section">
          <div className="dash-loading-header beequ-shimmer" />
          <div className="dash-loading-list">
            {[0, 1, 2].map((row) => (
              <div key={`${section}_${row}`} className="dash-loading-card beequ-shimmer" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export default function Dashboard() {
  const tasks = useTaskStore((s) => s.tasks);
  const fetchTasks = useTaskStore((s) => s.fetchTasks);
  const filter = useTaskStore((s) => s.filter);
  const setFilter = useTaskStore((s) => s.setFilter);
  const loading = useTaskStore((s) => s.loading);
  const groupsFromStore = useGroupStore((s) => s.groups);
  const fetchGroups = useGroupStore((s) => s.fetchGroups);
  const { limit, atLimit } = usePlan();
  const [showCompleted, setShowCompleted] = useState(false);
  // Standard: Heute, Morgen, Diese Woche und Später offen — alle anderen
  // Abschnitte (inkl. Wiederkehrend) starten zugeklappt. Hier stehen nur
  // die vom Nutzer umgeschalteten Abschnitte.
  const [collapsedSections, setCollapsedSections] = useState({});
  const isSectionCollapsed = (key) => (
    Object.prototype.hasOwnProperty.call(collapsedSections, key)
      ? collapsedSections[key]
      : !SECTIONS_OPEN_BY_DEFAULT.has(key)
  );
  const [groupVisibleCounts, setGroupVisibleCounts] = useState({});
  // Wie viele Einträge vom Server geholt werden (wächst per "Weitere laden").
  // Ref, damit Intervall/Fokus-Refresh immer das aktuelle Limit nutzen.
  const dashboardHasMore = useTaskStore((s) => s.dashboardHasMore === true);
  const [fetchLimit, setFetchLimit] = useState(DASHBOARD_FETCH_LIMIT);
  const fetchLimitRef = useRef(DASHBOARD_FETCH_LIMIT);
  const [loadingMore, setLoadingMore] = useState(false);
  const [showTaskLimitModal, setShowTaskLimitModal] = useState(false);
  const [showManualModal, setShowManualModal] = useState(false);
  // Neu erstellte Termine und Aufgaben direkt im Detail oeffnen (wie beim Antippen einer Karte).
  const { detailTask: createdDetailTask, openTask: openCreatedTask, closeTask: closeCreatedTask } = useOpenTask();
  // Standard beim Erstellen ist "Termin"; "Aufgabe" nur, wenn ausdruecklich gewaehlt.
  const [manualType, setManualType] = useState('event');
  const openManual = (type = 'event') => {
    setManualType(type === 'task' ? 'task' : 'event');
    setShowManualModal(true);
  };

  // Desktop-Tastenkürzel: N = neue Aufgabe, T = neuer Termin
  // (nicht beim Tippen in Feldern und nicht mit Strg/Cmd/Alt).
  useEffect(() => {
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const t = e.target;
      const tag = t?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t?.isContentEditable) return;
      if (document.querySelector('.modal-overlay, [role="dialog"]')) return;
      const key = e.key.toLowerCase();
      if (key === 'n' || key === 't') {
        e.preventDefault();
        setManualType(key === 't' ? 'event' : 'task');
        setShowManualModal(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const [nowTs, setNowTs] = useState(Date.now());
  const [aiCollapsed, setAiCollapsed] = useState(false);
  const [focusCollapsed, setFocusCollapsed] = useState(false);
  const [topCollapsed, setTopCollapsed] = useState(() => {
    try { return localStorage.getItem('dash_top_collapsed') === 'true'; } catch { return false; }
  });

  const toggleTop = () => setTopCollapsed(v => {
    const next = !v;
    try { localStorage.setItem('dash_top_collapsed', next); } catch {}
    return next;
  });

  useEffect(() => {
    fetchGroups();

    // Load all tasks (open AND closed), let frontend filter do the rest
    fetchTasks({
      lite: 'true',
      limit: String(fetchLimitRef.current),
      horizon_days: DASHBOARD_HORIZON_DAYS,
      completed_lookback_days: DASHBOARD_COMPLETED_LOOKBACK_DAYS,
    }, { force: true });

    // Auto-refresh so newly shared/group tasks appear without manual reload.
    // Mit aktivem Realtime kommen Änderungen sofort per Event
    // (beequ:tasks-changed) → dann nur noch alle 5 min als Sicherheitsnetz.
    // Spart viel Datenverkehr, wenn die App lange offen ist.
    let lastAutoRefreshAt = Date.now();
    const interval = setInterval(() => {
      const minGap = window.__beequRealtimeActive ? 300000 : 60000;
      if (Date.now() - lastAutoRefreshAt < minGap - 1000) return;
      if (!document.hidden) {
        lastAutoRefreshAt = Date.now();
        fetchTasks({
          lite: 'true',
          limit: String(fetchLimitRef.current),
          horizon_days: DASHBOARD_HORIZON_DAYS,
          completed_lookback_days: DASHBOARD_COMPLETED_LOOKBACK_DAYS,
        });
      }
    }, 60000);

    const fetchDashboard = (opts = {}) => {
      fetchTasks({
        lite: 'true',
        limit: String(fetchLimitRef.current),
        horizon_days: DASHBOARD_HORIZON_DAYS,
        completed_lookback_days: DASHBOARD_COMPLETED_LOOKBACK_DAYS,
      }, opts);
    };

    // Debounce: `focus` und `visibilitychange` feuern beide beim Tab-Return.
    // Ohne Debounce schickt das zwei identische API-Calls in Millisekunden-Abstand.
    let refreshTimer = null;
    const refreshOnFocus = () => {
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        if (!document.hidden) fetchDashboard({ force: true });
      }, 300);
    };
    const refreshOnTaskChanged = () => {
      fetchDashboard({ force: true });
    };
    window.addEventListener('focus', refreshOnFocus);
    document.addEventListener('visibilitychange', refreshOnFocus);
    window.addEventListener('beequ:tasks-changed', refreshOnTaskChanged);

    return () => {
      clearInterval(interval);
      if (refreshTimer) clearTimeout(refreshTimer);
      window.removeEventListener('focus', refreshOnFocus);
      document.removeEventListener('visibilitychange', refreshOnFocus);
      window.removeEventListener('beequ:tasks-changed', refreshOnTaskChanged);
    };
  }, []);

  useEffect(() => {
    const source = filter.source || 'all';
    if (typeof source === 'string' && source.startsWith('group:')) {
      const groupId = source.slice('group:'.length);
      const stillExists = (groupsFromStore || []).some((g) => String(g.id) === groupId);
      if (!stillExists) setFilter('source', 'all');
    }
  }, [filter.source, groupsFromStore, setFilter]);

  useEffect(() => {
    let intervalId = null;
    let timeoutId = null;

    const syncNow = () => setNowTs(Date.now());
    const startMinuteAlignedTicker = () => {
      const msToNextMinute = 60000 - (Date.now() % 60000) + 30;
      timeoutId = setTimeout(() => {
        syncNow();
        intervalId = setInterval(syncNow, 60000);
      }, msToNextMinute);
    };

    const onVisibilityOrFocus = () => syncNow();

    startMinuteAlignedTicker();
    window.addEventListener('focus', onVisibilityOrFocus);
    document.addEventListener('visibilitychange', onVisibilityOrFocus);

    return () => {
      if (timeoutId) clearTimeout(timeoutId);
      if (intervalId) clearInterval(intervalId);
      window.removeEventListener('focus', onVisibilityOrFocus);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
    };
  }, []);

  const filtered = useMemo(() => {
    const search = (filter.search || '').toLowerCase();
    const source = filter.source || 'all';
    return tasks.filter((t) => {
      if (filter.category && t.category_id !== filter.category) return false;
      if (filter.priority && t.priority !== filter.priority) return false;
      if (filter.completed !== null && t.completed !== filter.completed) return false;
      if (!matchesSourceFilter(t, source)) return false;
      if (search && !(t.title || '').toLowerCase().includes(search)) return false;
      return true;
    });
  }, [tasks, filter.category, filter.priority, filter.completed, filter.search, filter.source]);

  const deduplicated = useMemo(
    () => deduplicateRecurring(filtered.filter((t) => !t.completed)),
    [filtered]
  );

  const groups = useMemo(() => groupTasksByDate(deduplicated), [deduplicated]);

  useEffect(() => {
    setGroupVisibleCounts((prev) => {
      const next = { ...initialVisibleCountMap(groups), ...prev };
      const validKeys = new Set(groups.map((g) => g.key));
      Object.keys(next).forEach((key) => {
        if (!validKeys.has(key)) delete next[key];
      });
      return next;
    });
  }, [groups]);

  const completedTasks = useMemo(
    () => filtered
      .filter((t) => t.completed)
      .sort((a, b) => compareAsc(parseISO(b.updated_at || b.created_at), parseISO(a.updated_at || a.created_at)))
      .slice(0, 20),
    [filtered]
  );

  const todayTasks = useMemo(
    () => deduplicated.filter((t) => {
      const d = parseTaskDate(t);
      if (!(d && isToday(d))) return false;
      if (t.type === 'event' && isEventEnded(t, nowTs)) return false;
      return true;
    }),
    [deduplicated, nowTs]
  );

  const overdueCount = useMemo(
    () => deduplicated.filter((t) => {
      const d = parseTaskDate(t);
      if (!d || !isPast(d) || isToday(d)) return false;
      // Beendete Termine sind nicht überfällig
      if (isEventEnded(t, nowTs)) return false;
      return true;
    }).length,
    [deduplicated, nowTs]
  );

  const urgentTodayCount = useMemo(
    () => todayTasks.filter((t) => t.priority === 'urgent' || t.priority === 'high').length,
    [todayTasks]
  );

  const upcomingEventsCount = useMemo(
    () => deduplicated.filter((t) => {
      const d = parseTaskDate(t);
      if (!d) return false;
      if (t.type !== 'event') return false;
      if (isEventEnded(t, nowTs)) return false;
      return isToday(d) || isTomorrow(d);
    }).length,
    [deduplicated, nowTs]
  );

  const remainingHoursToday = useMemo(() => {
    const now = new Date(nowTs);
    const minsLeft = Math.max(0, (24 * 60) - (now.getHours() * 60 + now.getMinutes()));
    return minsLeft / 60;
  }, [nowTs]);

  const plannedHoursRemainingToday = useMemo(
    () => getPlannedHoursRemainingToday(todayTasks, new Date(nowTs)),
    [todayTasks, nowTs]
  );

  const freeHours = useMemo(
    () => Math.max(0, remainingHoursToday - plannedHoursRemainingToday),
    [remainingHoursToday, plannedHoursRemainingToday]
  );

  const weekCompletionRate = useMemo(() => {
    const weekTasks = tasks.filter((t) => {
      const d = parseTaskDate(t);
      return d && isThisWeek(d, { weekStartsOn: 1 });
    });
    return weekTasks.length > 0
      ? Math.round((weekTasks.filter((t) => t.completed).length / weekTasks.length) * 100)
      : 0;
  }, [tasks]);

  const insights = useMemo(() => buildSmartInsights({
    overdueCount,
    todayCount: todayTasks.length,
    urgentTodayCount,
    freeHours,
    upcomingEventsCount,
    remainingHoursToday,
    weekCompletionRate,
    completedTodayCount: todayTasks.filter(t => t.completed).length,
    totalTodayCount: todayTasks.length,
  }), [overdueCount, todayTasks, urgentTodayCount, freeHours, upcomingEventsCount, remainingHoursToday, weekCompletionRate]);

  const greetingHour = new Date().getHours();
  const greeting = greetingHour < 12 ? 'Guten Morgen' : greetingHour < 18 ? 'Guten Tag' : 'Guten Abend';

  const toggleSection = (key) => {
    setCollapsedSections((s) => ({ ...s, [key]: !isSectionCollapsed(key) }));
  };

  const showMoreInSection = (key) => {
    setGroupVisibleCounts((s) => ({
      ...s,
      [key]: (s[key] || INITIAL_GROUP_VISIBLE) + SECTION_PAGE_SIZE,
    }));
  };

  const showLessInSection = (key) => {
    setGroupVisibleCounts((s) => ({ ...s, [key]: INITIAL_GROUP_VISIBLE }));
  };

  // Alles Geladene ist sichtbar, der Server hat aber noch mehr -> nächste
  // Seite holen und direkt einen Schritt weiter einblenden.
  const canLoadMoreFromServer = dashboardHasMore && fetchLimit < DASHBOARD_FETCH_MAX;
  const loadMoreFromServer = async (key) => {
    if (loadingMore || !canLoadMoreFromServer) return;
    const next = Math.min(DASHBOARD_FETCH_MAX, fetchLimitRef.current + DASHBOARD_FETCH_STEP);
    fetchLimitRef.current = next;
    setFetchLimit(next);
    setLoadingMore(true);
    try {
      await fetchTasks({
        lite: 'true',
        limit: String(next),
        horizon_days: DASHBOARD_HORIZON_DAYS,
        completed_lookback_days: DASHBOARD_COMPLETED_LOOKBACK_DAYS,
      }, { force: true });
    } finally {
      setLoadingMore(false);
    }
    showMoreInSection(key);
  };

  const priorities = [
    { value: null,     label: 'Alle',     color: null },
    { value: 'urgent', label: 'Dringend', color: '#FF3B30' },
    { value: 'high',   label: 'Hoch',     color: '#FF9500' },
    { value: 'medium', label: 'Mittel',   color: '#007AFF' },
    { value: 'low',    label: 'Niedrig',  color: '#34C759' },
  ];

  // Offene Aufgaben pro Prioritaet (fuer die Zahlen in den Filter-Pillen)
  const priorityCounts = { all: 0 };
  for (const t of tasks) {
    if (t.completed) continue;
    priorityCounts.all += 1;
    if (t.priority) priorityCounts[t.priority] = (priorityCounts[t.priority] || 0) + 1;
  }

  // "Wiederkehrend" steht ganz unten (nach "Erledigt"), die uebrigen Sections oben.
  const mainGroups = groups.filter((g) => g.key !== 'recurring');
  const recurringGroup = groups.find((g) => g.key === 'recurring');
  const renderSection = (group) => {
    const Icon = group.icon;
    const collapsed = isSectionCollapsed(group.key);
    const visibleCount = groupVisibleCounts[group.key] || INITIAL_GROUP_VISIBLE;
    const visibleTasks = group.tasks.slice(0, visibleCount);
    const hiddenCount = group.tasks.length - visibleTasks.length;
    const hasMore = hiddenCount > 0;
    // Nur "Später" und "Ohne Datum" können vom Server-Limit abgeschnitten
    // sein (Sortierung: nach Datum, Einträge ohne Datum zuletzt).
    const serverMore = !hasMore && canLoadMoreFromServer && (group.key === 'later' || group.key === 'nodate');
    const isExpanded = !hasMore && !serverMore && group.tasks.length > INITIAL_GROUP_VISIBLE;
    return (
      <div key={group.key} className="dash-section" data-section={group.key}>
        <button
          className="dash-section-header"
          onClick={() => toggleSection(group.key)}
        >
          <div className="dash-section-left">
            <div className="dash-section-icon" style={{ background: `${group.color}15`, color: group.color }}>
              <Icon size={16} />
            </div>
            <span className="dash-section-title">{group.label}</span>
            <span className="dash-section-count">{group.tasks.length}</span>
          </div>
          <ChevronDown
            size={16}
            className={`dash-section-chevron ${collapsed ? '' : 'open'}`}
          />
        </button>
        <AnimatePresence initial={false}>
          {!collapsed && (
            <motion.div
              className="dash-section-list"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.24, ease: 'easeInOut' }}
            >
              {visibleTasks.map((task, i) => (
                <TaskCard key={task.id} task={task} index={i} showDashboardDateTile disableLayout />
              ))}
              {(hasMore || serverMore || isExpanded) && (
                <button
                  className={`dash-section-expander ${isExpanded ? 'expanded' : ''}`}
                  disabled={serverMore && loadingMore}
                  onClick={() => {
                    if (hasMore) showMoreInSection(group.key);
                    else if (serverMore) loadMoreFromServer(group.key);
                    else showLessInSection(group.key);
                  }}
                >
                  <span className="dash-section-expander-line" aria-hidden />
                  <span className="dash-section-expander-copy">
                    <ChevronsDown size={14} className="dash-section-expander-icon" />
                    {hasMore
                      ? `${Math.min(SECTION_PAGE_SIZE, hiddenCount)} weitere anzeigen${hiddenCount > SECTION_PAGE_SIZE ? ` (${hiddenCount} insgesamt)` : ''}`
                      : serverMore
                        ? (loadingMore ? 'Lädt …' : 'Weitere laden')
                        : 'Weniger anzeigen'}
                  </span>
                  <span className="dash-section-expander-line" aria-hidden />
                </button>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  };

  return (
    <div className="dashboard-page">
      {/* Header */}
      <motion.div
        className="page-header"
        initial={{ opacity: 0, y: -10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4 }}
      >
        <div className="page-header-left">
          <h2>{greeting} 👋</h2>
          <p>Was steht heute an?</p>
        </div>
        <button className="dash-top-toggle" onClick={toggleTop} aria-label="Eingabe ein-/ausblenden">
          <ChevronDown size={18} className={`dash-top-toggle-chevron${topCollapsed ? ' rotated' : ''}`} />
        </button>
      </motion.div>

      {/* Task-Limit Warning / Upgrade Modal */}
      {showTaskLimitModal && (
        <UpgradeModal feature="tasks" onClose={() => setShowTaskLimitModal(false)} />
      )}

      {/* Task Creation + Focus – collapsible on mobile */}
      <AnimatePresence initial={false}>
        {!topCollapsed && (
          <motion.div
            key="top-panel"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.25, ease: 'easeInOut' }}
            style={{ overflow: 'hidden' }}
          >
      {/* Task Creation */}
      <div className="task-creation-stack">
        {atLimit('tasks', tasks.filter(t => !t.completed).length) && (
          <div
            className="task-limit-banner"
            onClick={() => setShowTaskLimitModal(true)}
          >
            Du hast das Limit von <strong>{limit('tasks')}</strong> offenen Aufgaben &amp; Terminen erreicht.
            <span className="task-limit-upgrade">Upgrade für unbegrenzte Aufgaben →</span>
          </div>
        )}
              <AIInput />
              <div className="create-dock dashboard-manual-launcher">
                <button
                  type="button"
                  className="create-dock-main"
                  onClick={() => openManual('event')}
                  aria-label="Manuell erstellen"
                >
                  <span className="create-orb" aria-hidden="true">
                    <span className="create-orb-halo" />
                    <span className="create-orb-core">
                      <span className="create-orb-shine" />
                      <Plus size={20} strokeWidth={2.7} className="create-orb-plus" />
                    </span>
                  </span>
                  <span className="create-dock-copy">
                    <strong>Manuell erstellen</strong>
                    <span>Ohne KI – alle Felder selbst festlegen</span>
                  </span>
                </button>
                <div className="create-dock-quick">
                  <button type="button" className="create-dock-chip task" onClick={() => openManual('task')}>
                    <CheckCircle2 size={15} />
                    Aufgabe
                    <kbd>N</kbd>
                  </button>
                  <button type="button" className="create-dock-chip event" onClick={() => openManual('event')}>
                    <CalendarDays size={15} />
                    Termin
                    <kbd>T</kbd>
                  </button>
                </div>
              </div>
      </div>

      <section className="smart-insights" aria-label="Smart Insights">
        <div className="smart-insights-head">
          <div className="smart-insights-title">
            <span className="smart-insights-title-icon" aria-hidden="true">
              <Target size={16} strokeWidth={2.4} />
            </span>
            <span className="smart-insights-title-text">
              Fokus heute
              <small>{new Date().toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' })}</small>
            </span>
          </div>
          <div className="smart-insights-meta-wrap">
            <span className="smart-insights-meta"><b>{todayTasks.length}</b> Heute</span>
            <span className={`smart-insights-meta${overdueCount > 0 ? ' is-alert' : ''}`}><b>{overdueCount}</b> Überfällig</span>
            <span className={`smart-insights-meta${weekCompletionRate >= 70 ? ' is-good' : ''}`}><b>{weekCompletionRate}%</b> Woche</span>
          </div>
        </div>
        <FocusTimer />
        <div className="smart-insights-list">
          {insights.map((item) => {
            const Icon = item.icon;
            return (
              <article
                key={item.key}
                className={`smart-insight-item${item.badge ? ' smart-insight-item--alert' : ''}`}
                style={{ '--insight-color': item.color }}
              >
                <div className="smart-insight-icon" style={{ background: `${item.color}1f`, color: item.color }}>
                  <Icon size={16} strokeWidth={2.2} />
                </div>
                <div className="smart-insight-body">
                  {item.label && <span className="smart-insight-label" style={{ color: item.color }}>{item.label}</span>}
                  <p>{item.text}</p>
                  {item.progress !== undefined && (
                    <div className="smart-insight-progress">
                      <div className="smart-insight-progress-bar" style={{ width: `${item.progress}%`, background: item.color }} />
                    </div>
                  )}
                </div>
                {item.badge && (
                  <span className="smart-insight-badge" style={{ background: `${item.badgeColor}18`, color: item.badgeColor }}>
                    {item.badge}
                  </span>
                )}
              </article>
            );
          })}
        </div>
      </section>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Manuell erstellen: gleiches Fenster wie der Plus-Button (DayCreateModal),
          direkt im Formular mit dem gewaehlten Typ. */}
      <AnimatePresence>
        {showManualModal && (
          <DayCreateModal
            key={`manual-${manualType}`}
            date={new Date()}
            tasks={[]}
            initialMode="manual"
            defaultType={manualType}
            onClose={() => setShowManualModal(false)}
            onTaskCreated={(created) => {
              setShowManualModal(false);
              if (created?.id) openCreatedTask(created);
              fetchTasks({
                lite: 'true',
                limit: String(fetchLimitRef.current),
                horizon_days: DASHBOARD_HORIZON_DAYS,
                completed_lookback_days: DASHBOARD_COMPLETED_LOOKBACK_DAYS,
              }, { force: true });
            }}
          />
        )}
      </AnimatePresence>

      {/* Filter Bar */}
      <DashboardFilter
        priorities={priorities}
        counts={priorityCounts}
        search={filter.search}
        priority={filter.priority}
        onSearch={(v) => setFilter('search', v)}
        onPriority={(v) => setFilter('priority', v)}
      />

      {/* Date-Grouped Task Sections */}
      {loading && tasks.length === 0 ? (
        <DashboardLoadingState />
      ) : mainGroups.length > 0 ? (
        mainGroups.map(renderSection)
      ) : (
        <div className="empty-state">
          <div className="empty-state-icon">
            <CheckCircle2 size={36} />
          </div>
          <h3>Alles erledigt!</h3>
          <p>Nutze die KI-Eingabe oder manuelle Eingabe oben, um neue Aufgaben zu erstellen.</p>
        </div>
      )}

      {/* Completed Tasks */}
      {completedTasks.length > 0 && (
        <div className="dash-section dash-section-completed">
          <button
            className="dash-section-header"
            onClick={() => setShowCompleted(!showCompleted)}
          >
            <div className="dash-section-left">
              <div className="dash-section-icon" style={{ background: 'rgba(52,199,89,0.1)', color: '#34C759' }}>
                <CheckCircle2 size={16} />
              </div>
              <span className="dash-section-title">Erledigt</span>
              <span className="dash-section-count">{completedTasks.length}</span>
            </div>
            <ChevronDown
              size={16}
              className={`dash-section-chevron ${showCompleted ? 'open' : ''}`}
            />
          </button>
          <AnimatePresence initial={false}>
            {showCompleted && (
              <motion.div
                className="dash-section-list"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.2 }}
              >
                {completedTasks.map((task, i) => (
                  <TaskCard key={task.id} task={task} index={i} showDashboardDateTile disableLayout />
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}

      {/* Wiederkehrende Eintraege gesammelt (eine Karte pro Serie) */}
      {recurringGroup && renderSection(recurringGroup)}

      {createdDetailTask && (
        <TaskDetailModal task={createdDetailTask} onClose={closeCreatedTask} />
      )}
    </div>
  );
}

