// Sofort-Anzeige wiederkehrender Eintraege im Kalender.
// Der Server berechnet die Vorkommen einer Serie (virtuelle IDs
// "v_<vorlage>_<YYYY-MM-DD>"). Bis seine Antwort fuer einen noch nicht
// geladenen Zeitraum da ist, rechnen wir die Vorkommen hier mit denselben
// Regeln vor — damit Serien ohne Nachladezeit erscheinen. Die Server-
// Antwort ersetzt diese Vorschau danach vollstaendig (gleiche IDs).
import { getSeriesParentId } from './taskSeries';

const EXCLUDED_KEY = 'beequ:recurrence-excluded:v1';
const MAX_EXCLUDED = 400;

function pad(n) { return String(n).padStart(2, '0'); }
function ymdStr(y, m, d) { return `${y}-${pad(m)}-${pad(d)}`; }
function parseYmd(value) {
  const m = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) } : null;
}
function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
function addDays(ymd, days) {
  const dt = new Date(Date.UTC(ymd.y, ymd.m - 1, ymd.d + days));
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}
function addMonths(ymd, months, anchorDay) {
  const total = ymd.y * 12 + (ymd.m - 1) + months;
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  return { y, m, d: Math.min(anchorDay, daysInMonth(y, m)) };
}

// Spiegelt calcNextDate aus api/tasks.js.
export function nextOccurrence(current, rule, interval, anchor) {
  const ymd = parseYmd(current);
  if (!ymd || !rule) return null;
  const i = Math.max(1, Number(interval) || 1);
  const a = parseYmd(anchor) || ymd;
  switch (rule) {
    case 'daily': { const r = addDays(ymd, i); return ymdStr(r.y, r.m, r.d); }
    case 'weekly': { const r = addDays(ymd, 7 * i); return ymdStr(r.y, r.m, r.d); }
    case 'biweekly': { const r = addDays(ymd, 14 * i); return ymdStr(r.y, r.m, r.d); }
    case 'monthly': { const r = addMonths(ymd, i, a.d); return ymdStr(r.y, r.m, r.d); }
    case 'yearly': {
      const y = ymd.y + i;
      return ymdStr(y, a.m, Math.min(a.d, daysInMonth(y, a.m)));
    }
    case 'weekdays': {
      let cur = addDays(ymd, 1);
      for (let g = 0; g < 10; g += 1) {
        const dow = new Date(Date.UTC(cur.y, cur.m - 1, cur.d)).getUTCDay();
        if (dow !== 0 && dow !== 6) break;
        cur = addDays(cur, 1);
      }
      return ymdStr(cur.y, cur.m, cur.d);
    }
    default: return null;
  }
}

// ── Lokal geloeschte/ausgeblendete Vorkommen merken ─────────────────────
// Sonst wuerde die Vorschau ein gerade geloeschtes Vorkommen kurz wieder
// zeigen, bis der Server antwortet.
let excluded = null;
function loadExcluded() {
  if (excluded) return excluded;
  try {
    const raw = JSON.parse(localStorage.getItem(EXCLUDED_KEY) || '[]');
    excluded = new Set(Array.isArray(raw) ? raw : []);
  } catch {
    excluded = new Set();
  }
  return excluded;
}
function persistExcluded() {
  try {
    const list = Array.from(loadExcluded()).slice(-MAX_EXCLUDED);
    excluded = new Set(list);
    localStorage.setItem(EXCLUDED_KEY, JSON.stringify(list));
  } catch { /* ignore quota */ }
}
export function excludeOccurrence(seriesId, date) {
  const day = String(date || '').slice(0, 10);
  if (!seriesId || !day) return;
  loadExcluded().add(`${seriesId}:${day}`);
  persistExcluded();
}
export function excludeSeries(seriesId) {
  if (!seriesId) return;
  loadExcluded().add(`${seriesId}:*`);
  persistExcluded();
}

