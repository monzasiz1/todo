const { getPool } = require('./_lib/db');
const { verifyToken, cors } = require('./_lib/auth');
const { cacheManager } = require('./_lib/cache');
const { sendPushToUser } = require('./_lib/pushService');
const { getUserPlan, canUseFeature, paymentRequired } = require('./_lib/plans');
const { broadcast: realtimeBroadcast } = require('./_lib/realtimeBroadcast');
const { ensureAvatarsInStorage } = require('./_lib/avatarSelfHeal');
const { ensureSchemaOnce, hasTable, hasColumn } = require('./_lib/schemaOnce');

const REMINDER_GRACE_WINDOW = '6 hours';
const EVENT_REMINDER_OFFSET = '5 hours';
const EVENT_DEFAULT_START_TIME = '12:00';
function resolveAppTimeZone(value) {
  const fallback = 'Europe/Berlin';
  const candidate = String(value || fallback).trim();
  try {
    new Intl.DateTimeFormat('de-DE', { timeZone: candidate });
    return candidate;
  } catch {
    return fallback;
  }
}

const APP_TIME_ZONE = resolveAppTimeZone(process.env.APP_TIME_ZONE);
// Keep local wall-clock semantics (DST-safe): convert local date+time to timestamptz first, then subtract offset.
const EVENT_DUE_AT_SQL = `(((t.date::date + COALESCE(t.time, TIME '${EVENT_DEFAULT_START_TIME}'))::timestamp AT TIME ZONE '${APP_TIME_ZONE}') - INTERVAL '${EVENT_REMINDER_OFFSET}')`;

// ─── Schema-Migration: tasks.location ─────────────────────────────────────
// Damit ein vergessener Migration-Run nicht das Speichern von Standort-Daten
// blockiert. ADD COLUMN IF NOT EXISTS ist idempotent.
// Laeuft nur noch einmal pro Datenbank (app_schema_marks), nicht mehr
// alle 5 Minuten pro Instanz — ALTER TABLE tasks sperrt sonst die Tabelle.
let locationColumnReady = false;
async function ensureLocationColumn(pool) {
  if (locationColumnReady) return;
  try {
    await ensureSchemaOnce(pool, 'tasks.location.v1', () =>
      pool.query('ALTER TABLE tasks ADD COLUMN IF NOT EXISTS location TEXT')
    );
    locationColumnReady = true;
  } catch (err) {
    console.warn('[tasks] ensureLocationColumn failed:', err.message);
  }
}

// ─── Schema: wer hat die Aufgabe erledigt (tasks.completed_by/_at) ───────
let completedByEnsuredAt = 0;
let completedByAvailable = false;
const COMPLETED_BY_RETRY_MS = 5 * 60 * 1000;
async function ensureCompletedByColumns(pool) {
  if (completedByAvailable) return true;
  const now = Date.now();
  if (now - completedByEnsuredAt < COMPLETED_BY_RETRY_MS) return false;
  try {
    await ensureSchemaOnce(pool, 'tasks.completed_by.v1', async () => {
      await pool.query('ALTER TABLE tasks ADD COLUMN IF NOT EXISTS completed_by INTEGER NULL');
      await pool.query('ALTER TABLE tasks ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ NULL');
    });
    completedByAvailable = true;
  } catch (err) {
    console.warn('[tasks] ensureCompletedByColumns failed:', err.message);
    completedByAvailable = false;
  }
  completedByEnsuredAt = now;
  return completedByAvailable;
}

// Name/Avatar der Person, die erledigt hat, direkt in Listen-Abfragen
// mitliefern (sonst erscheint "Erledigt von" erst nach einem Extra-Request).
function completedByNameSql(alias) {
  return `(SELECT cbu.name FROM users cbu WHERE cbu.id = ${alias}.completed_by) AS completed_by_name,
             (SELECT cbu.avatar_color FROM users cbu WHERE cbu.id = ${alias}.completed_by) AS completed_by_color,
             (SELECT cbu.avatar_url FROM users cbu WHERE cbu.id = ${alias}.completed_by) AS completed_by_avatar_url,`;
}

// ─── Gruppen-Berechtigung pruefen ──────────────────────────────────────────
// Liefert {allowed, reason, message}. Greift fuer Gruppen-Tasks:
//   * Owner/Admin der Gruppe → immer erlaubt
//   * Task-Owner UND Member  → benoetigt edit_own_tasks (per Custom-Rolle
//                              oder Default member_permissions)
//   * Nicht-Owner und Member → benoetigt edit_others_tasks (Standard: aus)
// Bei Tasks ohne Gruppen-Zuordnung: { allowed: true }.
async function canEditGroupTask(pool, taskId, userId) {
  const taskRes = await pool.query('SELECT user_id FROM tasks WHERE id = $1', [taskId]);
  if (!taskRes.rows.length) return { allowed: false, reason: 'not_found', message: 'Aufgabe nicht gefunden', isOwn: false };
  const isOwn = Number(taskRes.rows[0].user_id) === Number(userId);
  let groups;
  try {
    groups = await pool.query(
      `SELECT gt.group_id, gm.role
         FROM group_tasks gt
         JOIN group_members gm ON gm.group_id = gt.group_id AND gm.user_id = $2
        WHERE gt.task_id = $1`,
      [taskId, userId]
    );
  } catch (err) {
    console.warn('[tasks] canEditGroupTask membership lookup failed:', err.message);
    return { allowed: true, isOwn };
  }
  if (!groups.rows.length) return { allowed: true, isOwn };
  let getEffectivePerms = null;
  try { ({ getEffectivePerms } = require('./groups')); } catch { /* ignore */ }
  for (const g of groups.rows) {
    if (g.role === 'owner' || g.role === 'admin') continue;
    let eff = null;
    if (typeof getEffectivePerms === 'function') {
      try {
        eff = await getEffectivePerms(pool, g.group_id, userId);
      } catch (err) {
        console.warn('[tasks] getEffectivePerms failed:', err.message);
      }
    }
    if (!isOwn) {
      if (!(eff && eff.perms && eff.perms.edit_others_tasks === true)) {
        return { allowed: false, reason: 'no_perm', message: 'Fremde Gruppen-Einträge bearbeiten ist für deine Rolle nicht freigegeben', isOwn };
      }
      continue;
    }
    if (eff && eff.perms && !eff.perms.edit_own_tasks) {
      return { allowed: false, reason: 'no_perm', message: 'Eigene Gruppen-Einträge bearbeiten ist für deine Rolle gesperrt', isOwn };
    }
  }
  return { allowed: true, isOwn };
}

function formatReminderDateForLog(value) {
  const reminderDate = new Date(value);
  if (Number.isNaN(reminderDate.getTime())) {
    return String(value);
  }

  return new Intl.DateTimeFormat('de-DE', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: APP_TIME_ZONE,
  }).format(reminderDate);
}

// ─── Timezone-sichere Datums-Helfer ────────────────────────────────────────
// WICHTIG: Alle Recurrence-Berechnungen laufen rein über YYYY-MM-DD Strings
// und UTC-Arithmetik. `new Date('YYYY-MM-DD')` parst als UTC-Mitternacht,
// `setDate`/`getDate` nutzen Local-Time → bei Vercel-UTC kein Problem, aber
// bei lokalem Dev (Europe/Berlin) entstehen Off-by-One-Bugs. Lösung:
// nur UTC-Methoden und String-Parsing verwenden.

function parseYMD(value) {
  if (!value) return null;
  let str;
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return null;
    str = value.toISOString().slice(0, 10);
  } else {
    str = String(value).slice(0, 10);
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return null;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return { y, m, d };
}