/**
 * Liefert vorausberechnete Vorkommen fuer [start, end], die in `knownTasks`
 * noch nicht enthalten sind. `knownTasks` = alles, was der Client bereits
 * kennt (Dashboard + gecachte Kalender-Zeitraeume).
 */
export function predictRecurringForRange(knownTasks, start, end) {
  if (!Array.isArray(knownTasks) || knownTasks.length === 0) return [];
  const startStr = String(start || '').slice(0, 10);
  const endStr = String(end || '').slice(0, 10);
  if (!startStr || !endStr) return [];
  // Lokal geloeschte Vorkommen + die, die der Server auslaesst (auch auf
  // anderen Geraeten geloeschte/ausgeblendete) — sonst taucht ein Termin
  // erst auf und verschwindet mit der Server-Antwort wieder.
  const skip = new Set(loadExcluded());

  // Pro Serie: Vorlage bevorzugen (richtiger Anker), sonst fruehestes Vorkommen.
  const reps = new Map();
  const existing = new Set();
  for (const t of knownTasks) {
    if (!t?.date || !t.recurrence_rule) continue;
    const sid = getSeriesParentId(t);
    if (!sid) continue;
    if (Array.isArray(t.recurrence_skip_dates)) {
      for (const d of t.recurrence_skip_dates) skip.add(`${sid}:${String(d).slice(0, 10)}`);
    }
    existing.add(`${sid}:${String(t.date).slice(0, 10)}`);
    const isTemplate = String(t.id) === String(sid);
    const cur = reps.get(sid);
    if (!cur
      || (isTemplate && !cur.isTemplate)
      || (!cur.isTemplate && !isTemplate && String(t.date).slice(0, 10) < String(cur.task.date).slice(0, 10))) {
      reps.set(sid, { task: t, isTemplate });
    }
  }

  const out = [];
  for (const [sid, { task: rep }] of reps) {
    if (skip.has(`${sid}:*`)) continue;
    const anchor = String(rep.date).slice(0, 10);
    if (anchor > endStr) continue;
    const recEnd = rep.recurrence_end ? String(rep.recurrence_end).slice(0, 10) : null;
    const limit = recEnd && recEnd < endStr ? recEnd : endStr;
    if (limit < startStr) continue;

    const spanStart = parseYmd(rep.date);
    const spanEnd = rep.date_end ? parseYmd(rep.date_end) : null;
    const spanDays = spanStart && spanEnd
      ? Math.max(0, Math.round((Date.UTC(spanEnd.y, spanEnd.m - 1, spanEnd.d) - Date.UTC(spanStart.y, spanStart.m - 1, spanStart.d)) / 86400000))
      : 0;

    let cursor = nextOccurrence(anchor, rep.recurrence_rule, rep.recurrence_interval, anchor);
    let guard = 0;
    while (cursor && cursor < startStr && guard < 5000) {
      const n = nextOccurrence(cursor, rep.recurrence_rule, rep.recurrence_interval, anchor);
      if (!n || n <= cursor) { cursor = null; break; }
      cursor = n; guard += 1;
    }
    guard = 0;
    while (cursor && cursor <= limit && guard < 400) {
      const key = `${sid}:${cursor}`;
      if (!existing.has(key) && !skip.has(key)) {
        const endYmd = spanDays > 0 ? addDays(parseYmd(cursor), spanDays) : null;
        const { vote_my_status: _ignoredVote, ...base } = rep;
        out.push({
          ...base,
          id: `v_${sid}_${cursor}`,
          date: cursor,
          date_end: endYmd ? ymdStr(endYmd.y, endYmd.m, endYmd.d) : null,
          completed: false,
          is_virtual: true,
          recurrence_parent_id: sid,
          is_predicted: true,
        });
      }
      const n = nextOccurrence(cursor, rep.recurrence_rule, rep.recurrence_interval, anchor);
      if (!n || n <= cursor) break;
      cursor = n; guard += 1;
    }
  }
  return out;
}