function formatYMD(y, m, d) {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function daysInMonth(y, m) {
  // m is 1-indexed. Day 0 of next month = last day of this month.
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function addDaysYMD(ymd, days) {
  const d = new Date(Date.UTC(ymd.y, ymd.m - 1, ymd.d));
  d.setUTCDate(d.getUTCDate() + (Number(days) || 0));
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}

function addMonthsYMD(ymd, months, preferredDay = ymd.d) {
  let y = ymd.y;
  let m = ymd.m + (Number(months) || 0);
  while (m > 12) { m -= 12; y += 1; }
  while (m < 1)  { m += 12; y -= 1; }
  // Tag auf letzten Tag des Zielmonats clampen (kein Rollover Jan31 → Mär3).
  const d = Math.min(preferredDay, daysInMonth(y, m));
  return { y, m, d };
}

function calcNextDate(currentDate, rule, interval, anchorDate = currentDate) {
  if (!currentDate || !rule) return null;
  const i = Math.max(1, Number(interval) || 1);
  const ymd = parseYMD(currentDate);
  if (!ymd) return null;
  const anchorYmd = parseYMD(anchorDate) || ymd;

  switch (rule) {
    case 'daily': {
      const r = addDaysYMD(ymd, i);
      return formatYMD(r.y, r.m, r.d);
    }
    case 'weekly': {
      const r = addDaysYMD(ymd, 7 * i);
      return formatYMD(r.y, r.m, r.d);
    }
    case 'biweekly': {
      const r = addDaysYMD(ymd, 14 * i);
      return formatYMD(r.y, r.m, r.d);
    }
    case 'monthly': {
      const r = addMonthsYMD(ymd, i, anchorYmd.d);
      return formatYMD(r.y, r.m, r.d);
    }
    case 'yearly': {
      const y = ymd.y + i;
      // Feb 29 → Feb 28 in Nicht-Schaltjahren.
      const d = Math.min(anchorYmd.d, daysInMonth(y, anchorYmd.m));
      return formatYMD(y, anchorYmd.m, d);
    }
    case 'weekdays': {
      // Genau einen Werktag (Mo–Fr) nach `currentDate`. `interval` wird
      // hier bewusst ignoriert (entspricht bisherigem Verhalten).
      let cur = addDaysYMD(ymd, 1);
      let guard = 0;
      while (guard < 10) {
        const dow = new Date(Date.UTC(cur.y, cur.m - 1, cur.d)).getUTCDay();
        if (dow !== 0 && dow !== 6) break;
        cur = addDaysYMD(cur, 1);
        guard++;
      }
      return formatYMD(cur.y, cur.m, cur.d);
    }
    default:
      return null;
  }
}

// Behalten für Aufrufer, die ein JS-Date wollen (auf Mitternacht lokal).
function toDateOnly(value) {
  const ymd = parseYMD(value);
  if (!ymd) return null;
  // Anchor auf local-midnight, damit getDate/getMonth in Aufruferlogik passen.
  return new Date(ymd.y, ymd.m - 1, ymd.d, 0, 0, 0, 0);
}

function formatDateOnly(dateObj) {
  if (!(dateObj instanceof Date) || isNaN(dateObj.getTime())) return null;
  // Wichtig: getFullYear/getMonth/getDate (local), NICHT toISOString (UTC) —
  // sonst kippt das Datum bei west-of-UTC Zeitzonen um einen Tag.
  return formatYMD(dateObj.getFullYear(), dateObj.getMonth() + 1, dateObj.getDate());
}

function shiftDate(dateValue, days) {
  const ymd = parseYMD(dateValue);
  if (!ymd) return null;
  const r = addDaysYMD(ymd, Number(days) || 0);
  return formatYMD(r.y, r.m, r.d);
}

// ─── Virtual Recurrence ────────────────────────────────────────────────────
// Instead of storing hundreds of DB rows, we store only the template and
// generate virtual occurrences on-the-fly within a requested date window.
// A concrete row is created only when an occurrence is explicitly modified
// (completed, edited, deleted). Virtual IDs use format: "v_{parentId}_{date}"

function expandRecurringTemplate(template, rangeStart, rangeEnd) {
  if (!template || !template.recurrence_rule || !template.date) return [];

  try {
    // 1. Range-Grenzen normalisieren (Caller darf Date, ISO-String,
    //    YYYY-MM-DD oder sogar volle ISO mit Zeit übergeben).
    const startYmd = parseYMD(rangeStart);
    const endYmd   = parseYMD(rangeEnd);
    if (!startYmd || !endYmd) {
      console.warn('[expandRecurringTemplate] ungültige Range:', { rangeStart, rangeEnd });
      return [];
    }
    const startStr = formatYMD(startYmd.y, startYmd.m, startYmd.d);
    const endStr   = formatYMD(endYmd.y, endYmd.m, endYmd.d);

    const templateYmd = parseYMD(template.date);
    if (!templateYmd) {
      console.warn(`[expandRecurringTemplate] template ${template.id}: ungültiges date`, template.date);
      return [];
    }
    const templateDate = formatYMD(templateYmd.y, templateYmd.m, templateYmd.d);

    // recurrence_end normalisieren (pg liefert DATE als JS-Date → string-Compare wuerde schiefgehen).
    const recurrenceEndYmd = template.recurrence_end ? parseYMD(template.recurrence_end) : null;
    const recurrenceEndStr = recurrenceEndYmd
      ? formatYMD(recurrenceEndYmd.y, recurrenceEndYmd.m, recurrenceEndYmd.d)
      : null;

    const effectiveEnd = recurrenceEndStr && recurrenceEndStr < endStr
      ? recurrenceEndStr
      : endStr;

    if (templateDate > endStr || effectiveEnd < startStr) return [];

    const interval = Math.max(1, Number(template.recurrence_interval) || 1);

    // Start from the first virtual occurrence (one step after template date).
    let cursor = calcNextDate(templateDate, template.recurrence_rule, interval, templateDate);
    if (!cursor) {
      console.warn(`[expandRecurringTemplate] template ${template.id}: calcNextDate liefert null`,
        { rule: template.recurrence_rule, interval, templateDate });
      return [];
    }

    // Fast-forward bis erstmals >= startStr.
    let guard = 0;
    while (cursor < startStr && guard < 10000) {
      const next = calcNextDate(cursor, template.recurrence_rule, interval, templateDate);
      if (!next || next <= cursor) break;
      cursor = next;
      guard++;
    }

    // Multi-day span offset (tz-sicher über UTC-Diff).
    const dateEndYmd = template.date_end ? parseYMD(template.date_end) : null;
    let spanDays = 0;
    if (dateEndYmd) {
      const a = Date.UTC(templateYmd.y, templateYmd.m - 1, templateYmd.d);
      const b = Date.UTC(dateEndYmd.y,  dateEndYmd.m - 1,  dateEndYmd.d);
      spanDays = Math.max(0, Math.round((b - a) / 86400000));
    }

    // Collect occurrences within [startStr, effectiveEnd].
    const result = [];
    guard = 0;
    while (cursor && cursor <= effectiveEnd && guard < 1000) {
      if (cursor >= startStr) {
        result.push({
          ...template,
          id: `v_${template.id}_${cursor}`,
          date: cursor,
          date_end: spanDays > 0 ? shiftDate(cursor, spanDays) : null,
          completed: false,
          is_virtual: true,
          recurrence_parent_id: template.id,
        });
      }
      const next = calcNextDate(cursor, template.recurrence_rule, interval, templateDate);
      if (!next || next <= cursor) break;
      cursor = next;
      guard++;
    }

    return result;
  } catch (err) {
    console.error(`Error in expandRecurringTemplate for template ${template?.id}:`, err.message);
    return [];
  }
}

// Parse virtual ID → { parentId, date } or null
function parseVirtualId(id) {
  if (typeof id !== 'string' || !id.startsWith('v_')) return null;
  const parts = id.split('_');
  if (parts.length < 3) return null;
  const date = parts[parts.length - 1];
  const parentId = parts.slice(1, -1).join('_');
  if (!parentId || !date.match(/^\d{4}-\d{2}-\d{2}$/)) return null;
  return { parentId, date };
}

async function inheritTaskRelations(pool, parentId, concreteTaskId) {
  await pool.query(
    `INSERT INTO task_permissions (task_id, user_id, can_view, can_edit)
     SELECT $2, tp.user_id, tp.can_view, tp.can_edit
       FROM task_permissions tp
      WHERE tp.task_id = $1
     ON CONFLICT (task_id, user_id)
     DO UPDATE SET can_view = EXCLUDED.can_view, can_edit = EXCLUDED.can_edit`,
    [parentId, concreteTaskId]
  );

  await pool.query(
    `INSERT INTO group_tasks (group_id, task_id, created_by)
     SELECT gt.group_id, $2, gt.created_by
       FROM group_tasks gt
      WHERE gt.task_id = $1
     ON CONFLICT DO NOTHING`,
    [parentId, concreteTaskId]
  );
}

// Materialize a virtual occurrence into a concrete DB row.
// Returns the concrete task row.
async function materializeOccurrence(pool, parentId, date, userId) {
  // Return existing concrete row if already materialized
  const existing = await pool.query(
    `SELECT * FROM tasks WHERE recurrence_parent_id = $1 AND date::text LIKE $2 AND user_id = $3 LIMIT 1`,
    [parentId, date + '%', userId]
  );
  if (existing.rows.length > 0) return existing.rows[0];

  // Fetch parent template
  const parent = await pool.query(
    `SELECT * FROM tasks WHERE id = $1 AND user_id = $2 LIMIT 1`,
    [parentId, userId]
  );
  if (parent.rows.length === 0) throw new Error('Vorlage nicht gefunden');
  const t = parent.rows[0];

  const templateDate = t.date instanceof Date
    ? t.date.toISOString().split('T')[0]
    : String(t.date).substring(0, 10);

  const spanDays = t.date_end
    ? Math.max(0, Math.round(
        (new Date(toIsoDateStr(t.date_end) + 'T00:00:00') -
         new Date(templateDate + 'T00:00:00')) / 86400000
      ))
    : 0;
  const dateEnd = spanDays > 0 ? shiftDate(date, spanDays) : null;

  const maxOrder = await pool.query(
    'SELECT COALESCE(MAX(sort_order), 0) + 1 as next_order FROM tasks WHERE user_id = $1',
    [userId]
  );

  const ins = await pool.query(
    `INSERT INTO tasks
       (user_id, title, description, date, date_end, time, time_end, priority,
        category_id, reminder_at, sort_order, visibility, type,
        recurrence_rule, recurrence_interval, recurrence_end, recurrence_parent_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [t.user_id, t.title, t.description, date, dateEnd, t.time, t.time_end,
     t.priority, t.category_id, null,
     maxOrder.rows[0].next_order, t.visibility || 'private', t.type || 'task',
     t.recurrence_rule, t.recurrence_interval || 1, t.recurrence_end, parentId]
  );

  // If ON CONFLICT hit, fetch the row
  if (ins.rows.length === 0) {
    const retry = await pool.query(
      `SELECT * FROM tasks WHERE recurrence_parent_id = $1 AND date::text LIKE $2 AND user_id = $3 LIMIT 1`,
      [parentId, date + '%', userId]
    );
    if (retry.rows[0]?.id) {
      await inheritTaskRelations(pool, parentId, retry.rows[0].id);
    }
    return retry.rows[0];
  }
  await inheritTaskRelations(pool, parentId, ins.rows[0].id);
  return ins.rows[0];
}

// Merge concrete tasks + virtual expansions, deduplicating by parent+date
function toIsoDateStr(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().substring(0, 10);
  return String(value).substring(0, 10);
}

function mergeWithVirtual(concreteTasks, templates, rangeStart, rangeEnd, dismissedKeys = null) {
  if (!Array.isArray(concreteTasks)) concreteTasks = [];
  if (!Array.isArray(templates)) templates = [];

  // Set of (parentId:date) already covered by concrete rows OR durch
  // Dismissal vom Nutzer ausgeblendet (sonst würde Virtual Expansion die
  // ausgeblendete Instanz wieder rein-rendern, weil die konkrete Reihe
  // vom dismissalFilter aus concreteTasks gefiltert wurde).
  const concreteKeys = new Set();
  const seenConcreteKeys = new Set();
  const uniqueConcreteTasks = [];
  const excludedKeys = dismissedKeys instanceof Set ? dismissedKeys : new Set();

  for (const t of concreteTasks) {
    if (!t) continue;
    const dateStr = toIsoDateStr(t.date) || 'null';
    const seriesDateKey = t.recurrence_parent_id
      ? `${t.recurrence_parent_id}:${dateStr}`
      : null;
    if (seriesDateKey && excludedKeys.has(seriesDateKey)) continue;
    const occurrenceKey = t.recurrence_parent_id
      ? `series:${t.recurrence_parent_id}:${dateStr}`
      : `task:${t.id}`;
    if (seenConcreteKeys.has(occurrenceKey)) continue;
    seenConcreteKeys.add(occurrenceKey);
    uniqueConcreteTasks.push(t);

    if (t && t.recurrence_parent_id) {
      concreteKeys.add(`${t.recurrence_parent_id}:${dateStr}`);
    }
  }

  if (dismissedKeys instanceof Set) {
    for (const key of dismissedKeys) concreteKeys.add(key);
  }

  // Also exclude the template's own date (it's a concrete row)
  for (const tpl of templates) {
    if (tpl && tpl.id && tpl.date) {
      const dateStr = toIsoDateStr(tpl.date);
      concreteKeys.add(`${tpl.id}:${dateStr}`);
    }
  }

  const virtual = [];
  for (const tpl of templates) {
    if (!tpl || !tpl.recurrence_rule) continue;
    try {
      const occurrences = expandRecurringTemplate(tpl, rangeStart, rangeEnd);
      for (const occ of occurrences) {
        if (!occ) continue;
        const key = `${tpl.id}:${occ.date}`;
        if (!concreteKeys.has(key)) {
          virtual.push(occ);
          concreteKeys.add(key);
        }
      }
    } catch (err) {
      console.error(`Error expanding template ${tpl.id}:`, err.message);
    }
  }

  // Tage, die der Server je Serie auslaesst (geloescht/ausgeblendet), an jede
  // Zeile der Serie haengen. Der Kalender rechnet Vorkommen fuer noch nicht
  // geladene Zeitraeume lokal voraus; ohne diese Liste zeigte er dort auch
  // geloeschte Termine an, die mit der Server-Antwort wieder verschwanden.
  const skipDatesBySeries = new Map();
  for (const key of excludedKeys) {
    const sep = String(key).lastIndexOf(':');
    if (sep <= 0) continue;
    const seriesId = String(key).slice(0, sep);
    const day = String(key).slice(sep + 1);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    if (!skipDatesBySeries.has(seriesId)) skipDatesBySeries.set(seriesId, []);
    skipDatesBySeries.get(seriesId).push(day);
  }
  const withSkipDates = (row) => {
    if (!row || !skipDatesBySeries.size) return row;
    const seriesId = row.recurrence_parent_id || (row.recurrence_rule ? row.id : null);
    const days = seriesId != null ? skipDatesBySeries.get(String(seriesId)) : null;
    return days ? { ...row, recurrence_skip_dates: days } : row;
  };

  return [...uniqueConcreteTasks, ...virtual].map(withSkipDates).sort((a, b) => {
    const da = toIsoDateStr(a && a.date ? a.date : '') || '';
    const db = toIsoDateStr(b && b.date ? b.date : '') || '';
    return da < db ? -1 : da > db ? 1 : 0;
  });
}

function hidePersonalCategoryFromNonOwner(row, isExplicitNonOwner) {
  // Friend-share must not leak the owner's private category or color.
  // Group categories stay on group_category_* and are unchanged here.
  if (!row || !isExplicitNonOwner || !['shared', 'selected_users'].includes(row.visibility)) return row;
  return {
    ...row,
    category_id: null,
    category_name: null,
    category_color: null,
    category_icon: null,
  };
}

function normalizeTaskRow(row) {
  if (!row || typeof row !== 'object') return row;

  const attachmentCount = Number(row.attachment_count);
  const canSeePrivateShareInfo = row.can_see_private_share_info === undefined || row.can_see_private_share_info === null
    ? (!(row.group_id && row.visibility === 'selected_users') || row.is_owner === true)
    : row.can_see_private_share_info === true;

  return hidePersonalCategoryFromNonOwner({
    ...row,
    teams_join_url: row.teams_join_url || null,
    teams_meeting_id: row.teams_meeting_id || null,
    shared_with_users: Array.isArray(row.shared_with_users) ? row.shared_with_users : [],
    attachment_count: Number.isFinite(attachmentCount) ? attachmentCount : 0,
    creator_name: row.creator_name || null,
    creator_color: row.creator_color || null,
    creator_avatar_url: row.creator_avatar_url || null,
    last_editor_name: row.last_editor_name || null,
    last_editor_color: row.last_editor_color || null,
    last_editor_avatar_url: row.last_editor_avatar_url || null,
    group_id: row.group_id || null,
    group_name: row.group_name || null,
    group_color: row.group_color || null,
    group_image_url: row.group_image_url || null,
    group_category_id: row.group_category_id || null,
    group_category_name: row.group_category_name || null,
    group_category_color: row.group_category_color || null,
    subgroup_id: row.subgroup_id || null,
    subgroup_name: row.subgroup_name || null,
    subgroup_color: row.subgroup_color || null,
    subgroup_members: Array.isArray(row.subgroup_members) ? row.subgroup_members : [],
    group_task_creator_name: row.group_task_creator_name || null,
    group_task_creator_color: row.group_task_creator_color || null,
    group_task_creator_avatar_url: row.group_task_creator_avatar_url || null,
    can_see_private_share_info: canSeePrivateShareInfo,
    enable_group_rsvp: row.enable_group_rsvp === true,
    is_owner: row.is_owner === true,
    is_group_member: row.is_group_member === true,
    can_edit: row.can_edit === undefined || row.can_edit === null
      ? (row.is_owner === true)
      : row.can_edit === true,
  }, row.is_owner === false);
}

function normalizeTaskRows(rows) {
  return Array.isArray(rows) ? rows.map(normalizeTaskRow) : [];
}

function buildDashboardCacheKey(userId, completedFilter, limit, horizonDays, completedLookbackDays) {
  const completedScope = completedFilter === null ? 'all' : String(completedFilter);
  // v5: offene Einträge ohne Zeit-Obergrenze (horizon gilt nur noch für
  // virtuelle Serien-Termine) -> alte Cache-Einträge nicht mehr ausliefern.
  return `dashboard:v5:user:${userId}:${completedScope}:${limit}:h${horizonDays}:c${completedLookbackDays}`;
}

function buildDashboardOrderByClause() {
  return `ORDER BY
             CASE WHEN t.date IS NULL THEN 1 ELSE 0 END ASC,
             t.date ASC NULLS LAST,
             t.time ASC NULLS LAST,
             t.sort_order ASC,
             t.created_at DESC`;
}

function parseVirtualTaskId(rawId) {
  if (typeof rawId !== 'string' || !rawId.startsWith('v_')) return null;
  const parts = rawId.split('_');
  if (parts.length < 3) return null;
  const date = parts[parts.length - 1];
  const parentId = parts.slice(1, -1).join('_');
  if (!parentId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return { parentId: Number(parentId), date };
}

function getVoteKey(taskId, occurrenceDate) {
  return `${taskId}|${occurrenceDate || ''}`;
}

function getTaskVoteContext(task) {
  const virtual = parseVirtualTaskId(task?.id);
  if (virtual) {
    return {
      baseTaskId: virtual.parentId,
      occurrenceDate: virtual.date,
    };
  }

  if (task?.recurrence_parent_id) {
    return {
      baseTaskId: Number(task.recurrence_parent_id),
      occurrenceDate: toIsoDateStr(task.date),
    };
  }

  if (task?.recurrence_rule) {
    return {
      baseTaskId: Number(task.id),
      occurrenceDate: toIsoDateStr(task.date),
    };
  }

  return {
    baseTaskId: Number(task?.id),
    occurrenceDate: null,
  };
}

async function enrichTaskVoteStats(pool, tasks, userId = null) {
  if (!Array.isArray(tasks) || tasks.length === 0) return tasks;

  const eligible = tasks.filter((t) => t && t.enable_group_rsvp === true);
  if (eligible.length === 0) {
    return tasks.map((t) => ({
      ...t,
      vote_yes_count: Number(t?.vote_yes_count || 0),
      vote_no_count: Number(t?.vote_no_count || 0),
      vote_unanswered_count: Number(t?.vote_unanswered_count || 0),
      vote_member_count: Number(t?.vote_member_count || 0),
    }));
  }

  const contextByTaskId = new Map();
  const baseTaskIdsSet = new Set();
  for (const task of eligible) {
    const ctx = getTaskVoteContext(task);
    if (!ctx.baseTaskId || Number.isNaN(ctx.baseTaskId)) continue;
    contextByTaskId.set(String(task.id), ctx);
    baseTaskIdsSet.add(ctx.baseTaskId);
  }

  const baseTaskIds = Array.from(baseTaskIdsSet);
  if (baseTaskIds.length === 0) return tasks;

  // Bei Untergruppen-Tasks zaehlen nur Mitglieder der Untergruppe als
  // stimmberechtigt - sonst wuerden alle Gruppen-Member als "unbeantwortet"
  // angezeigt, obwohl der Task nur fuer die Untergruppe ist.
  // Ohne Gruppe stimmen Ersteller und per Freigabe eingeladene Nutzer ab.
  const memberCountsRes = await pool.query(
    `SELECT DISTINCT task_id, user_id FROM (
       SELECT gt.task_id, gm.user_id
         FROM group_tasks gt
         JOIN group_members gm ON gm.group_id = gt.group_id
         LEFT JOIN group_subgroup_members gsm
           ON gsm.subgroup_id = gt.subgroup_id
          AND gsm.user_id = gm.user_id
        WHERE gt.task_id = ANY($1::int[])
          AND (gt.subgroup_id IS NULL OR gsm.user_id IS NOT NULL)
       UNION ALL
       SELECT t.id AS task_id, t.user_id
         FROM tasks t
        WHERE t.id = ANY($1::int[])
          AND NOT EXISTS (SELECT 1 FROM group_tasks gx WHERE gx.task_id = t.id)
       UNION ALL
       SELECT tp.task_id, tp.user_id
         FROM task_permissions tp
        WHERE tp.task_id = ANY($1::int[]) AND tp.can_view = true
          AND NOT EXISTS (SELECT 1 FROM group_tasks gx WHERE gx.task_id = tp.task_id)
     ) voters`,
    [baseTaskIds]
  );

  // Stimmberechtigte je Basis-Task (wie in der Detailansicht, api/task-votes.js).
  const votersByTaskId = new Map();
  for (const row of memberCountsRes.rows || []) {
    const tid = Number(row.task_id);
    if (!votersByTaskId.has(tid)) votersByTaskId.set(tid, new Set());
    votersByTaskId.get(tid).add(String(row.user_id));
  }

  // Per Link beigetretene Gaeste stimmen mit ab: sie zaehlen wie Mitglieder
  // (offen, bis sie zu- oder absagen). Abgelaufene Gaeste zaehlen nicht.
  const ACTIVE_GUESTS_SQL = `SELECT g.id, g.task_id, i.occurrence_date
       FROM task_guests g JOIN task_guest_invites i ON i.id = g.invite_id
      WHERE g.expires_at > NOW() AND i.expires_at > NOW()`;
  let guestsReady = false;
  try {
    guestsReady = (await hasTable(pool, 'task_guests')) && (await hasColumn(pool, 'task_votes', 'guest_id'));
  } catch { guestsReady = false; }
  const guestCountByKey = new Map();
  if (guestsReady) {
    try {
      const guestCountRes = await pool.query(
        `SELECT task_id, occurrence_date, COUNT(*)::int AS n
           FROM (${ACTIVE_GUESTS_SQL}) ag
          WHERE task_id = ANY($1::int[])
          GROUP BY task_id, occurrence_date`,
        [baseTaskIds]
      );
      for (const row of guestCountRes.rows || []) {
        const gKey = getVoteKey(Number(row.task_id), row.occurrence_date ? toIsoDateStr(row.occurrence_date) : null);
        guestCountByKey.set(gKey, Number(row.n || 0));
      }
    } catch (guestErr) {
      console.warn('[tasks] guest vote count failed:', guestErr.message);
      guestsReady = false;
    }
  }

  // Einzelne Stimmen statt fertiger Summen: so laesst sich "Offen" exakt wie
  // in der Detailansicht berechnen (Stimmberechtigte OHNE Stimme), statt
  // "Mitglieder minus Stimmen" – das wich ab, sobald z. B. jemand abgestimmt
  // hatte, der nicht (mehr) stimmberechtigt ist.
  const voteStatsRes = await pool.query(
    `SELECT v.task_id, v.occurrence_date, v.status, v.user_id,
            ${guestsReady ? 'v.guest_id' : 'NULL::int AS guest_id'}
     FROM task_votes v
     WHERE v.task_id = ANY($1::int[])
       AND v.status IN ('yes', 'no')
       ${guestsReady
    ? `AND ((v.user_id IS NOT NULL AND EXISTS (SELECT 1 FROM users u WHERE u.id = v.user_id))
            OR v.guest_id IN (SELECT id FROM (${ACTIVE_GUESTS_SQL}) ag))`
    : 'AND v.user_id IS NOT NULL AND EXISTS (SELECT 1 FROM users u WHERE u.id = v.user_id)'}`,
    [baseTaskIds]
  );

  // Eigene Stimme gleich mitliefern, damit die Abstimmung im Detail sofort
  // (ohne Nachladen) den richtigen Zustand zeigt.
  const myVoteByKey = new Map();
  if (userId != null) {
    try {
      const myVotesRes = await pool.query(
        `SELECT task_id, occurrence_date, status FROM task_votes
          WHERE task_id = ANY($1::int[]) AND user_id = $2`,
        [baseTaskIds, userId]
      );
      for (const row of myVotesRes.rows || []) {
        const myKey = getVoteKey(Number(row.task_id), row.occurrence_date ? toIsoDateStr(row.occurrence_date) : null);
        myVoteByKey.set(myKey, row.status === 'yes' || row.status === 'no' ? row.status : null);
      }
    } catch (myVoteErr) {
      console.warn('[tasks] my vote lookup failed:', myVoteErr.message);
    }
  }

  const voteByKey = new Map();
  for (const row of voteStatsRes.rows || []) {
    const key = getVoteKey(Number(row.task_id), row.occurrence_date ? toIsoDateStr(row.occurrence_date) : null);
    if (!voteByKey.has(key)) voteByKey.set(key, { yes: 0, no: 0, guestVotes: 0, users: new Set() });
    const stat = voteByKey.get(key);
    if (row.status === 'yes') stat.yes += 1;
    else stat.no += 1;
    if (row.user_id != null) stat.users.add(String(row.user_id));
    else stat.guestVotes += 1;
  }

  return tasks.map((task) => {
    if (!task || task.enable_group_rsvp !== true) {
      return {
        ...task,
        vote_yes_count: Number(task?.vote_yes_count || 0),
        vote_no_count: Number(task?.vote_no_count || 0),
        vote_unanswered_count: Number(task?.vote_unanswered_count || 0),
        vote_member_count: Number(task?.vote_member_count || 0),
      };
    }

    const ctx = contextByTaskId.get(String(task.id)) || getTaskVoteContext(task);
    const key = getVoteKey(ctx.baseTaskId, ctx.occurrenceDate);
    const stat = voteByKey.get(key) || { yes: 0, no: 0, guestVotes: 0, users: new Set() };
    const voters = votersByTaskId.get(ctx.baseTaskId) || new Set();
    const guestCount = Number(guestCountByKey.get(key) || 0);
    let unansweredMembers = 0;
    voters.forEach((uid) => { if (!stat.users.has(uid)) unansweredMembers += 1; });
    const unanswered = unansweredMembers + Math.max(0, guestCount - stat.guestVotes);
    const memberCount = voters.size + guestCount;

    return {
      ...task,
      vote_yes_count: stat.yes,
      vote_no_count: stat.no,
      vote_unanswered_count: unanswered,
      vote_member_count: memberCount,
      vote_my_status: userId != null ? (myVoteByKey.get(key) || null) : undefined,
    };
  });
}

let recurrenceExceptionsSchemaReady = false;

async function ensureRecurrenceExceptionsSchema(pool) {
  if (recurrenceExceptionsSchemaReady) return;
  await ensureSchemaOnce(pool, 'tasks.recurrence_exceptions.v1', () =>
    pool.query(`CREATE TABLE IF NOT EXISTS task_recurrence_exceptions (
      recurrence_parent_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      occurrence_date DATE NOT NULL,
      deleted_by INTEGER NOT NULL REFERENCES users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (recurrence_parent_id, occurrence_date)
    )`)
  );
  recurrenceExceptionsSchemaReady = true;
}

async function getRecurrenceExceptionKeys(pool, parentIds) {
  const ids = [...new Set((parentIds || []).map(Number).filter(Number.isSafeInteger))];
  if (!ids.length) return new Set();
  await ensureRecurrenceExceptionsSchema(pool);
  const result = await pool.query(
    `SELECT recurrence_parent_id, occurrence_date
       FROM task_recurrence_exceptions
      WHERE recurrence_parent_id = ANY($1::int[])`,
    [ids]
  );
  return new Set(result.rows.map((row) => `${row.recurrence_parent_id}:${toIsoDateStr(row.occurrence_date)}`));
}

async function collectTaskAudience(pool, taskId, ownerId) {
  const recipients = await pool.query(
    `SELECT DISTINCT user_id FROM (
       SELECT $2::int AS user_id
       UNION ALL
       SELECT tp.user_id FROM task_permissions tp
        WHERE tp.task_id = $1 AND tp.can_view = true
       UNION ALL
       SELECT CASE WHEN f.user_id = $2 THEN f.friend_id ELSE f.user_id END AS user_id
         FROM friends f
        WHERE f.status = 'accepted'
          AND ($2 = f.user_id OR $2 = f.friend_id)
          AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = $1 AND t.visibility = 'shared')
       UNION ALL
       SELECT gm.user_id
         FROM group_tasks gt
         JOIN group_members gm ON gm.group_id = gt.group_id
        WHERE gt.task_id = $1
     ) visible_users
     WHERE user_id IS NOT NULL`,
    [taskId, ownerId]
  );
  return (recipients.rows || []).map((row) => row.user_id);
}

async function broadcastTaskAudience(recipientIds, change) {
  await Promise.all((recipientIds || []).map(async (recipientId) => {
    await cacheManager.invalidateByEvent(String(recipientId), 'task_deleted').catch(() => {});
    await realtimeBroadcast(`rt-tasks-${recipientId}`, 'task_changed', { change }).catch((err) => {
      console.error('[tasks] delete broadcast failed:', err.message);
    });
  }));
}

// Dashboard-Caches ALLER Nutzer leeren, die die Aufgabe sehen (Besitzer,
// Gruppenmitglieder, Freigaben) – nicht nur den des Handelnden. Sonst sieht
// z. B. der Ersteller eine von einem Mitglied geloeschte Aufgabe noch bis zu
// 2 Minuten (Cache-TTL), auch nach F5.
async function invalidateTaskAudienceCache(audienceIds, actorId, event) {
  const ids = new Set([String(actorId), ...(audienceIds || []).map(String)]);
  await Promise.all(
    Array.from(ids).map((id) => cacheManager.invalidateByEvent(id, event).catch(() => {}))
  );
}

async function invalidateCacheForTask(pool, taskId, ownerId, actorId, event) {
  const audience = await collectTaskAudience(pool, taskId, ownerId).catch(() => []);
  await invalidateTaskAudienceCache(audience, actorId, event);
}

async function notifyRecurringOccurrenceDeleted(pool, parentId, ownerId) {
  const recipientIds = await collectTaskAudience(pool, parentId, ownerId);
  await broadcastTaskAudience(recipientIds, 'recurrence_occurrence_deleted');
}

// Existenz-Pruefungen ueber pg_catalog statt information_schema; ein "ja"
// bleibt fuer die Lebensdauer der Instanz gecacht (siehe _lib/schemaOnce).
function getDismissalsEnabled(pool) {
  return hasTable(pool, 'task_dismissals');
}

function getCollabEnabled(pool) {
  return hasColumn(pool, 'tasks', 'visibility');
}

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();

  const user = verifyToken(req);
  if (!user) return res.status(401).json({ error: 'Nicht autorisiert' });

  const subPath = req.query.__path || '';
  const segments = subPath.split('/').filter(Boolean);
  const pool = getPool();

  // Einmalig Base64-Avatare in den Storage verschieben (spart massiv Egress).
  if (req.method === 'GET') await ensureAvatarsInStorage(pool);
  const cbOn = req.method === 'GET' ? await ensureCompletedByColumns(pool) : false;

  // GET /api/tasks/range?start=...&end=...
  if (segments[0] === 'range' && req.method === 'GET') {
    try {
      const { start, end } = req.query || {};
      if (!start || !end) {
        return res.status(400).json({ error: 'Start- und Enddatum erforderlich' });
      }

      const collabEnabled = await getCollabEnabled(pool);
      const dismissalsEnabled = await getDismissalsEnabled(pool);
      const dismissalFilter = dismissalsEnabled
        ? 'AND NOT EXISTS (SELECT 1 FROM task_dismissals td WHERE td.task_id = t.id AND td.user_id = $1)'
        : '';

      // 1. Fetch all concrete rows in [start, end] (includes templates + any materialized overrides)
      let concreteResult;
      try {
        if (collabEnabled) {
          concreteResult = await pool.query(
            `SELECT t.*, c.name as category_name, c.color as category_color, c.icon as category_icon,
               u.name as creator_name, u.avatar_color as creator_color, u.avatar_url as creator_avatar_url,
               editor.name as last_editor_name, editor.avatar_color as last_editor_color, editor.avatar_url as last_editor_avatar_url,
               ${cbOn ? completedByNameSql('t') : ''}
               CASE WHEN t.user_id = $1 THEN true ELSE false END as is_owner,
               CASE
                 WHEN t.user_id = $1 THEN true
                 ELSE EXISTS (
                   SELECT 1 FROM task_permissions tp_edit
                   WHERE tp_edit.task_id = t.id AND tp_edit.user_id = $1 AND tp_edit.can_edit = true
                 )
               END as can_edit,
               EXISTS (
                 SELECT 1 FROM group_tasks gt2
                 JOIN group_members gm ON gm.group_id = gt2.group_id AND gm.user_id = $1
                 LEFT JOIN group_subgroup_members gsm ON gsm.subgroup_id = gt2.subgroup_id AND gsm.user_id = $1
                 WHERE gt2.task_id = t.id
                   AND (gt2.subgroup_id IS NULL OR gm.role IN ('owner','admin') OR gsm.user_id IS NOT NULL)
               ) as is_group_member,
               gt.group_id, grp.name as group_name, grp.color as group_color, grp.image_url as group_image_url,
               gc.id as group_category_id, gc.name as group_category_name, gc.color as group_category_color,
               gtc.name as group_task_creator_name, gtc.avatar_color as group_task_creator_color,
               gtc.avatar_url as group_task_creator_avatar_url,
               COALESCE((
                 SELECT json_agg(
                   json_build_object('name', su.name, 'color', su.avatar_color, 'avatar_url', su.avatar_url)
                   ORDER BY su.name
                 )
                 FROM task_permissions tp2
                 JOIN users su ON su.id = tp2.user_id
                 WHERE tp2.task_id = t.id AND tp2.can_view = true
               ), '[]'::json) as shared_with_users
             FROM tasks t LEFT JOIN categories c ON t.category_id = c.id
             LEFT JOIN users u ON u.id = t.user_id
             LEFT JOIN users editor ON editor.id = t.last_edited_by
             LEFT JOIN task_permissions tp ON tp.task_id = t.id AND tp.user_id = $1
             LEFT JOIN group_tasks gt ON gt.task_id = t.id
             LEFT JOIN groups grp ON grp.id = gt.group_id
             LEFT JOIN group_categories gc ON gc.id = gt.group_category_id
             LEFT JOIN users gtc ON gtc.id = gt.created_by
             WHERE (
               t.user_id = $1
               OR (t.visibility = 'shared' AND EXISTS (
                 SELECT 1 FROM friends f WHERE f.status = 'accepted'
                 AND ((f.user_id = t.user_id AND f.friend_id = $1) OR (f.user_id = $1 AND f.friend_id = t.user_id))
               ))
               OR (t.visibility = 'selected_users' AND tp.can_view = true)
               OR EXISTS (
                 SELECT 1
                 FROM group_tasks gt2
                 JOIN group_members gm ON gm.group_id = gt2.group_id AND gm.user_id = $1
                 LEFT JOIN group_subgroup_members gsm ON gsm.subgroup_id = gt2.subgroup_id AND gsm.user_id = $1
                 WHERE gt2.task_id = t.id
                   AND (gt2.subgroup_id IS NULL OR gm.role IN ('owner','admin') OR gsm.user_id IS NOT NULL)
               )
             ) ${dismissalFilter} AND (
               (t.date >= $2 AND t.date <= $3)
               OR (t.date_end IS NOT NULL AND t.date <= $3 AND t.date_end >= $2)
             )
             ORDER BY t.date ASC, t.sort_order ASC`,
            [user.id, start, end]
          );
        } else {
          concreteResult = await pool.query(
            `SELECT t.*, c.name as category_name, c.color as category_color, c.icon as category_icon,
               gt.group_id, grp.name as group_name, grp.color as group_color, grp.image_url as group_image_url,
               gc.id as group_category_id, gc.name as group_category_name, gc.color as group_category_color,
               gtc.name as group_task_creator_name, gtc.avatar_color as group_task_creator_color
             FROM tasks t LEFT JOIN categories c ON t.category_id = c.id
             LEFT JOIN group_tasks gt ON gt.task_id = t.id
           LEFT JOIN groups grp ON grp.id = gt.group_id
           LEFT JOIN group_categories gc ON gc.id = gt.group_category_id
           LEFT JOIN users gtc ON gtc.id = gt.created_by
           WHERE (t.user_id = $1
             OR EXISTS (
               SELECT 1
               FROM group_tasks gt2
               JOIN group_members gm ON gm.group_id = gt2.group_id AND gm.user_id = $1
               LEFT JOIN group_subgroup_members gsm ON gsm.subgroup_id = gt2.subgroup_id AND gsm.user_id = $1
               WHERE gt2.task_id = t.id
                 AND (gt2.subgroup_id IS NULL OR gm.role IN ('owner','admin') OR gsm.user_id IS NOT NULL)
             )) ${dismissalFilter}
             AND (
               (t.date >= $2 AND t.date <= $3)
               OR (t.date_end IS NOT NULL AND t.date <= $3 AND t.date_end >= $2)
             )
           ORDER BY t.date ASC, t.sort_order ASC`,
            [user.id, start, end]
          );
        }
      } catch (schemaError) {
        console.warn('[TASKS-RANGE] Schema error, falling back to basic query:', schemaError.message);
        // SAFE FALLBACK: Basic query only using core tables
        concreteResult = await pool.query(
          `SELECT t.*, c.name as category_name, c.color as category_color, c.icon as category_icon
           FROM tasks t LEFT JOIN categories c ON t.category_id = c.id
           WHERE t.user_id = $1 AND (
             (t.date >= $2 AND t.date <= $3)
             OR (t.date_end IS NOT NULL AND t.date <= $3 AND t.date_end >= $2)
           )
           ORDER BY t.date ASC, COALESCE(t.sort_order, 0) ASC`,
          [user.id, start, end]
        );
      }

      // 2. Fetch all recurring templates (recurrence_rule set, no parent = they ARE the template)
      //    that are active during the range window
      let templateResult;
      try {
        if (collabEnabled) {
          templateResult = await pool.query(
            `SELECT t.*, c.name as category_name, c.color as category_color, c.icon as category_icon,
               u.name as creator_name, u.avatar_color as creator_color, u.avatar_url as creator_avatar_url,
               editor.name as last_editor_name, editor.avatar_color as last_editor_color, editor.avatar_url as last_editor_avatar_url,
               ${cbOn ? completedByNameSql('t') : ''}
               CASE WHEN t.user_id = $1 THEN true ELSE false END as is_owner,
               CASE
                 WHEN t.user_id = $1 THEN true
                 ELSE EXISTS (
                   SELECT 1 FROM task_permissions tp_edit
                   WHERE tp_edit.task_id = t.id AND tp_edit.user_id = $1 AND tp_edit.can_edit = true
                 )
               END as can_edit,
               EXISTS (
                 SELECT 1 FROM group_tasks gt2
                 JOIN group_members gm ON gm.group_id = gt2.group_id AND gm.user_id = $1
                 LEFT JOIN group_subgroup_members gsm ON gsm.subgroup_id = gt2.subgroup_id AND gsm.user_id = $1
                 WHERE gt2.task_id = t.id
                   AND (gt2.subgroup_id IS NULL OR gm.role IN ('owner','admin') OR gsm.user_id IS NOT NULL)
               ) as is_group_member,
               gt.group_id, grp.name as group_name, grp.color as group_color, grp.image_url as group_image_url,
               gc.id as group_category_id, gc.name as group_category_name, gc.color as group_category_color,
               gtc.name as group_task_creator_name, gtc.avatar_color as group_task_creator_color,
               gtc.avatar_url as group_task_creator_avatar_url,
               COALESCE((
                 SELECT json_agg(
                   json_build_object('name', su.name, 'color', su.avatar_color, 'avatar_url', su.avatar_url)
                   ORDER BY su.name
                 )
                 FROM task_permissions tp2
                 JOIN users su ON su.id = tp2.user_id
                 WHERE tp2.task_id = t.id AND tp2.can_view = true
               ), '[]'::json) as shared_with_users
             FROM tasks t LEFT JOIN categories c ON t.category_id = c.id
             LEFT JOIN users u ON u.id = t.user_id
             LEFT JOIN users editor ON editor.id = t.last_edited_by
             LEFT JOIN task_permissions tp ON tp.task_id = t.id AND tp.user_id = $1
             LEFT JOIN group_tasks gt ON gt.task_id = t.id
             LEFT JOIN groups grp ON grp.id = gt.group_id
             LEFT JOIN group_categories gc ON gc.id = gt.group_category_id
             LEFT JOIN users gtc ON gtc.id = gt.created_by
             WHERE (
               t.user_id = $1
               OR (t.visibility = 'shared' AND EXISTS (
                 SELECT 1 FROM friends f WHERE f.status = 'accepted'
                 AND ((f.user_id = t.user_id AND f.friend_id = $1) OR (f.user_id = $1 AND f.friend_id = t.user_id))
               ))
               OR (t.visibility = 'selected_users' AND tp.can_view = true)
               OR EXISTS (
                 SELECT 1
                 FROM group_tasks gt2
                 JOIN group_members gm ON gm.group_id = gt2.group_id AND gm.user_id = $1
                 LEFT JOIN group_subgroup_members gsm ON gsm.subgroup_id = gt2.subgroup_id AND gsm.user_id = $1
                 WHERE gt2.task_id = t.id
                   AND (gt2.subgroup_id IS NULL OR gm.role IN ('owner','admin') OR gsm.user_id IS NOT NULL)
               )
             )
             ${dismissalFilter}
             AND t.recurrence_rule IS NOT NULL
             AND t.recurrence_parent_id IS NULL
             AND t.date <= $3
             AND (t.recurrence_end IS NULL OR t.recurrence_end >= $2)`,
            [user.id, start, end]
          );
        } else {
          templateResult = await pool.query(
            `SELECT t.*, c.name as category_name, c.color as category_color, c.icon as category_icon,
               gt.group_id, grp.name as group_name, grp.color as group_color, grp.image_url as group_image_url,
               gc.id as group_category_id, gc.name as group_category_name, gc.color as group_category_color
             FROM tasks t LEFT JOIN categories c ON t.category_id = c.id
             LEFT JOIN group_tasks gt ON gt.task_id = t.id
             LEFT JOIN groups grp ON grp.id = gt.group_id
             LEFT JOIN group_categories gc ON gc.id = gt.group_category_id
             WHERE (t.user_id = $1
               OR EXISTS (
                 SELECT 1
                 FROM group_tasks gt2
                 JOIN group_members gm ON gm.group_id = gt2.group_id AND gm.user_id = $1
                 LEFT JOIN group_subgroup_members gsm ON gsm.subgroup_id = gt2.subgroup_id AND gsm.user_id = $1
                 WHERE gt2.task_id = t.id
                   AND (gt2.subgroup_id IS NULL OR gm.role IN ('owner','admin') OR gsm.user_id IS NOT NULL)
               )) ${dismissalFilter}
             AND t.recurrence_rule IS NOT NULL
             AND t.recurrence_parent_id IS NULL
             AND t.date <= $3
             AND (t.recurrence_end IS NULL OR t.recurrence_end >= $2)`,
            [user.id, start, end]
          );
        }
      } catch (templateError) {
        console.warn('[TASKS-RANGE] Template query failed, using basic fallback:', templateError.message);
        // SAFE FALLBACK: Basic recurring templates query
        templateResult = await pool.query(
          `SELECT t.*, c.name as category_name, c.color as category_color, c.icon as category_icon
           FROM tasks t LEFT JOIN categories c ON t.category_id = c.id
           WHERE t.user_id = $1
           AND t.recurrence_rule IS NOT NULL
           AND (t.recurrence_parent_id IS NULL OR t.recurrence_parent_id = 0)
           AND t.date <= $3
           AND (t.recurrence_end IS NULL OR t.recurrence_end >= $2)`,
          [user.id, start, end]
        );
      }

      // 2b. Dismissed Recurring-Instanzen sammeln (parent:date) → werden in
      // mergeWithVirtual als "schon abgedeckt" markiert, damit die virtuelle
      // Expansion sie nicht wieder rein-rendert.
      const dismissedKeys = new Set();
      if (dismissalsEnabled) {
        try {
          const dRes = await pool.query(
            `SELECT t.recurrence_parent_id, t.date
               FROM tasks t
               JOIN task_dismissals td ON td.task_id = t.id AND td.user_id = $1
              WHERE t.recurrence_parent_id IS NOT NULL`,
            [user.id]
          );
          for (const row of dRes.rows) {
            const dateStr = toIsoDateStr(row.date) || 'null';
            dismissedKeys.add(`${row.recurrence_parent_id}:${dateStr}`);
          }
        } catch { /* ignore */ }
      }

      const recurrenceParentIds = [
        ...(concreteResult.rows || []).map((row) => row.recurrence_parent_id),
        ...(templateResult.rows || []).map((row) => row.id),
      ].filter(Boolean);
      try {
        const exceptionKeys = await getRecurrenceExceptionKeys(pool, recurrenceParentIds);
        for (const key of exceptionKeys) dismissedKeys.add(key);
      } catch (exceptionError) {
        console.error('[TASKS-RANGE] Recurrence exceptions could not be loaded:', exceptionError.message);
      }

      // 3. Merge concrete + virtual, deduplicating overrides
      const merged = normalizeTaskRows(mergeWithVirtual(
        concreteResult.rows || [],
        templateResult.rows || [],
        start,
        end,
        dismissedKeys
      ));

      return res.json({ tasks: merged });
    } catch (err) {
      console.error('Tasks range error:', err);
      return res.status(500).json({ error: 'Fehler beim Laden der Aufgaben' });
    }
  }

  // PATCH /api/tasks/reorder
  if (segments[0] === 'reorder' && req.method === 'PATCH') {
    try {
      const { taskIds } = req.body;
      if (!Array.isArray(taskIds)) {
        return res.status(400).json({ error: 'taskIds Array erforderlich' });
      }
      for (let i = 0; i < taskIds.length; i++) {
        await pool.query(
          'UPDATE tasks SET sort_order = $1, updated_at = NOW() WHERE id = $2 AND user_id = $3',
          [i, taskIds[i], user.id]
        );
      }
      
      // 🚀 STUFE 3: Event-driven invalidation on task reorder
      await cacheManager.invalidateByEvent(String(user.id), 'task_updated');
      
      return res.json({ success: true });
    } catch (err) {
      console.error('Reorder error:', err);
      return res.status(500).json({ error: 'Fehler beim Sortieren' });
    }
  }

  // GET /api/tasks/reminders/due
  if (segments[0] === 'reminders' && segments[1] === 'due' && req.method === 'GET') {
    try {
      // Simplified query: Get all tasks accessible to user with due reminders
      let result;
      
      // Try with collaboration visibility first
      try {
        result = await pool.query(
            `SELECT t.id, t.user_id, t.visibility, t.title, t.time, t.reminder_at, t.completed,
              (t.user_id = $1) AS is_owner,
                  CASE
                    WHEN t.type = 'event' AND t.date IS NOT NULL
                      THEN ${EVENT_DUE_AT_SQL}
                    ELSE t.reminder_at
                  END AS due_at,
                  c.name as category_name, c.color as category_color
           FROM tasks t
           LEFT JOIN categories c ON t.category_id = c.id
           WHERE t.completed = false
             AND (
               (
                 t.type = 'event'
                 AND t.date IS NOT NULL
                 AND ${EVENT_DUE_AT_SQL} <= NOW()
                 AND ${EVENT_DUE_AT_SQL} > NOW() - INTERVAL '${REMINDER_GRACE_WINDOW}'
               )
               OR
               (
                 (t.type IS DISTINCT FROM 'event')
                 AND t.reminder_at IS NOT NULL
                 AND t.reminder_at <= NOW()
                 AND t.reminder_at > NOW() - INTERVAL '${REMINDER_GRACE_WINDOW}'
               )
             )
             AND NOT EXISTS (
               SELECT 1
               FROM notification_log nl
               WHERE nl.user_id = $1
                 AND nl.task_id = t.id
                 AND nl.type IN ('reminder', 'reminder_seen')
             )
             AND (
               t.user_id = $1
               OR (t.visibility = 'shared' AND EXISTS (
                 SELECT 1 FROM friends f WHERE f.status = 'accepted'
                 AND ((f.user_id = t.user_id AND f.friend_id = $1) OR (f.user_id = $1 AND f.friend_id = t.user_id))
               ))
               OR (t.visibility = 'selected_users' AND EXISTS (
                 SELECT 1 FROM task_permissions tp WHERE tp.task_id = t.id AND tp.user_id = $1 AND tp.can_view = true
               ))
               OR EXISTS (
                 SELECT 1
                 FROM group_tasks gt
                 JOIN group_members gm ON gm.group_id = gt.group_id AND gm.user_id = $1
                 LEFT JOIN group_subgroup_members gsm ON gsm.subgroup_id = gt.subgroup_id AND gsm.user_id = $1
                 WHERE gt.task_id = t.id
                   AND (gt.subgroup_id IS NULL OR gm.role IN ('owner','admin') OR gsm.user_id IS NOT NULL)
               )
             )
           ORDER BY due_at ASC NULLS LAST`,
          [user.id]
        );
      } catch (err) {
        console.log('Full query failed, trying fallback:', err.message);
        // Fallback: just user's own tasks
        result = await pool.query(
          `SELECT t.id, t.user_id, t.title, t.time, t.reminder_at, t.completed,
                  CASE
                    WHEN t.type = 'event' AND t.date IS NOT NULL
                      THEN ${EVENT_DUE_AT_SQL}
                    ELSE t.reminder_at
                  END AS due_at,
                  c.name as category_name, c.color as category_color
           FROM tasks t
           LEFT JOIN categories c ON t.category_id = c.id
           WHERE t.user_id = $1
             AND t.completed = false
             AND (
               (
                 t.type = 'event'
                 AND t.date IS NOT NULL
                 AND ${EVENT_DUE_AT_SQL} <= NOW()
                 AND ${EVENT_DUE_AT_SQL} > NOW() - INTERVAL '${REMINDER_GRACE_WINDOW}'
               )
               OR
               (
                 (t.type IS DISTINCT FROM 'event')
                 AND t.reminder_at IS NOT NULL
                 AND t.reminder_at <= NOW()
                 AND t.reminder_at > NOW() - INTERVAL '${REMINDER_GRACE_WINDOW}'
               )
             )
             AND NOT EXISTS (
               SELECT 1
               FROM notification_log nl
               WHERE nl.user_id = $1
                 AND nl.task_id = t.id
                 AND nl.type IN ('reminder', 'reminder_seen')
             )
           ORDER BY due_at ASC NULLS LAST`,
          [user.id]
        );
      }

      console.log(`[reminders/due] Found ${result.rows.length} due reminders for user ${user.id}`);
      return res.json({ tasks: normalizeTaskRows(result.rows) });
    } catch (err) {
      console.error('Reminders error:', err);
      return res.status(500).json({ error: 'Fehler beim Laden der Erinnerungen', details: err.message });
    }
  }

  // PATCH /api/tasks/:id/toggle
  if (segments.length === 2 && segments[1] === 'toggle' && req.method === 'PATCH') {
    try {
      let taskId = segments[0];

      // ── Virtual occurrence: materialize before toggling ──────────────────
      const virtual = parseVirtualId(taskId);
      if (virtual) {
        const concreteRow = await materializeOccurrence(pool, virtual.parentId, virtual.date, user.id);
        if (!concreteRow) {
          return res.status(404).json({ error: 'Vorlage nicht gefunden' });
        }
        taskId = String(concreteRow.id);
      }
      // ─────────────────────────────────────────────────────────────────────

      // Check if this is an event (events cannot be toggled)
      const typeCheck = await pool.query('SELECT type FROM tasks WHERE id = $1', [taskId]);
      if (typeCheck.rows.length > 0 && typeCheck.rows[0].type === 'event') {
        return res.status(400).json({ error: 'Termine können nicht als erledigt markiert werden' });
      }

      // Gruppen-Rolle/Permissions prüfen
      const toggleCheck = await canEditGroupTask(pool, taskId, user.id);
      if (!toggleCheck.allowed) {
        return res.status(403).json({ error: toggleCheck.message || 'Keine Berechtigung' });
      }

      // Owner, has edit permission, or is a member of the group this task belongs to
      const hasCompletedBy = await ensureCompletedByColumns(pool);
      const completedBySql = hasCompletedBy
        ? `, completed_by = CASE WHEN completed THEN NULL ELSE $3::int END,
           completed_at = CASE WHEN completed THEN NULL ELSE NOW() END`
        : '';
      const result = await pool.query(
        `UPDATE tasks SET completed = NOT completed, updated_at = NOW(), last_edited_by = $3${completedBySql}
         WHERE id = $1 AND (
           user_id = $2
           OR EXISTS (SELECT 1 FROM task_permissions WHERE task_id = $1 AND user_id = $2 AND can_edit = true)
           OR EXISTS (
             SELECT 1 FROM group_tasks gt
             JOIN group_members gm ON gm.group_id = gt.group_id AND gm.user_id = $2
             WHERE gt.task_id = $1
           )
         )
         RETURNING *`,
        [taskId, user.id, user.id]
      );
      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Aufgabe nicht gefunden oder keine Berechtigung' });
      }

      const toggled = result.rows[0];

      // Virtual recurrence: the next occurrence is always shown automatically
      // via virtual expansion — no chain-creation needed for recurring tasks.
      // We only cache-invalidate so the dashboard refreshes.
      await invalidateCacheForTask(pool, taskId, toggled.user_id, user.id, 'task_updated');

      // ── „Papa hat ‚Einkaufen' erledigt" ──────────────────────────────────
      // Wenn eine geteilte oder Gruppen-Aufgabe abgehakt wird, bekommen die
      // anderen Beteiligten (Owner, ausgewählte Nutzer, Gruppenmitglieder,
      // bei visibility='shared' auch Freunde) eine Benachrichtigung — außer
      // die Person, die sie selbst erledigt hat. Best-effort, blockiert die
      // Antwort nicht durch Fehler.
      if (toggled.completed === true) {
        try {
          const actorRow = await pool.query('SELECT name FROM users WHERE id = $1', [user.id]);
          const actorName = actorRow.rows[0]?.name || 'Jemand';
          const taskTitle = toggled.title || 'Aufgabe';

          const recipients = await pool.query(
            `WITH ctx AS (
               -- Gruppenmitglieder der Gruppe(n), in der die Aufgabe liegt
               SELECT gm.user_id, gt.group_id, grp.name AS group_name, true AS in_group
               FROM group_tasks gt
               JOIN group_members gm ON gm.group_id = gt.group_id
               JOIN groups grp ON grp.id = gt.group_id
               WHERE gt.task_id = $1
               UNION ALL
               -- gezielt geteilte Nutzer (visibility='selected_users')
               SELECT tp.user_id, NULL::int, NULL::text, false
               FROM task_permissions tp
               WHERE tp.task_id = $1 AND tp.can_view = true
               UNION ALL
               -- mit allen Freunden geteilt (visibility='shared')
               SELECT CASE WHEN f.user_id = t.user_id THEN f.friend_id ELSE f.user_id END,
                      NULL::int, NULL::text, false
               FROM tasks t
               JOIN friends f ON f.status = 'accepted'
                 AND (f.user_id = t.user_id OR f.friend_id = t.user_id)
               WHERE t.id = $1 AND t.visibility = 'shared'
               UNION ALL
               -- Eigentümer der Aufgabe
               SELECT t.user_id, NULL::int, NULL::text, false
               FROM tasks t WHERE t.id = $1
             )
             SELECT user_id,
                    MAX(group_id) AS group_id,
                    MAX(group_name) AS group_name,
                    bool_or(in_group) AS in_group
             FROM ctx
             WHERE user_id IS NOT NULL AND user_id <> $2
             GROUP BY user_id`,
            [taskId, user.id]
          );

          for (const r of recipients.rows) {
            const inGroup = r.in_group && r.group_name;
            await sendPushToUser(
              r.user_id,
              {
                title: `${actorName} hat „${taskTitle}" erledigt`,
                body: inGroup ? `Gruppe · ${r.group_name}` : 'Geteilte Aufgabe',
                tag: `task-done-${taskId}`,
                url: inGroup ? '/groups' : '/calendar',
              },
              'task_completed',
              taskId,
              r.group_id || null,
              // Gruppen-Erledigungen folgen dem „Gruppen-Benachrichtigungen"-Schalter.
              inGroup ? 'team_task' : null
            ).catch(() => null);
          }
        } catch (notifyErr) {
          console.error('[tasks] completion notify failed:', notifyErr.message);
        }
      }

      if (toggled.completed === true && toggled.completed_by) {
        try {
          const who = await pool.query('SELECT name, avatar_color, avatar_url FROM users WHERE id = $1', [toggled.completed_by]);
          if (who.rows[0]) {
            toggled.completed_by_name = who.rows[0].name || null;
            toggled.completed_by_color = who.rows[0].avatar_color || null;
            toggled.completed_by_avatar_url = who.rows[0].avatar_url || null;
          }
        } catch { /* optional */ }
      }
      return res.json({ task: normalizeTaskRow(toggled), nextTask: null });
    } catch (err) {
      console.error('Toggle error:', err);
      return res.status(500).json({ error: 'Fehler beim Umschalten' });
    }
  }

  // GET /api/tasks/:id
  if (segments.length === 1 && segments[0] !== 'range' && segments[0] !== 'reorder' && segments[0] !== 'summary' && segments[0] !== 'dashboard' && req.method === 'GET') {
    try {
      const rawId = segments[0];
      // Virtuelle Recurrence-Occurrence (v_{parentId}_{date}) → Vorlage laden
      // und Occurrence synthesieren, statt 404 zu liefern.
      const virtual = parseVirtualId(rawId);
      const lookupId = virtual ? Number(virtual.parentId) : Number(rawId);
      if (!Number.isFinite(lookupId)) return res.status(400).json({ error: 'Ungültige ID' });

      const dismissalsEnabled = await getDismissalsEnabled(pool);
      const dismissalFilterUser2 = dismissalsEnabled
        ? 'AND NOT EXISTS (SELECT 1 FROM task_dismissals td WHERE td.task_id = t.id AND td.user_id = $2)'
        : '';

      const hasCompletedBy = await ensureCompletedByColumns(pool);
      const completedBySelect = hasCompletedBy
        ? `(SELECT cb.name FROM users cb WHERE cb.id = t.completed_by) AS completed_by_name,
             (SELECT cb.avatar_color FROM users cb WHERE cb.id = t.completed_by) AS completed_by_color,
             (SELECT cb.avatar_url FROM users cb WHERE cb.id = t.completed_by) AS completed_by_avatar_url,`
        : '';
      let rows = [];
      try {
        const result = await pool.query(
          `SELECT t.*, c.name AS category_name, c.color AS category_color, c.icon as category_icon,
             u.name as creator_name, u.avatar_color as creator_color, u.avatar_url as creator_avatar_url,
             ${completedBySelect}
             editor.name as last_editor_name, editor.avatar_color as last_editor_color, editor.avatar_url as last_editor_avatar_url,
             CASE WHEN t.user_id = $2 THEN true ELSE false END as is_owner,
             CASE
               WHEN t.user_id = $2 THEN true
               ELSE EXISTS (
                 SELECT 1 FROM task_permissions tp_edit
                 WHERE tp_edit.task_id = t.id AND tp_edit.user_id = $2 AND tp_edit.can_edit = true
               )
             END as can_edit,
             g.group_id, g.group_name, g.group_color, g.group_image_url,
             g.group_category_id, g.group_category_name, g.group_category_color,
             g.subgroup_id, g.subgroup_name, g.subgroup_color,
             COALESCE(g.subgroup_members, '[]'::json) as subgroup_members,
             g.group_task_creator_name, g.group_task_creator_color, g.group_task_creator_avatar_url,
             g.my_group_role,
             (g.group_id IS NOT NULL) as is_group_member,
             CASE
               WHEN t.visibility = 'selected_users' AND (t.user_id = $2 OR EXISTS (
                 SELECT 1 FROM task_permissions tp_self
                 WHERE tp_self.task_id = t.id AND tp_self.user_id = $2 AND tp_self.can_view = true
               )) THEN COALESCE((
                 SELECT json_agg(
                   json_build_object('name', su.name, 'color', su.avatar_color, 'avatar_url', su.avatar_url)
                   ORDER BY su.name
                 )
                 FROM task_permissions tp2
                 JOIN users su ON tp2.user_id = su.id
                 WHERE tp2.task_id = t.id AND tp2.can_view = true
               ), '[]'::json)
               ELSE '[]'::json
             END as shared_with_users,
             CASE
               WHEN t.visibility = 'selected_users'
                 THEN (t.user_id = $2 OR EXISTS (
                   SELECT 1 FROM task_permissions tp_self
                   WHERE tp_self.task_id = t.id AND tp_self.user_id = $2 AND tp_self.can_view = true
                 ))
               ELSE true
             END as can_see_private_share_info
           FROM tasks t
           LEFT JOIN categories c ON c.id = t.category_id
           LEFT JOIN users u ON u.id = t.user_id
           LEFT JOIN users editor ON editor.id = t.last_edited_by
           LEFT JOIN LATERAL (
             SELECT gt.group_id,
                    grp.name as group_name,
                    grp.color as group_color,
                    grp.image_url as group_image_url,
                    gt.group_category_id,
                    gc.name as group_category_name,
                    gc.color as group_category_color,
                    gt.subgroup_id,
                    gs.name as subgroup_name,
                    gs.color as subgroup_color,
                    COALESCE((
                      SELECT json_agg(json_build_object('user_id', u2.id, 'name', u2.name, 'avatar_color', u2.avatar_color, 'avatar_url', u2.avatar_url))
                      FROM group_subgroup_members gsm2
                      JOIN users u2 ON u2.id = gsm2.user_id
                      WHERE gsm2.subgroup_id = gt.subgroup_id
                    ), '[]'::json) as subgroup_members,
                    gtc.name as group_task_creator_name,
                    gtc.avatar_color as group_task_creator_color,
                    gtc.avatar_url as group_task_creator_avatar_url,
                    gm.role as my_group_role
             FROM group_tasks gt
             JOIN groups grp ON grp.id = gt.group_id
             JOIN group_members gm ON gm.group_id = gt.group_id AND gm.user_id = $2
             LEFT JOIN group_categories gc ON gc.id = gt.group_category_id
             LEFT JOIN group_subgroups gs ON gs.id = gt.subgroup_id
             LEFT JOIN group_subgroup_members gsm ON gsm.subgroup_id = gt.subgroup_id AND gsm.user_id = $2
             LEFT JOIN users gtc ON gtc.id = gt.created_by
             WHERE gt.task_id = t.id
               AND (gt.subgroup_id IS NULL OR gm.role IN ('owner','admin') OR gsm.user_id IS NOT NULL)
             ORDER BY (gt.subgroup_id IS NOT NULL) DESC, gt.group_id
             LIMIT 1
           ) g ON true
           WHERE t.id = $1
             ${dismissalFilterUser2}
             AND (
               t.user_id = $2
               OR (t.visibility = 'shared' AND EXISTS (
                 SELECT 1 FROM friends f WHERE f.status = 'accepted'
                 AND ((f.user_id = t.user_id AND f.friend_id = $2) OR (f.user_id = $2 AND f.friend_id = t.user_id))
               ))
               OR (t.visibility = 'selected_users' AND EXISTS (
                 SELECT 1 FROM task_permissions tp_view
                 WHERE tp_view.task_id = t.id AND tp_view.user_id = $2 AND tp_view.can_view = true
               ))
               OR g.group_id IS NOT NULL
             )
           LIMIT 1`,
          [lookupId, user.id]
        );
        rows = result.rows || [];
      } catch {
        const fallback = await pool.query(
          `SELECT t.*, c.name AS category_name, c.color AS category_color
           FROM tasks t
           LEFT JOIN categories c ON c.id = t.category_id
           WHERE t.id = $1 AND t.user_id = $2
           LIMIT 1`,
          [lookupId, user.id]
        );
        rows = fallback.rows || [];
      }

      if (rows.length === 0) return res.status(404).json({ error: 'Nicht gefunden' });

      // Virtuelle Occurrence: aus Vorlage synthesieren (Datum + virtuelle ID).
      if (virtual) {
        const tpl = rows[0];
        if (!tpl.recurrence_rule) {
          // ID war virtuell, aber Parent ist kein Recurrence-Template mehr → 404
          return res.status(404).json({ error: 'Nicht gefunden' });
        }
        const occDate = virtual.date;
        const tplDateStr = tpl.date instanceof Date
          ? tpl.date.toISOString().split('T')[0]
          : String(tpl.date).substring(0, 10);
        const tplEndStr = tpl.date_end
          ? (tpl.date_end instanceof Date
              ? tpl.date_end.toISOString().split('T')[0]
              : String(tpl.date_end).substring(0, 10))
          : null;
        const spanDays = tplEndStr
          ? Math.max(0, Math.round(
              (new Date(tplEndStr + 'T00:00:00') -
               new Date(tplDateStr + 'T00:00:00')) / 86400000
            ))
          : 0;
        const synthesized = {
          ...tpl,
          id: rawId,
          date: occDate,
          date_end: spanDays > 0 ? shiftDate(occDate, spanDays) : null,
          completed: false,
          is_virtual: true,
          recurrence_parent_id: tpl.id,
        };
        return res.json(normalizeTaskRow(synthesized));
      }

      return res.json(normalizeTaskRow(rows[0]));
    } catch (err) {
      console.error('Get task error:', err);
      return res.status(500).json({ error: 'Fehler' });
    }
  }

  // PUT /api/tasks/:id
  if (segments.length === 1 && segments[0] !== 'range' && segments[0] !== 'reorder' && req.method === 'PUT') {
    try {
      let taskId = segments[0];
      const { title, description, location, date, date_end, time, time_end, priority, category_id, reminder_at,
              recurrence_rule, recurrence_interval, recurrence_end, type, enable_group_rsvp } = req.body;
      const taskType = type === 'event' ? 'event' : (type === 'task' ? 'task' : undefined);
      
      console.log(`[API Update] User ${user.id} updating task ${taskId} with:`, {
        title, date, time, priority, category_id, reminder_at, type: taskType
      });

      const virtual = parseVirtualId(taskId);
      if (virtual) {
        const concreteRow = await materializeOccurrence(pool, virtual.parentId, virtual.date, user.id);
        if (!concreteRow) {
          return res.status(404).json({ error: 'Vorlage nicht gefunden' });
        }
        taskId = String(concreteRow.id);
      }

      // Gruppen-Rolle/Permissions prüfen
      const editCheck = await canEditGroupTask(pool, taskId, user.id);
      if (!editCheck.allowed) {
        return res.status(403).json({ error: editCheck.message || 'Keine Berechtigung' });
      }

      // Plan-Gate: Eine bestehende Aufgabe nachträglich wiederkehrend zu
      // machen ist ebenfalls ein bezahltes Feature (sonst Umgehung des POST-Gates).
      if (recurrence_rule) {
        const planId = await getUserPlan(pool, user.id);
        if (!canUseFeature(planId, 'recurringTasks')) {
          return paymentRequired(res, {
            feature: 'recurringTasks',
            message: 'Wiederkehrende Aufgaben sind im Free-Plan nicht verfügbar. Upgrade auf Pro, um sie zu nutzen.',
          });
        }
      }

      // Only update fields that were explicitly sent in the request body.
      const hasTitle = Object.prototype.hasOwnProperty.call(req.body, 'title');
      const hasDescription = Object.prototype.hasOwnProperty.call(req.body, 'description');
      const hasLocation = Object.prototype.hasOwnProperty.call(req.body, 'location');
      const hasDate = Object.prototype.hasOwnProperty.call(req.body, 'date');
      const hasDateEnd = Object.prototype.hasOwnProperty.call(req.body, 'date_end');
      const hasTime = Object.prototype.hasOwnProperty.call(req.body, 'time');
      const hasTimeEnd = Object.prototype.hasOwnProperty.call(req.body, 'time_end');
      const hasPriority = Object.prototype.hasOwnProperty.call(req.body, 'priority');
      const hasCategoryId = Object.prototype.hasOwnProperty.call(req.body, 'category_id');
      const hasReminderAt = Object.prototype.hasOwnProperty.call(req.body, 'reminder_at');
      const hasRecurrenceRule = Object.prototype.hasOwnProperty.call(req.body, 'recurrence_rule');
      const hasRecurrenceInterval = Object.prototype.hasOwnProperty.call(req.body, 'recurrence_interval');
      const hasRecurrenceEnd = Object.prototype.hasOwnProperty.call(req.body, 'recurrence_end');
      const hasType = Object.prototype.hasOwnProperty.call(req.body, 'type');
      const hasEnableGroupRsvp = Object.prototype.hasOwnProperty.call(req.body, 'enable_group_rsvp');

      const runUpdate = async () => {
        if (hasLocation) {
          await ensureLocationColumn(pool);
        }
        const setClauses = [];
        const values = [];
        const addSet = (clause, value) => {
          values.push(value);
          setClauses.push(`${clause} = $${values.length}`);
        };

        if (hasTitle) addSet('title', title);
        if (hasDescription) addSet('description', description);
        if (hasLocation) addSet('location', (typeof location === 'string' ? location.trim() : '') || null);
        if (hasDate) addSet('date', date);
        if (hasDateEnd) addSet('date_end', date_end || null);
        if (hasTime) addSet('time', time);
        if (hasTimeEnd) addSet('time_end', time_end || null);
        if (hasPriority) addSet('priority', priority);
        if (hasCategoryId && editCheck.isOwn === true) addSet('category_id', category_id);
        if (hasReminderAt) addSet('reminder_at', reminder_at);
        if (hasRecurrenceRule) addSet('recurrence_rule', recurrence_rule || null);
        if (hasRecurrenceInterval) addSet('recurrence_interval', recurrence_interval || 1);
        if (hasRecurrenceEnd) addSet('recurrence_end', recurrence_end || null);
        if (hasType) addSet('type', taskType || null);
        if (hasEnableGroupRsvp) addSet('enable_group_rsvp', enable_group_rsvp === true);

        setClauses.push('updated_at = NOW()');
        values.push(user.id);
        setClauses.push(`last_edited_by = $${values.length}`);

        values.push(taskId);
        const whereTaskIdx = values.length;
        values.push(user.id);
        const whereOwnerIdx = values.length;
        values.push(user.id);
        const wherePermissionIdx = values.length;
        values.push(user.id);
        const whereGroupMemberIdx = values.length;

        return pool.query(
          `UPDATE tasks SET
           ${setClauses.join(',\n         ')}
           WHERE id = $${whereTaskIdx}
             AND (
               user_id = $${whereOwnerIdx}
               OR EXISTS (
                 SELECT 1
                 FROM task_permissions tp
                 WHERE tp.task_id = $${whereTaskIdx}
                   AND tp.user_id = $${wherePermissionIdx}
                   AND tp.can_edit = true
               )
               OR EXISTS (
                 SELECT 1
                 FROM group_tasks gt
                 JOIN group_members gm ON gm.group_id = gt.group_id
                 WHERE gt.task_id = $${whereTaskIdx}
                   AND gm.user_id = $${whereGroupMemberIdx}
               )
             )
           RETURNING *`,
          values
        );
      };

      const result = await runUpdate();
      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Aufgabe nicht gefunden oder keine Berechtigung' });
      }
      
      const updatedTask = result.rows[0];
      console.log(`[API Update] SUCCESS: Task ${taskId} updated. New state:`, {
        title: updatedTask.title,
        date: updatedTask.date,
        time: updatedTask.time,
        priority: updatedTask.priority,
        updated_at: updatedTask.updated_at
      });
      
      // 🚀 Invalidate caches after update so calendar/dashboard refresh
      await invalidateCacheForTask(pool, taskId, updatedTask.user_id, user.id, 'task_updated');
      
      return res.json({ task: normalizeTaskRow(updatedTask) });
    } catch (err) {
      console.error('Update error:', err);
      return res.status(500).json({ error: 'Fehler beim Aktualisieren' });
    }
  }

  // DELETE /api/tasks/:id/dismissal — eigene Dismissal entfernen (Task wieder in Kalender)
  if (segments.length === 2 && segments[1] === 'dismissal' && req.method === 'DELETE') {
    try {
      const rawId = segments[0];
      let taskId = Number(rawId);

      // Virtual ID: konkreten materialisierten Row auflösen
      // (matchen über recurrence_parent_id + date des Users).
      const virtual = parseVirtualId(rawId);
      if (virtual) {
        const existing = await pool.query(
          `SELECT id FROM tasks
             WHERE recurrence_parent_id = $1 AND date::text LIKE $2 AND user_id = $3
             LIMIT 1`,
          [virtual.parentId, virtual.date + '%', user.id]
        );
        if (existing.rows.length === 0) {
          // Keine konkrete Row → nichts zu restoren
          return res.json({ success: true, restored: false, virtual: true });
        }
        taskId = existing.rows[0].id;
      }

      if (!Number.isFinite(taskId)) return res.status(400).json({ error: 'Ungültige ID' });

      const dismissalsEnabled = await getDismissalsEnabled(pool);
      if (!dismissalsEnabled) {
        return res.json({ success: true, restored: false });
      }

      const result = await pool.query(
        'DELETE FROM task_dismissals WHERE user_id = $1 AND task_id = $2',
        [user.id, taskId]
      );

      await cacheManager.invalidateByEvent(String(user.id), 'task_restored');
      return res.json({ success: true, restored: result.rowCount > 0 });
    } catch (err) {
      console.error('Restore dismissal error:', err);
      return res.status(500).json({ error: 'Fehler beim Wiederherstellen' });
    }
  }

  // DELETE /api/tasks/:id
  // Query:
  //   ?mode=full    → komplette Löschung (erfordert Owner ODER Gruppen-Admin/Owner)
  //   ?mode=dismiss → nur aus eigenem Kalender entfernen (für ALLE erlaubt — auch Owner)
  //   ohne mode     → Legacy-Default: Owner=full, andere=dismiss
  if (segments.length === 1 && req.method === 'DELETE') {
    try {
      const rawId = segments[0];
      const mode = String(req.query?.mode || '').toLowerCase();

      // ── Ganze Serie ──────────────────────────────────────────────────────
      // ?mode=series         → komplette Serie fuer alle loeschen (Vorlage +
      //                        alle materialisierten Vorkommen). Erlaubt fuer
      //                        Ersteller oder Gruppen-Admin.
      // ?mode=series_dismiss → komplette Serie nur aus dem eigenen Kalender
      //                        entfernen (fuer alle erlaubt).
      // Funktioniert egal welches Vorkommen geoeffnet ist: virtuell (v_<id>_<datum>),
      // materialisiert (recurrence_parent_id) oder die Vorlage selbst.
      if (mode === 'series' || mode === 'series_dismiss') {
        let seriesId = null;
        const virtualSeries = parseVirtualId(rawId);
        if (virtualSeries) {
          seriesId = Number(virtualSeries.parentId);
        } else {
          const rowId = Number(rawId);
          if (!Number.isSafeInteger(rowId) || rowId <= 0) {
            return res.status(400).json({ error: 'Ungültige ID' });
          }
          const rowResult = await pool.query(
            'SELECT id, recurrence_parent_id, recurrence_rule FROM tasks WHERE id = $1 LIMIT 1',
            [rowId]
          );
          const row = rowResult.rows[0];
          if (!row) return res.status(404).json({ error: 'Aufgabe nicht gefunden' });
          const parentOfRow = Number(row.recurrence_parent_id);
          if (Number.isSafeInteger(parentOfRow) && parentOfRow > 0) seriesId = parentOfRow;
          else if (row.recurrence_rule) seriesId = Number(row.id);
        }
        if (!Number.isSafeInteger(seriesId) || seriesId <= 0) {
          return res.status(400).json({ error: 'Dieser Eintrag gehört zu keiner Serie' });
        }

        const seriesResult = await pool.query(
          'SELECT id, user_id FROM tasks WHERE id = $1 LIMIT 1',
          [seriesId]
        );
        const series = seriesResult.rows[0];
        if (!series) return res.status(404).json({ error: 'Serie nicht gefunden' });

        if (mode === 'series_dismiss') {
          await pool.query(
            `INSERT INTO task_dismissals (user_id, task_id)
             SELECT $1, t.id FROM tasks t WHERE t.id = $2 OR t.recurrence_parent_id = $2
             ON CONFLICT (user_id, task_id) DO NOTHING`,
            [user.id, seriesId]
          );
          await cacheManager.invalidateByEvent(String(user.id), 'task_deleted');
          return res.json({ success: true, action: 'series_dismiss', series_id: seriesId });
        }

        const isSeriesOwner = Number(series.user_id) === Number(user.id);
        let isSeriesGroupAdmin = false;
        if (!isSeriesOwner) {
          const adminCheck = await pool.query(
            `SELECT 1 FROM group_tasks gt
               JOIN group_members gm ON gm.group_id = gt.group_id
              WHERE gt.task_id = $1 AND gm.user_id = $2 AND gm.role IN ('owner','admin')
              LIMIT 1`,
            [seriesId, user.id]
          );
          isSeriesGroupAdmin = adminCheck.rowCount > 0;
        }
        if (!isSeriesOwner && !isSeriesGroupAdmin) {
          return res.status(403).json({ error: 'Nur der Ersteller oder ein Gruppen-Admin kann die ganze Serie löschen' });
        }
        const seriesEditCheck = await canEditGroupTask(pool, seriesId, user.id);
        if (!seriesEditCheck.allowed) {
          return res.status(403).json({ error: seriesEditCheck.message || 'Keine Berechtigung' });
        }

        // Empfaenger VOR dem Loeschen sammeln (Gruppen-/Freigabe-Zeilen
        // verschwinden per Cascade mit der Vorlage).
        const audience = await collectTaskAudience(pool, seriesId, series.user_id).catch(() => [Number(user.id)]);
        await pool.query('DELETE FROM tasks WHERE id = $1 OR recurrence_parent_id = $1', [seriesId]);
        await broadcastTaskAudience(audience, 'recurrence_series_deleted');
        await cacheManager.invalidateByEvent(String(user.id), 'task_deleted');
        return res.json({ success: true, action: 'series', series_id: seriesId });
      }

      // ── Virtuelle Recurring-Instanz ──────────────────────────────────────
      // Bei dismiss: materialisieren, dann dismissal-Eintrag setzen, damit die
      //   virtuelle Expansion die Instanz nicht wieder rein-rendert.
      // Bei full delete: würde die Task aus der gesamten Serie sofort
      //   wiedererscheinen (Virtual Expansion regeneriert). Ohne separate
      //   exception-Tabelle ist das nicht sicher implementierbar — wir geben
      //   no-op zurück und der Client wird darauf hingewiesen.
      let resolvedRawId = rawId;
      const virtual = parseVirtualId(rawId);
      if (virtual) {
        if (mode === 'full') {
          const parentId = Number(virtual.parentId);
          if (!Number.isSafeInteger(parentId) || parentId <= 0) {
            return res.status(400).json({ error: 'Ungültige Serien-ID' });
          }
          const parentResult = await pool.query(
            'SELECT id, user_id FROM tasks WHERE id = $1 LIMIT 1',
            [parentId]
          );
          const parent = parentResult.rows[0];
          if (!parent) return res.status(404).json({ error: 'Serie nicht gefunden' });

          const isOwner = Number(parent.user_id) === Number(user.id);
          let isGroupAdmin = false;
          if (!isOwner) {
            const adminCheck = await pool.query(
              `SELECT 1 FROM group_tasks gt
                 JOIN group_members gm ON gm.group_id = gt.group_id
                WHERE gt.task_id = $1 AND gm.user_id = $2 AND gm.role IN ('owner','admin')
                LIMIT 1`,
              [parentId, user.id]
            );
            isGroupAdmin = adminCheck.rowCount > 0;
          }
          if (!isOwner && !isGroupAdmin) {
            return res.status(403).json({ error: 'Nur der Ersteller oder ein Gruppen-Admin kann dieses Vorkommen für alle löschen' });
          }
          const editCheck = await canEditGroupTask(pool, parentId, user.id);
          if (!editCheck.allowed) return res.status(403).json({ error: editCheck.message || 'Keine Berechtigung' });

          await ensureRecurrenceExceptionsSchema(pool);
          await pool.query(
            `INSERT INTO task_recurrence_exceptions (recurrence_parent_id, occurrence_date, deleted_by)
             VALUES ($1, $2, $3)
             ON CONFLICT (recurrence_parent_id, occurrence_date) DO NOTHING`,
            [parentId, virtual.date, user.id]
          );
          await notifyRecurringOccurrenceDeleted(pool, parentId, parent.user_id);
          return res.json({ success: true, action: 'full', recurrence_exception: true });
        }
        if (mode !== 'dismiss') {
          return res.status(400).json({
            error: 'Bitte zwischen „Aus meinem Kalender entfernen“ und „Für alle löschen“ wählen.',
          });
        }
        let concrete = null;
        try {
          concrete = await materializeOccurrence(pool, virtual.parentId, virtual.date, user.id);
        } catch {
          concrete = null;
        }
        if (!concrete) {
          return res.json({ success: true, virtual: true, action: 'noop' });
        }
        resolvedRawId = String(concrete.id);
      }

      const taskId = Number(resolvedRawId);
      if (!Number.isFinite(taskId)) return res.status(400).json({ error: 'Ungültige ID' });

      const ownerCheck = await pool.query(
        'SELECT user_id, recurrence_parent_id, date FROM tasks WHERE id = $1',
        [taskId]
      );
      if (ownerCheck.rows.length === 0) {
        return res.status(404).json({ error: 'Aufgabe nicht gefunden' });
      }

      const isOwner = Number(ownerCheck.rows[0].user_id) === Number(user.id);

      // Gruppen-Admin-Check: Ist user Admin/Owner einer Gruppe, in der die Task liegt?
      let isGroupAdmin = false;
      if (!isOwner) {
        const adminCheck = await pool.query(
          `SELECT 1 FROM group_tasks gt
             JOIN group_members gm ON gm.group_id = gt.group_id
            WHERE gt.task_id = $1 AND gm.user_id = $2 AND gm.role IN ('owner','admin')
            LIMIT 1`,
          [taskId, user.id]
        );
        isGroupAdmin = adminCheck.rowCount > 0;
      }

      const canFullDelete = isOwner || isGroupAdmin;

      // Entscheide finalen Action-Typ
      let action; // 'full' | 'dismiss'
      if (mode === 'dismiss') {
        action = 'dismiss';
      } else if (mode === 'full') {
        if (!canFullDelete) {
          return res.status(403).json({ error: 'Keine Berechtigung zum vollständigen Löschen' });
        }
        action = 'full';
      } else {
        // Legacy default
        action = isOwner ? 'full' : 'dismiss';
      }

      // Bei full-delete zusätzlich Gruppen-Rolle prüfen (edit_own_tasks).
      if (action === 'full') {
        const delCheck = await canEditGroupTask(pool, taskId, user.id);
        if (!delCheck.allowed) {
          return res.status(403).json({ error: delCheck.message || 'Keine Berechtigung' });
        }
      }

      let deleteAudience = [];
      if (action === 'full') {
        const recurrenceParentId = Number(ownerCheck.rows[0].recurrence_parent_id);
        if (Number.isSafeInteger(recurrenceParentId) && recurrenceParentId > 0) {
          await ensureRecurrenceExceptionsSchema(pool);
          await pool.query(
            `INSERT INTO task_recurrence_exceptions (recurrence_parent_id, occurrence_date, deleted_by)
             VALUES ($1, $2, $3)
             ON CONFLICT (recurrence_parent_id, occurrence_date) DO NOTHING`,
            [recurrenceParentId, toIsoDateStr(ownerCheck.rows[0].date), user.id]
          );
          await pool.query('DELETE FROM tasks WHERE id = $1', [taskId]);
          await notifyRecurringOccurrenceDeleted(pool, recurrenceParentId, ownerCheck.rows[0].user_id);
          return res.json({ success: true, action, recurrence_exception: true });
        }
        // Empfaenger VOR dem Loeschen sammeln: group_tasks/task_permissions
        // verschwinden per Cascade mit der Aufgabe.
        deleteAudience = await collectTaskAudience(pool, taskId, ownerCheck.rows[0].user_id).catch(() => []);
        // Cascade entfernt group_tasks, task_permissions, task_dismissals etc.
        await pool.query('DELETE FROM tasks WHERE id = $1 OR recurrence_parent_id = $1', [taskId]);
      } else {
        // Dismiss: NUR Dismissal-Eintrag setzen. task_permissions bleibt erhalten,
        // sonst lässt sich der ursprüngliche Zugriff (selected_users) nicht
        // wiederherstellen. Der dismissalFilter in allen SELECT-Queries blendet
        // die Task korrekt aus, auch bei vorhandenem task_permissions-Eintrag.
        await pool.query(
          `INSERT INTO task_dismissals (user_id, task_id)
           VALUES ($1, $2)
           ON CONFLICT (user_id, task_id) DO NOTHING`,
          [user.id, taskId]
        );
      }

      await invalidateTaskAudienceCache(deleteAudience, user.id, 'task_deleted');
      return res.json({ success: true, action });
    } catch (err) {
      console.error('Delete error:', err);
      return res.status(500).json({ error: 'Fehler beim Löschen' });
    }
  }

  // GET /api/tasks/summary
  if (segments[0] === 'summary' && req.method === 'GET') {
    try {
      const collabEnabled = await getCollabEnabled(pool);
      const dismissalsEnabled = await getDismissalsEnabled(pool);
      const summaryDismissalFilter = dismissalsEnabled
        ? 'AND NOT EXISTS (SELECT 1 FROM task_dismissals td WHERE td.task_id = t.id AND td.user_id = $1)'
        : '';

      let result;
      if (collabEnabled) {
        result = await pool.query(
          `SELECT
             COUNT(*) FILTER (WHERE t.completed = false AND t.type != 'event') as open_count,
             COUNT(*) FILTER (WHERE t.completed = true AND t.type != 'event') as completed_count,
             COUNT(*) FILTER (WHERE t.completed = false AND t.date = CURRENT_DATE AND t.type != 'event') as today_count,
             COUNT(*) FILTER (WHERE t.completed = false AND t.priority IN ('urgent', 'high') AND t.type != 'event') as urgent_count
           FROM tasks t
           LEFT JOIN task_permissions tp ON tp.task_id = t.id AND tp.user_id = $1
           WHERE (t.user_id = $1
             OR (t.visibility = 'shared' AND EXISTS (
               SELECT 1 FROM friends f WHERE f.status = 'accepted'
               AND ((f.user_id = t.user_id AND f.friend_id = $1) OR (f.user_id = $1 AND f.friend_id = t.user_id))
             ))
             OR (t.visibility = 'selected_users' AND tp.can_view = true)
             OR EXISTS (
               SELECT 1
               FROM group_tasks gt2
               JOIN group_members gm ON gm.group_id = gt2.group_id AND gm.user_id = $1
               LEFT JOIN group_subgroup_members gsm ON gsm.subgroup_id = gt2.subgroup_id AND gsm.user_id = $1
               WHERE gt2.task_id = t.id
                 AND (gt2.subgroup_id IS NULL OR gm.role IN ('owner','admin') OR gsm.user_id IS NOT NULL)
             ))
             ${summaryDismissalFilter}
             AND t.type != 'event'`,
          [user.id]
        );
      } else {
        result = await pool.query(
          `SELECT
             COUNT(*) FILTER (WHERE t.completed = false AND t.type != 'event') as open_count,
             COUNT(*) FILTER (WHERE t.completed = true AND t.type != 'event') as completed_count,
             COUNT(*) FILTER (WHERE t.completed = false AND t.date = CURRENT_DATE AND t.type != 'event') as today_count,
             COUNT(*) FILTER (WHERE t.completed = false AND t.priority IN ('urgent', 'high') AND t.type != 'event') as urgent_count
           FROM tasks t
           WHERE (t.user_id = $1
             OR EXISTS (
               SELECT 1
               FROM group_tasks gt2
               JOIN group_members gm ON gm.group_id = gt2.group_id AND gm.user_id = $1
               LEFT JOIN group_subgroup_members gsm ON gsm.subgroup_id = gt2.subgroup_id AND gsm.user_id = $1
               WHERE gt2.task_id = t.id
                 AND (gt2.subgroup_id IS NULL OR gm.role IN ('owner','admin') OR gsm.user_id IS NOT NULL)
             ))
             ${summaryDismissalFilter}
             AND t.type != 'event'`,
          [user.id]
        );
      }

      const s = result.rows[0] || {};
      return res.json({
        open: parseInt(s.open_count || 0),
        completed: parseInt(s.completed_count || 0),
        today: parseInt(s.today_count || 0),
        urgent: parseInt(s.urgent_count || 0),
      });
    } catch (err) {
      console.error('Tasks summary error:', err);
      return res.status(500).json({ error: 'Fehler beim Laden der Zusammenfassung' });
    }
  }

  // GET /api/tasks and GET /api/tasks/dashboard
  if ((segments.length === 0 || (segments.length === 1 && segments[0] === 'dashboard')) && req.method === 'GET') {
    try {
      const isDashboardEndpoint = segments[0] === 'dashboard';
      const lite = isDashboardEndpoint || String(req.query?.lite || 'false') === 'true';
      const completedRaw = req.query?.completed;
      const completedFilter = completedRaw === 'true' ? true : (completedRaw === 'false' ? false : null);
      const requestedLimit = parseInt(req.query?.limit, 10);
      const requestedHorizonDays = parseInt(req.query?.horizon_days, 10);
      const requestedCompletedLookbackDays = parseInt(req.query?.completed_lookback_days, 10);
      const defaultLimit = lite ? 300 : 180;
      const maxLimit = lite ? 1000 : 400;
      const horizonDays = Number.isFinite(requestedHorizonDays)
        ? Math.max(14, Math.min(365, requestedHorizonDays))
        : 56;
      const completedLookbackDays = Number.isFinite(requestedCompletedLookbackDays)
        ? Math.max(7, Math.min(365, requestedCompletedLookbackDays))
        : 30;
      const limit = Number.isFinite(requestedLimit)
        ? Math.max(20, Math.min(maxLimit, requestedLimit))
        : defaultLimit;
      const dashboardOrderBy = buildDashboardOrderByClause();

      // 🚀 CACHE: Check dashboard cache first
      // ?fresh=1 (nach einem Realtime-Ping): alle Dashboard-Caches dieses
      // Nutzers verwerfen, damit auch Folgeabfragen mit anderen Parametern
      // den neuen Stand sehen.
      const bypassCache = String(req.query?.fresh || '') === '1';
      if (lite && bypassCache) {
        await cacheManager.invalidateByEvent(String(user.id), 'realtime_refresh').catch(() => {});
      }
      if (lite && !bypassCache) {
        const cacheKey = buildDashboardCacheKey(user.id, completedFilter, limit, horizonDays, completedLookbackDays);
        const cached = await cacheManager.get(cacheKey);
        if (cached) {
          res.setHeader('X-Dashboard-Cache', `${cacheManager.backendName}-hit`);
          return res.json(cached);
        }
      }

      // Check if collaboration columns exist
      const collabEnabled = await getCollabEnabled(pool);
      const dismissalsEnabled = await getDismissalsEnabled(pool);
      const dismissalCTEFilter = dismissalsEnabled
        ? 'WHERE id NOT IN (SELECT task_id FROM task_dismissals WHERE user_id = $1)'
        : '';

      // Ort (location) wird im Home/Detail sofort gebraucht -> Spalte sicherstellen.
      if (lite) await ensureLocationColumn(pool);

      let result;
      if (lite) {
        if (collabEnabled) {
          // Optimized dashboard query: UNION ALL + lightweight joins for critical metadata
          result = await pool.query(
            `WITH visible_ids AS (
               SELECT t.id
               FROM tasks t
               WHERE t.user_id = $1

               UNION ALL

               SELECT t.id
               FROM tasks t
               WHERE t.visibility = 'shared'
                 AND EXISTS (
                   SELECT 1
                   FROM friends f
                   WHERE f.status = 'accepted'
                     AND ((f.user_id = t.user_id AND f.friend_id = $1) OR (f.user_id = $1 AND f.friend_id = t.user_id))
                 )

               UNION ALL

               SELECT tp.task_id AS id
               FROM task_permissions tp
               WHERE tp.user_id = $1 AND tp.can_view = true

               UNION ALL

               SELECT gt.task_id AS id
               FROM group_tasks gt
               JOIN group_members gm ON gm.group_id = gt.group_id AND gm.user_id = $1
               LEFT JOIN group_subgroup_members gsm ON gsm.subgroup_id = gt.subgroup_id AND gsm.user_id = $1
               WHERE (gt.subgroup_id IS NULL OR gm.role IN ('owner','admin') OR gsm.user_id IS NOT NULL)
             ),
             task_ids AS (
               SELECT DISTINCT id FROM visible_ids
               ${dismissalCTEFilter}
             ),
             ranked_tasks AS (
               SELECT t.id, t.user_id, t.title, t.description, t.date, t.date_end, t.time, t.time_end,
                 t.priority, t.completed, t.type, t.sort_order, t.created_at, t.updated_at, t.visibility,
                 t.recurrence_rule, t.recurrence_interval, t.recurrence_end, t.recurrence_parent_id, t.enable_group_rsvp, t.location,
                 t.teams_join_url, t.teams_meeting_id,
                 ${cbOn ? 't.completed_by, t.completed_at,' : ''}
                      t.category_id,
                      CASE WHEN t.user_id = $1 THEN true ELSE false END AS is_owner,
                      CASE
                        WHEN t.user_id = $1 THEN true
                        ELSE EXISTS (
                          SELECT 1 FROM task_permissions tp
                          WHERE tp.task_id = t.id AND tp.user_id = $1 AND tp.can_edit = true
                        )
                      END AS can_edit,
                      EXISTS (
                        SELECT 1
                        FROM group_tasks gt2
                        JOIN group_members gm2 ON gm2.group_id = gt2.group_id AND gm2.user_id = $1
                        LEFT JOIN group_subgroup_members gsm2 ON gsm2.subgroup_id = gt2.subgroup_id AND gsm2.user_id = $1
                        WHERE gt2.task_id = t.id
                          AND (gt2.subgroup_id IS NULL OR gm2.role IN ('owner','admin') OR gsm2.user_id IS NOT NULL)
                      ) AS is_group_member
               FROM task_ids ids
               JOIN tasks t ON t.id = ids.id
               WHERE ($2::boolean IS NULL OR t.completed = $2)
                 AND (
                   t.date IS NULL
                   OR (COALESCE(t.completed, false) = true AND t.date >= CURRENT_DATE - ($4::int * INTERVAL '1 day'))
                   OR (COALESCE(t.completed, false) = false AND COALESCE(t.date_end, t.date) >= CURRENT_DATE)
                 )
               ${dashboardOrderBy}
               LIMIT $3
             ),
             shared_users AS (
               SELECT tp2.task_id,
                      CASE
                        WHEN MAX(CASE WHEN rt.visibility = 'selected_users' AND NOT (rt.user_id = $1 OR EXISTS (
                          SELECT 1 FROM task_permissions tp_self
                          WHERE tp_self.task_id = rt.id AND tp_self.user_id = $1 AND tp_self.can_view = true
                        )) THEN 1 ELSE 0 END) = 1
                          THEN '[]'::json
                        ELSE COALESCE(
                          json_agg(
                            json_build_object('name', su.name, 'color', su.avatar_color, 'avatar_url', su.avatar_url)
                            ORDER BY su.name
                          ),
                          '[]'::json
                        )
                      END AS shared_with_users
               FROM task_permissions tp2
               JOIN users su ON tp2.user_id = su.id
               JOIN ranked_tasks rt ON rt.id = tp2.task_id
               WHERE tp2.can_view = true
               GROUP BY tp2.task_id
             )
                  SELECT rt.id, rt.user_id, rt.title, rt.description, rt.date, rt.date_end, rt.time, rt.time_end,
                    rt.priority, rt.completed, rt.type, rt.sort_order, rt.created_at, rt.updated_at, rt.visibility,
                    rt.recurrence_rule, rt.recurrence_interval, rt.recurrence_end, rt.recurrence_parent_id, rt.enable_group_rsvp, rt.location,
                    rt.teams_join_url, rt.teams_meeting_id,
                    ${cbOn ? `rt.completed_by, rt.completed_at, ${completedByNameSql('rt')}` : ''}
                    rt.category_id,
                    c.name as category_name,
                    c.color as category_color,
                    c.icon as category_icon,
                    u.name as creator_name,
                    u.avatar_color as creator_color,
                    u.avatar_url as creator_avatar_url,
                    NULL::text AS last_editor_name,
                    rt.is_owner,
                    rt.can_edit,
                    rt.is_group_member,
                    CASE
                      WHEN rt.visibility = 'selected_users' THEN (rt.user_id = $1 OR EXISTS (
                        SELECT 1 FROM task_permissions tp_self
                        WHERE tp_self.task_id = rt.id AND tp_self.user_id = $1 AND tp_self.can_view = true
                      ))
                      ELSE true
                    END AS can_see_private_share_info,
                    g.group_id,
                    g.group_name,
                    g.group_color,
                    g.group_image_url,
                    g.group_category_id,
                    g.group_category_name,
                    g.group_category_color,
                    g.subgroup_id,
                    g.subgroup_name,
                    g.subgroup_color,
                    COALESCE(g.subgroup_members, '[]'::json) AS subgroup_members,
                    g.my_group_role,
                    0::int AS attachment_count,
                    COALESCE(sh.shared_with_users, '[]'::json) AS shared_with_users
             FROM ranked_tasks rt
             LEFT JOIN categories c ON rt.category_id = c.id
             LEFT JOIN users u ON rt.user_id = u.id
             LEFT JOIN shared_users sh ON sh.task_id = rt.id
             LEFT JOIN LATERAL (
               SELECT gt.group_id,
                      grp.name as group_name,
                      grp.color as group_color,
                      grp.image_url as group_image_url,
                      gt.group_category_id,
                      gc.name as group_category_name,
                      gc.color as group_category_color,
                      gt.subgroup_id,
                      gs.name as subgroup_name,
                      gs.color as subgroup_color,
                      COALESCE((
                        SELECT json_agg(json_build_object('user_id', u2.id, 'name', u2.name, 'avatar_color', u2.avatar_color, 'avatar_url', u2.avatar_url))
                        FROM group_subgroup_members gsm2
                        JOIN users u2 ON u2.id = gsm2.user_id
                        WHERE gsm2.subgroup_id = gt.subgroup_id
                      ), '[]'::json) as subgroup_members,
                      (SELECT gm.role FROM group_members gm
                       WHERE gm.group_id = gt.group_id AND gm.user_id = $1
                       LIMIT 1) as my_group_role
               FROM group_tasks gt
               JOIN groups grp ON grp.id = gt.group_id
               LEFT JOIN group_categories gc ON gc.id = gt.group_category_id
               LEFT JOIN group_subgroups gs ON gs.id = gt.subgroup_id
               WHERE gt.task_id = rt.id
               ORDER BY (gt.subgroup_id IS NOT NULL) DESC, gt.group_id
               LIMIT 1
             ) g ON true
             ORDER BY
               CASE WHEN rt.date IS NULL THEN 1 ELSE 0 END ASC,
               rt.date ASC NULLS LAST,
               rt.time ASC NULLS LAST,
               rt.sort_order ASC,
               rt.created_at DESC`,
            [user.id, completedFilter, limit, completedLookbackDays]
          );
        } else {
          // Simple lite query without collaboration features, but with group/category joins
          result = await pool.query(
            `WITH task_ids AS (
               SELECT t.id
               FROM tasks t
               WHERE t.user_id = $1

               UNION ALL

               SELECT gt.task_id AS id
               FROM group_tasks gt
               JOIN group_members gm ON gm.group_id = gt.group_id AND gm.user_id = $1
               LEFT JOIN group_subgroup_members gsm ON gsm.subgroup_id = gt.subgroup_id AND gsm.user_id = $1
               WHERE (gt.subgroup_id IS NULL OR gm.role IN ('owner','admin') OR gsm.user_id IS NOT NULL)
             ),
             uniq_ids AS (
               SELECT DISTINCT id FROM task_ids
             ),
             ranked_tasks AS (
               SELECT t.id, t.user_id, t.title, t.description, t.date, t.date_end, t.time, t.time_end,
                 t.priority, t.completed, t.type, t.sort_order, t.created_at, t.updated_at,
                 t.recurrence_rule, t.recurrence_interval, t.recurrence_end, t.recurrence_parent_id, t.enable_group_rsvp, t.location,
                 t.teams_join_url, t.teams_meeting_id,
                 ${cbOn ? 't.completed_by, t.completed_at,' : ''}
                      t.category_id
               FROM uniq_ids ids
               JOIN tasks t ON t.id = ids.id
               WHERE ($2::boolean IS NULL OR t.completed = $2)
                 AND (
                   t.date IS NULL
                   OR (COALESCE(t.completed, false) = true AND t.date >= CURRENT_DATE - ($4::int * INTERVAL '1 day'))
                   OR (COALESCE(t.completed, false) = false AND COALESCE(t.date_end, t.date) >= CURRENT_DATE)
                 )
               ${dashboardOrderBy}
               LIMIT $3
             )
                  SELECT rt.id, rt.user_id, rt.title, rt.description, rt.date, rt.date_end, rt.time, rt.time_end,
                    rt.priority, rt.completed, rt.type, rt.sort_order, rt.created_at, rt.updated_at,
                    rt.recurrence_rule, rt.recurrence_interval, rt.recurrence_end, rt.recurrence_parent_id, rt.enable_group_rsvp, rt.location,
                    rt.teams_join_url, rt.teams_meeting_id,
                    ${cbOn ? `rt.completed_by, rt.completed_at, ${completedByNameSql('rt')}` : ''}
                    rt.category_id,
                    c.name as category_name,
                    c.color as category_color,
                    c.icon as category_icon,
                    g.group_id,
                    g.group_name,
                    g.group_color,
                    g.group_image_url,
                    g.group_category_id,
                    g.group_category_name,
                    g.group_category_color,
                    g.subgroup_id,
                    g.subgroup_name,
                    g.subgroup_color,
                    COALESCE(g.subgroup_members, '[]'::json) AS subgroup_members,
                    0::int AS attachment_count,
                    '[]'::json AS shared_with_users,
                    true AS is_owner,
                    true AS can_edit,
                    u.name as creator_name,
                    u.avatar_color as creator_color,
                    u.avatar_url as creator_avatar_url,
                    NULL::text AS last_editor_name,
                    'private'::text AS visibility
             FROM ranked_tasks rt
             LEFT JOIN categories c ON rt.category_id = c.id
             LEFT JOIN users u ON rt.user_id = u.id
             LEFT JOIN LATERAL (
               SELECT gt.group_id,
                      grp.name as group_name,
                      grp.color as group_color,
                      grp.image_url as group_image_url,
                      gt.group_category_id,
                      gc.name as group_category_name,
                      gc.color as group_category_color,
                      gt.subgroup_id,
                      gs.name as subgroup_name,
                      gs.color as subgroup_color,
                      COALESCE((
                        SELECT json_agg(json_build_object('user_id', u2.id, 'name', u2.name, 'avatar_color', u2.avatar_color, 'avatar_url', u2.avatar_url))
                        FROM group_subgroup_members gsm2
                        JOIN users u2 ON u2.id = gsm2.user_id
                        WHERE gsm2.subgroup_id = gt.subgroup_id
                      ), '[]'::json) as subgroup_members
               FROM group_tasks gt
               JOIN groups grp ON grp.id = gt.group_id
               LEFT JOIN group_categories gc ON gc.id = gt.group_category_id
               LEFT JOIN group_subgroups gs ON gs.id = gt.subgroup_id
               WHERE gt.task_id = rt.id
               ORDER BY (gt.subgroup_id IS NOT NULL) DESC, gt.group_id
               LIMIT 1
             ) g ON true
             ORDER BY
               CASE WHEN rt.date IS NULL THEN 1 ELSE 0 END ASC,
               rt.date ASC NULLS LAST,
               rt.time ASC NULLS LAST,
               rt.sort_order ASC,
               rt.created_at DESC`,
            [user.id, completedFilter, limit, completedLookbackDays]
          );
        }

        // 🚀 Virtual recurrence: expand recurring templates into the dashboard horizon
        const today = new Date().toISOString().split('T')[0];
        const horizonEnd = new Date();
        horizonEnd.setDate(horizonEnd.getDate() + horizonDays);
        const horizonEndStr = horizonEnd.toISOString().split('T')[0];
        const lookbackStart = new Date();
        lookbackStart.setDate(lookbackStart.getDate() - completedLookbackDays);
        const dashWindowStart = lookbackStart.toISOString().split('T')[0];

        // Fetch templates that are active within the dashboard window
        let mergedTasks = normalizeTaskRows(result.rows || []);
        try {
          let tplResult;
          if (collabEnabled) {
            tplResult = await pool.query(
              `SELECT t.*, c.name as category_name, c.color as category_color, c.icon as category_icon,
                      u.name as creator_name, u.avatar_color as creator_color, u.avatar_url as creator_avatar_url,
                      NULL::text AS last_editor_name,
                      CASE WHEN t.user_id = $1 THEN true ELSE false END as is_owner,
                      CASE
                        WHEN t.user_id = $1 THEN true
                        ELSE EXISTS (
                          SELECT 1 FROM task_permissions tp
                          WHERE tp.task_id = t.id AND tp.user_id = $1 AND tp.can_edit = true
                        )
                      END as can_edit,
                      g.group_id, g.group_name, g.group_color, g.group_image_url,
                      g.group_category_id, g.group_category_name, g.group_category_color,
                      g.subgroup_id, g.subgroup_name, g.subgroup_color,
                      COALESCE(g.subgroup_members, '[]'::json) as subgroup_members,
                      g.group_task_creator_name, g.group_task_creator_color, g.group_task_creator_avatar_url,
                      0::int as attachment_count,
                      COALESCE((
                        SELECT json_agg(
                          json_build_object('name', su.name, 'color', su.avatar_color, 'avatar_url', su.avatar_url)
                          ORDER BY su.name
                        )
                        FROM task_permissions tp2
                        JOIN users su ON tp2.user_id = su.id
                        WHERE tp2.task_id = t.id AND tp2.can_view = true
                      ), '[]'::json) as shared_with_users
               FROM tasks t
               LEFT JOIN categories c ON t.category_id = c.id
               LEFT JOIN users u ON t.user_id = u.id
               LEFT JOIN task_permissions tp ON tp.task_id = t.id AND tp.user_id = $1
               LEFT JOIN LATERAL (
                 SELECT gt.group_id,
                        grp.name as group_name,
                        grp.color as group_color,
                        grp.image_url as group_image_url,
                        gt.group_category_id,
                        gc.name as group_category_name,
                        gc.color as group_category_color,
                        gt.subgroup_id,
                        gs.name as subgroup_name,
                        gs.color as subgroup_color,
                        COALESCE((
                          SELECT json_agg(json_build_object('user_id', u2.id, 'name', u2.name, 'avatar_color', u2.avatar_color, 'avatar_url', u2.avatar_url))
                          FROM group_subgroup_members gsm2
                          JOIN users u2 ON u2.id = gsm2.user_id
                          WHERE gsm2.subgroup_id = gt.subgroup_id
                        ), '[]'::json) as subgroup_members,
                        gtc.name as group_task_creator_name,
                        gtc.avatar_color as group_task_creator_color,
                        gtc.avatar_url as group_task_creator_avatar_url
                 FROM group_tasks gt
                 JOIN groups grp ON grp.id = gt.group_id
                 LEFT JOIN group_categories gc ON gc.id = gt.group_category_id
                 LEFT JOIN group_subgroups gs ON gs.id = gt.subgroup_id
                 LEFT JOIN users gtc ON gtc.id = gt.created_by
                 WHERE gt.task_id = t.id
                 ORDER BY (gt.subgroup_id IS NOT NULL) DESC, gt.group_id
                 LIMIT 1
               ) g ON true
               WHERE (
                 t.user_id = $1
                 OR (t.visibility = 'shared' AND EXISTS (
                   SELECT 1 FROM friends f WHERE f.status = 'accepted'
                   AND ((f.user_id = t.user_id AND f.friend_id = $1) OR (f.user_id = $1 AND f.friend_id = t.user_id))
                 ))
                 OR (t.visibility = 'selected_users' AND tp.can_view = true)
                 OR EXISTS (
                   SELECT 1
                   FROM group_tasks gt2
                   JOIN group_members gm ON gm.group_id = gt2.group_id AND gm.user_id = $1
                   LEFT JOIN group_subgroup_members gsm ON gsm.subgroup_id = gt2.subgroup_id AND gsm.user_id = $1
                   WHERE gt2.task_id = t.id
                     AND (gt2.subgroup_id IS NULL OR gm.role IN ('owner','admin') OR gsm.user_id IS NOT NULL)
                 )
               )
                 AND t.recurrence_rule IS NOT NULL
                 AND t.recurrence_parent_id IS NULL
                 AND t.date <= $2
                 AND (t.recurrence_end IS NULL OR t.recurrence_end >= $3)`,
              [user.id, horizonEndStr, dashWindowStart]
            );
          } else {
            tplResult = await pool.query(
              `SELECT t.*, c.name as category_name, c.color as category_color, c.icon as category_icon,
                      u.name as creator_name, u.avatar_color as creator_color, u.avatar_url as creator_avatar_url,
                      NULL::text AS last_editor_name,
                      true as is_owner,
                      true as can_edit,
                      g.group_id, g.group_name, g.group_color, g.group_image_url,
                      g.group_category_id, g.group_category_name, g.group_category_color,
                      g.subgroup_id, g.subgroup_name, g.subgroup_color,
                      COALESCE(g.subgroup_members, '[]'::json) as subgroup_members,
                      g.group_task_creator_name, g.group_task_creator_color, g.group_task_creator_avatar_url,
                      0::int as attachment_count,
                      '[]'::json as shared_with_users,
                      'private'::text as visibility
               FROM tasks t
               LEFT JOIN categories c ON t.category_id = c.id
               LEFT JOIN users u ON t.user_id = u.id
               LEFT JOIN LATERAL (
                 SELECT gt.group_id,
                        grp.name as group_name,
                        grp.color as group_color,
                        grp.image_url as group_image_url,
                        gt.group_category_id,
                        gc.name as group_category_name,
                        gc.color as group_category_color,
                        gt.subgroup_id,
                        gs.name as subgroup_name,
                        gs.color as subgroup_color,
                        COALESCE((
                          SELECT json_agg(json_build_object('user_id', u2.id, 'name', u2.name, 'avatar_color', u2.avatar_color, 'avatar_url', u2.avatar_url))
                          FROM group_subgroup_members gsm2
                          JOIN users u2 ON u2.id = gsm2.user_id
                          WHERE gsm2.subgroup_id = gt.subgroup_id
                        ), '[]'::json) as subgroup_members,
                        gtc.name as group_task_creator_name,
                        gtc.avatar_color as group_task_creator_color,
                        gtc.avatar_url as group_task_creator_avatar_url
                 FROM group_tasks gt
                 JOIN groups grp ON grp.id = gt.group_id
                 LEFT JOIN group_categories gc ON gc.id = gt.group_category_id
                 LEFT JOIN group_subgroups gs ON gs.id = gt.subgroup_id
                 LEFT JOIN users gtc ON gtc.id = gt.created_by
                 WHERE gt.task_id = t.id
                 ORDER BY (gt.subgroup_id IS NOT NULL) DESC, gt.group_id
                 LIMIT 1
               ) g ON true
               WHERE t.user_id = $1
                 AND t.recurrence_rule IS NOT NULL
                 AND t.recurrence_parent_id IS NULL
                 AND t.date <= $2
                 AND (t.recurrence_end IS NULL OR t.recurrence_end >= $3)`,
              [user.id, horizonEndStr, dashWindowStart]
            );
          }
          // Dismissed Recurring-Instanzen sammeln, damit Virtual Expansion
          // sie nicht wieder rein-rendert.
          const dashDismissedKeys = new Set();
          if (dismissalsEnabled) {
            try {
              const dRes = await pool.query(
                `SELECT t.recurrence_parent_id, t.date
                   FROM tasks t
                   JOIN task_dismissals td ON td.task_id = t.id AND td.user_id = $1
                  WHERE t.recurrence_parent_id IS NOT NULL`,
                [user.id]
              );
              for (const row of dRes.rows) {
                const dateStr = toIsoDateStr(row.date) || 'null';
                dashDismissedKeys.add(`${row.recurrence_parent_id}:${dateStr}`);
              }
            } catch { /* ignore */ }
          }

          const recurrenceParentIds = [
            ...(result.rows || []).map((row) => row.recurrence_parent_id),
            ...(tplResult.rows || []).map((row) => row.id),
          ].filter(Boolean);
          const exceptionKeys = await getRecurrenceExceptionKeys(pool, recurrenceParentIds);
          for (const key of exceptionKeys) dashDismissedKeys.add(key);

          // Merge concrete + virtual tasks
          mergedTasks = normalizeTaskRows(mergeWithVirtual(result.rows || [], tplResult.rows || [], dashWindowStart, horizonEndStr, dashDismissedKeys));
        } catch (mergeErr) {
          console.error('Virtual recurrence merge error:', mergeErr.message);
          // Fallback: use only concrete tasks
          mergedTasks = normalizeTaskRows(result.rows || []);
        }

        const enrichedTasks = await enrichTaskVoteStats(pool, mergedTasks, user.id);

        // 🚀 CACHE: Store result for 30 seconds
        // has_more: das Limit wurde ausgeschöpft -> es gibt vermutlich weitere
        // Einträge; das Dashboard bietet dann "Mehr laden" an.
        const response = { tasks: enrichedTasks, lite: true, has_more: (result.rows || []).length >= limit, limit };
        const cacheKey = buildDashboardCacheKey(user.id, completedFilter, limit, horizonDays, completedLookbackDays);
        try {
          await cacheManager.set(cacheKey, response, 120, String(user.id));
          res.setHeader('X-Dashboard-Cache-Store', 'ok');
        } catch (error) {
          console.error('Dashboard cache set failed:', error);
          res.setHeader('X-Dashboard-Cache-Store', 'failed');
        }

        res.setHeader('X-Dashboard-Cache', `${cacheManager.backendName}-miss`);
        return res.json(response);
      }

      // Full query with collaboration support (existing behaviour)
      let completedClause = '';
      if (completedRaw === 'true') completedClause = ' AND t.completed = true';
      if (completedRaw === 'false') completedClause = ' AND t.completed = false';

      // Dismissal-Filter für die volle /api/tasks Liste
      const dismissalAndFilter = dismissalsEnabled
        ? 'AND NOT EXISTS (SELECT 1 FROM task_dismissals td WHERE td.task_id = t.id AND td.user_id = $1)'
        : '';

      if (collabEnabled) {
        result = await pool.query(
          `SELECT t.*, c.name as category_name, c.color as category_color, c.icon as category_icon,
             CASE
               WHEN t.user_id <> $1 AND t.visibility = 'selected_users' AND COALESCE(tp.can_view, false)
                 THEN COALESCE(editor.name, u.name)
               ELSE u.name
             END as creator_name,
             CASE
               WHEN t.user_id <> $1 AND t.visibility = 'selected_users' AND COALESCE(tp.can_view, false)
                 THEN COALESCE(editor.avatar_color, u.avatar_color)
               ELSE u.avatar_color
             END as creator_color,
             CASE
               WHEN t.user_id <> $1 AND t.visibility = 'selected_users' AND COALESCE(tp.can_view, false)
                 THEN COALESCE(editor.avatar_url, u.avatar_url)
               ELSE u.avatar_url
             END as creator_avatar_url,
             editor.name as last_editor_name,
             ${cbOn ? completedByNameSql('t') : ''}
             CASE WHEN t.user_id = $1 THEN true ELSE false END as is_owner,
             COALESCE(tp.can_edit, false) as can_edit,
             EXISTS (
               SELECT 1
               FROM group_tasks gt2
               JOIN group_members gm2 ON gm2.group_id = gt2.group_id AND gm2.user_id = $1
               LEFT JOIN group_subgroup_members gsm2 ON gsm2.subgroup_id = gt2.subgroup_id AND gsm2.user_id = $1
               WHERE gt2.task_id = t.id
                 AND (gt2.subgroup_id IS NULL OR gm2.role IN ('owner','admin') OR gsm2.user_id IS NOT NULL)
             ) as is_group_member,
             (SELECT gm3.role FROM group_members gm3
              JOIN group_tasks gt3 ON gt3.group_id = gm3.group_id AND gt3.task_id = t.id
              WHERE gm3.user_id = $1 LIMIT 1) as my_group_role,
             gt.group_id, grp.name as group_name, grp.color as group_color, grp.image_url as group_image_url,
             gc.id as group_category_id, gc.name as group_category_name, gc.color as group_category_color,
             gt.subgroup_id, gs.name as subgroup_name, gs.color as subgroup_color,
             COALESCE((
               SELECT json_agg(json_build_object('user_id', u2.id, 'name', u2.name, 'avatar_color', u2.avatar_color, 'avatar_url', u2.avatar_url))
               FROM group_subgroup_members gsm_x
               JOIN users u2 ON u2.id = gsm_x.user_id
               WHERE gsm_x.subgroup_id = gt.subgroup_id
             ), '[]'::json) as subgroup_members,
             gtc.name as group_task_creator_name, gtc.avatar_color as group_task_creator_color, gtc.avatar_url as group_task_creator_avatar_url,
             CASE
               WHEN t.visibility = 'selected_users' THEN (t.user_id = $1 OR COALESCE(tp.can_view, false))
               ELSE true
             END as can_see_private_share_info,
             (SELECT COUNT(*) FROM task_attachments ta WHERE ta.task_id = t.id)::int as attachment_count,
             (SELECT CASE
                      WHEN t.visibility = 'selected_users' AND NOT (t.user_id = $1 OR COALESCE(tp.can_view, false))
                        THEN '[]'::json
                      ELSE COALESCE(
                        json_agg(json_build_object('name', su.name, 'color', su.avatar_color, 'avatar_url', su.avatar_url)),
                        '[]'::json
                      )
                    END
              FROM task_permissions tp2 JOIN users su ON tp2.user_id = su.id
              WHERE tp2.task_id = t.id) as shared_with_users
           FROM tasks t
           LEFT JOIN categories c ON t.category_id = c.id
           LEFT JOIN users u ON t.user_id = u.id
           LEFT JOIN users editor ON t.last_edited_by = editor.id
           LEFT JOIN task_permissions tp ON tp.task_id = t.id AND tp.user_id = $1
           LEFT JOIN group_tasks gt ON gt.task_id = t.id
           LEFT JOIN groups grp ON grp.id = gt.group_id
           LEFT JOIN group_categories gc ON gc.id = gt.group_category_id
           LEFT JOIN group_subgroups gs ON gs.id = gt.subgroup_id
           LEFT JOIN users gtc ON gtc.id = gt.created_by
           WHERE (t.user_id = $1
             OR (t.visibility = 'shared' AND EXISTS (
               SELECT 1 FROM friends f WHERE f.status = 'accepted'
               AND ((f.user_id = t.user_id AND f.friend_id = $1) OR (f.user_id = $1 AND f.friend_id = t.user_id))
             ))
             OR (t.visibility = 'selected_users' AND tp.can_view = true)
             OR EXISTS (
               SELECT 1
               FROM group_tasks gt2
               JOIN group_members gm ON gm.group_id = gt2.group_id AND gm.user_id = $1
               LEFT JOIN group_subgroup_members gsm ON gsm.subgroup_id = gt2.subgroup_id AND gsm.user_id = $1
               WHERE gt2.task_id = t.id
                 AND (gt2.subgroup_id IS NULL OR gm.role IN ('owner','admin') OR gsm.user_id IS NOT NULL)
             ))
             ${dismissalAndFilter}
           ${completedClause}
           ORDER BY t.sort_order ASC, t.created_at DESC`,
          [user.id]
        );
      } else {
        result = await pool.query(
          `SELECT t.*, c.name as category_name, c.color as category_color, c.icon as category_icon,
             gt.group_id, grp.name as group_name, grp.color as group_color, grp.image_url as group_image_url,
             gc.id as group_category_id, gc.name as group_category_name, gc.color as group_category_color,
             gt.subgroup_id, gs.name as subgroup_name, gs.color as subgroup_color,
             COALESCE((
               SELECT json_agg(json_build_object('user_id', u2.id, 'name', u2.name, 'avatar_color', u2.avatar_color, 'avatar_url', u2.avatar_url))
               FROM group_subgroup_members gsm_x
               JOIN users u2 ON u2.id = gsm_x.user_id
               WHERE gsm_x.subgroup_id = gt.subgroup_id
             ), '[]'::json) as subgroup_members,
             gtc.name as group_task_creator_name, gtc.avatar_color as group_task_creator_color, gtc.avatar_url as group_task_creator_avatar_url,
             true as can_see_private_share_info,
             EXISTS (
               SELECT 1
               FROM group_tasks gt2
               JOIN group_members gm2 ON gm2.group_id = gt2.group_id AND gm2.user_id = $1
               LEFT JOIN group_subgroup_members gsm2 ON gsm2.subgroup_id = gt2.subgroup_id AND gsm2.user_id = $1
               WHERE gt2.task_id = t.id
                 AND (gt2.subgroup_id IS NULL OR gm2.role IN ('owner','admin') OR gsm2.user_id IS NOT NULL)
             ) as is_group_member,
             (SELECT gm3.role FROM group_members gm3
              JOIN group_tasks gt3 ON gt3.group_id = gm3.group_id AND gt3.task_id = t.id
              WHERE gm3.user_id = $1 LIMIT 1) as my_group_role,
             (SELECT COUNT(*) FROM task_attachments ta WHERE ta.task_id = t.id)::int as attachment_count
           FROM tasks t LEFT JOIN categories c ON t.category_id = c.id
           LEFT JOIN group_tasks gt ON gt.task_id = t.id
           LEFT JOIN groups grp ON grp.id = gt.group_id
           LEFT JOIN group_categories gc ON gc.id = gt.group_category_id
           LEFT JOIN group_subgroups gs ON gs.id = gt.subgroup_id
           LEFT JOIN users gtc ON gtc.id = gt.created_by
           WHERE (t.user_id = $1
             OR EXISTS (
               SELECT 1
               FROM group_tasks gt2
               JOIN group_members gm ON gm.group_id = gt2.group_id AND gm.user_id = $1
               LEFT JOIN group_subgroup_members gsm ON gsm.subgroup_id = gt2.subgroup_id AND gsm.user_id = $1
               WHERE gt2.task_id = t.id
                 AND (gt2.subgroup_id IS NULL OR gm.role IN ('owner','admin') OR gsm.user_id IS NOT NULL)
             ))
             ${dismissalAndFilter}
           ${completedClause}
           ORDER BY t.sort_order ASC, t.created_at DESC`,
          [user.id]
        );
      }

      const normalized = normalizeTaskRows(result.rows);
      const enriched = await enrichTaskVoteStats(pool, normalized, user.id);
      return res.json({ tasks: enriched });
    } catch (err) {
      console.error('Tasks list error:', err);
      return res.status(500).json({ error: 'Fehler beim Laden der Aufgaben' });
    }
  }

  // POST /api/tasks
  if (segments.length === 0 && req.method === 'POST') {
    try {
      const { title, description, location, date, date_end, time, time_end, priority, category_id, reminder_at,
              recurrence_rule, recurrence_interval, recurrence_end, group_id, group_category_id, subgroup_id,
              visibility, permissions, type, enable_group_rsvp } = req.body;
      if (!title) {
        return res.status(400).json({ error: 'Titel ist erforderlich' });
      }

      // Plan-Gate: Wiederkehrende Aufgaben sind ein bezahltes Feature.
      // Nur die Neuanlage wird geblockt — Bestand bleibt unberührt.
      if (recurrence_rule) {
        const planId = await getUserPlan(pool, user.id);
        if (!canUseFeature(planId, 'recurringTasks')) {
          return paymentRequired(res, {
            feature: 'recurringTasks',
            message: 'Wiederkehrende Aufgaben sind im Free-Plan nicht verfügbar. Upgrade auf Pro, um sie zu nutzen.',
          });
        }
      }

      const taskType = type === 'event' ? 'event' : 'task';

      const collabEnabled = await getCollabEnabled(pool);
      const finalVisibility = collabEnabled ? (visibility || 'private') : 'private';

      let groupInfo = null;
      let groupCategoryInfo = null;
      let subgroupInfo = null;
      if (group_id) {
        const groupAccess = await pool.query(
          `SELECT g.id, g.name, g.color, g.image_url, gm.role AS my_role
           FROM groups g
           JOIN group_members gm ON gm.group_id = g.id
           WHERE g.id = $1 AND gm.user_id = $2
           LIMIT 1`,
          [group_id, user.id]
        );
        if (groupAccess.rows.length === 0) {
          return res.status(403).json({ error: 'Keine Berechtigung für diese Gruppe' });
        }
        groupInfo = groupAccess.rows[0];

        // Member-Permission prüfen: nur normale Member sind einschränkbar,
        // Owner/Admin haben immer das Recht Tasks zu erstellen.
        if (groupInfo.my_role === 'member') {
          try {
            const { getEffectivePerms } = require('./groups');
            if (typeof getEffectivePerms === 'function') {
              const eff = await getEffectivePerms(pool, group_id, user.id);
              if (eff && !eff.perms.create_tasks) {
                return res.status(403).json({ error: 'Tasks erstellen ist fuer Mitglieder in dieser Gruppe gesperrt' });
              }
            }
          } catch (permErr) {
            console.error('group perms lookup failed:', permErr.message);
          }
        }

        if (group_category_id !== undefined && group_category_id !== null && String(group_category_id) !== '') {
          const groupCategoryResult = await pool.query(
            `SELECT id, name, color
             FROM group_categories
             WHERE id = $1 AND group_id = $2
             LIMIT 1`,
            [group_category_id, group_id]
          );
          if (groupCategoryResult.rows.length === 0) {
            return res.status(400).json({ error: 'Ungültige Gruppenkategorie' });
          }
          groupCategoryInfo = groupCategoryResult.rows[0];
        }

        if (subgroup_id !== undefined && subgroup_id !== null && String(subgroup_id) !== '') {
          const subgroupResult = await pool.query(
            `SELECT id, name, color
             FROM group_subgroups
             WHERE id = $1 AND group_id = $2
             LIMIT 1`,
            [subgroup_id, group_id]
          );
          if (subgroupResult.rows.length === 0) {
            return res.status(400).json({ error: 'Ungültige Untergruppe' });
          }
          subgroupInfo = subgroupResult.rows[0];
        }
      }

      const maxOrder = await pool.query(
        'SELECT COALESCE(MAX(sort_order), 0) + 1 as next_order FROM tasks WHERE user_id = $1',
        [user.id]
      );

      const recurrenceRule = recurrence_rule || null;
      const recurrenceInterval = Math.max(1, Number(recurrence_interval) || 1);
      // Wenn keine Enddatum für Wiederholung angegeben: Standard 5 Jahre
      let recurrenceEnd = recurrence_end || null;
      if (recurrenceRule && !recurrenceEnd && date) {
        const startYmd = parseYMD(date);
        if (startYmd) {
          const endYear = startYmd.y + 5;
          recurrenceEnd = formatYMD(
            endYear,
            startYmd.m,
            Math.min(startYmd.d, daysInMonth(endYear, startYmd.m))
          );
        }
      }

      // Virtual recurrence: store ONLY the template row.
      // Occurrences are generated on-the-fly in range/dashboard queries.
      // (No more bulk INSERT of hundreds of child rows.)

      const normalizedLocation = (typeof location === 'string' ? location.trim() : '') || null;
      if (normalizedLocation) {
        await ensureLocationColumn(pool);
      }

      const result = await pool.query(
        `INSERT INTO tasks (user_id, title, description, location, date, date_end, time, time_end, priority, category_id, reminder_at, sort_order,
        recurrence_rule, recurrence_interval, recurrence_end, visibility, type, enable_group_rsvp)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
         RETURNING *`,
        [user.id, title, description || null, normalizedLocation, date || null, date_end || null, time || null, time_end || null,
         priority || 'medium', category_id || null, reminder_at || null,
        maxOrder.rows[0].next_order, recurrenceRule, recurrenceInterval, recurrenceEnd, finalVisibility, taskType, enable_group_rsvp === true]
      );

      const firstTask = result.rows[0];

      if (collabEnabled && Array.isArray(permissions) && permissions.length > 0) {
        for (const perm of permissions) {
          if (!perm.user_id) continue;
          await pool.query(
            `INSERT INTO task_permissions (task_id, user_id, can_view, can_edit)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (task_id, user_id) DO UPDATE SET can_view = $3, can_edit = $4`,
            [firstTask.id, perm.user_id, perm.can_view !== false, perm.can_edit === true]
          );
        }
      }

      if (groupInfo) {
        await pool.query(
          `INSERT INTO group_tasks (group_id, task_id, created_by, group_category_id, subgroup_id)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT DO NOTHING`,
          [groupInfo.id, firstTask.id, user.id, groupCategoryInfo?.id || null, subgroupInfo?.id || null]
        );

        // Gruppe als "zuletzt aktiv" markieren (wie der alte Gruppen-Endpunkt).
        await pool.query('UPDATE groups SET updated_at = NOW() WHERE id = $1', [groupInfo.id]).catch(() => {});

        // Immediate team notification for other members (log + push best-effort).
        // Untergruppen-Eintraege nur an Personen, die sie auch sehen duerfen
        // (Untergruppen-Mitglieder sowie Owner/Admins) - sonst verraet der Push den Titel.
        try {
          const memberRows = subgroupInfo?.id
            ? await pool.query(
              `SELECT gm.user_id
               FROM group_members gm
               WHERE gm.group_id = $1 AND gm.user_id != $2
                 AND (
                   gm.role IN ('owner','admin')
                   OR EXISTS (
                     SELECT 1 FROM group_subgroup_members gsm
                     WHERE gsm.subgroup_id = $3 AND gsm.user_id = gm.user_id
                   )
                 )`,
              [groupInfo.id, user.id, subgroupInfo.id]
            )
            : await pool.query(
              `SELECT gm.user_id
               FROM group_members gm
               WHERE gm.group_id = $1 AND gm.user_id != $2`,
              [groupInfo.id, user.id]
            );

          // Parallel statt seriell: bei grossen Gruppen sonst lange Wartezeit/Timeout
          // nach bereits gespeichertem Eintrag (-> Duplikate durch erneutes Absenden).
          await Promise.allSettled(memberRows.rows.map((member) =>
            sendPushToUser(
              member.user_id,
              {
                title: `Neue Gruppenaufgabe: ${groupInfo.name}`,
                body: `${title} wurde erstellt`,
                tag: `team-created-${firstTask.id}`,
                url: '/groups',
              },
              'team_task_created',
              firstTask.id,
              groupInfo.id,
              // Folgt dem „Gruppen-Benachrichtigungen"-Schalter (team_task).
              'team_task'
            ).catch(() => null)
          ));
        } catch (pushErr) {
          // Push ist best-effort: der Eintrag ist bereits gespeichert.
          console.warn('[tasks] Gruppen-Push fehlgeschlagen:', pushErr?.message || pushErr);
        }
      }

      // Immediate in-app info when a reminder was scheduled
      if (reminder_at) {
        const formatted = formatReminderDateForLog(reminder_at);

        await pool.query(
          `INSERT INTO notification_log (user_id, type, task_id, title, body)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            user.id,
            'reminder_created',
            firstTask.id,
            'Erinnerung geplant',
            `${title} erinnert am ${formatted}`,
          ]
        ).catch(() => null);
      }

      const decoratedTask = normalizeTaskRow({
        ...firstTask,
        visibility: finalVisibility,
        group_id: groupInfo?.id || null,
        group_name: groupInfo?.name || null,
        group_color: groupInfo?.color || null,
        group_image_url: groupInfo?.image_url || null,
        group_category_id: groupCategoryInfo?.id || null,
        group_category_name: groupCategoryInfo?.name || null,
        group_category_color: groupCategoryInfo?.color || null,
      });

      // 🚀 STUFE 3: Event-driven invalidation (instead of pattern-based)
      await invalidateCacheForTask(pool, firstTask.id, user.id, user.id, 'task_created');

      return res.status(201).json({
        task: decoratedTask,
        created_tasks: [decoratedTask],
        created_count: 1,
        group: groupInfo,
      });
    } catch (err) {
      console.error('Create task error:', err);
      return res.status(500).json({ error: 'Fehler beim Erstellen der Aufgabe' });
    }
  }

  return res.status(404).json({ error: 'Route nicht gefunden' });
};

// Fuer andere API-Module (z. B. groups.js: Abstimmungszahlen in der
// Gruppenansicht). Nach module.exports = handler anhaengen.
module.exports.enrichTaskVoteStats = enrichTaskVoteStats;
module.exports.canEditGroupTask = canEditGroupTask;
