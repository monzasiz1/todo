const { getPool } = require('./_lib/db');
const { verifyToken, cors } = require('./_lib/auth');
const { getUserPlan, canUseFeature, consumeAiCall, paymentRequired } = require('./_lib/plans');
const { hasColumn } = require('./_lib/schemaOnce');
const {
  parseTaskWithAI,
  parsePermissionsWithAI,
  classifyIntentWithAI,
  answerCalendarQueryWithAI,
  parseChecklistWithAI,
  summarizeNoteWithAI,
  rewriteNoteWithAI,
  suggestNoteTagsWithAI,
  parseSpendingWithAI,
} = require('./_lib/mistral');
const { safeTimeZone, nowInZone, addDays, zonedToUtcIso, aiLocalTimestampToUtcIso, DAY_NAMES } = require('./_lib/aiTime');

function toDateOnly(value) {
  if (!value) return null;
  // PostgreSQL gibt date-Spalten als JS Date-Objekte zurück
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return null;
    const iso = value.toISOString().split('T')[0];
    return new Date(iso + 'T00:00:00');
  }
  // String: nur die ersten 10 Zeichen nehmen (ignoriert Zeitzone/Zeit-Anteil)
  const str = String(value).substring(0, 10);
  const d = new Date(str + 'T00:00:00');
  if (isNaN(d.getTime())) return null;
  return d;
}

function formatDateOnly(dateObj) {
  if (!dateObj || isNaN(dateObj.getTime())) return null;
  return dateObj.toISOString().split('T')[0];
}

// Gewohnheiten aus frueheren Eintraegen ("Training: meist Kategorie Sport,
// Ort Fitnessstudio, Dauer 90 Min"), damit die KI fehlende Felder so fuellt,
// wie der Nutzer es sonst auch tut. Best effort: Fehler liefern [].
async function loadUserHabits(pool, userId) {
  try {
    const { rows } = await pool.query(
      `SELECT MIN(t.title) AS title,
              COUNT(*)::int AS n,
              MODE() WITHIN GROUP (ORDER BY c.name) AS category,
              MODE() WITHIN GROUP (ORDER BY NULLIF(TRIM(t.location), '')) AS location,
              MODE() WITHIN GROUP (ORDER BY t.type) AS type,
              PERCENTILE_DISC(0.5) WITHIN GROUP (
                ORDER BY CASE WHEN t.time IS NOT NULL AND t.time_end > t.time
                              THEN (EXTRACT(EPOCH FROM (t.time_end - t.time)) / 60)::int END
              ) AS duration
         FROM tasks t
         LEFT JOIN categories c ON c.id = t.category_id
        WHERE t.user_id = $1
          AND t.created_at > NOW() - INTERVAL '365 days'
          AND LENGTH(TRIM(t.title)) BETWEEN 2 AND 60
        GROUP BY LOWER(TRIM(t.title))
       HAVING COUNT(*) >= 2
        ORDER BY COUNT(*) DESC, MAX(t.created_at) DESC
        LIMIT 25`,
      [userId]
    );
    return rows.map((r) => {
      const parts = [];
      if (r.type) parts.push(r.type === 'event' ? 'Termin' : 'Aufgabe');
      if (r.category) parts.push(`Kategorie ${r.category}`);
      if (r.location) parts.push(`Ort ${r.location}`);
      if (r.duration && r.duration > 0 && r.duration <= 720) parts.push(`Dauer ${r.duration} Min`);
      return parts.length > 0 ? `„${r.title}“ (${r.n}×): ${parts.join(', ')}` : null;
    }).filter(Boolean);
  } catch (e) {
    return [];
  }
}

// Fuer Kalenderfragen der KI-Eingabe: alle Eintraege, die der Nutzer sehen darf
// (eigene, geteilte, Gruppen), optional nach Zeitraum und Stichwoertern gefiltert.
async function fetchTasksForQuery(pool, userId, collabEnabled, { from = null, to = null, terms = null, completed = null, order = 'asc', limit = 40 } = {}) {
  const visible = collabEnabled
    ? `WITH visible_ids AS (
         SELECT t.id FROM tasks t WHERE t.user_id = $1
         UNION ALL
         SELECT t.id FROM tasks t
          WHERE t.visibility = 'shared'
            AND EXISTS (
              SELECT 1 FROM friends f
               WHERE f.status = 'accepted'
                 AND ((f.user_id = t.user_id AND f.friend_id = $1) OR (f.user_id = $1 AND f.friend_id = t.user_id))
            )
         UNION ALL
         SELECT tp.task_id AS id FROM task_permissions tp WHERE tp.user_id = $1 AND tp.can_view = true
         UNION ALL
         SELECT gt.task_id AS id
           FROM group_tasks gt
           JOIN group_members gm ON gm.group_id = gt.group_id AND gm.user_id = $1
           LEFT JOIN group_subgroup_members gsm ON gsm.subgroup_id = gt.subgroup_id AND gsm.user_id = $1
          -- Untergruppen-Eintraege nur fuer deren Mitglieder (wie in der Aufgabenliste)
          WHERE gt.subgroup_id IS NULL OR gm.role IN ('owner', 'admin') OR gsm.user_id IS NOT NULL
       ),
       task_ids AS (SELECT DISTINCT id FROM visible_ids)`
    : `WITH task_ids AS (SELECT t.id FROM tasks t WHERE t.user_id = $1)`;
  const groupName = collabEnabled
    ? `(SELECT g.name FROM group_tasks gt JOIN groups g ON g.id = gt.group_id WHERE gt.task_id = t.id LIMIT 1)`
    : 'NULL';
  // Lange Stichwoerter als Teilwort ("Zahnarzt" findet "Zahnarzttermin"), kurze wie "ET"
  // nur als ganzes Wort - sonst wuerde "ET" in "Meeting" oder "Peter" treffen.
  const cleanTerms = Array.isArray(terms) ? terms.map((s) => String(s || '').trim()).filter(Boolean) : [];
  const longTerms = cleanTerms.filter((s) => s.length >= 4);
  const shortTerms = cleanTerms.filter((s) => s.length < 4);
  const patterns = longTerms.length > 0
    ? longTerms.map((s) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`)
    : null;
  const wordRegexes = shortTerms.length > 0
    ? shortTerms.map((s) => `\\m${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\M`)
    : null;
  const hasTerms = cleanTerms.length > 0;
  const { rows } = await pool.query(
    `${visible}
     SELECT t.id, t.title, to_char(t.date, 'YYYY-MM-DD') AS date, to_char(t.date_end, 'YYYY-MM-DD') AS date_end,
            t.time, t.time_end, t.type, t.completed, t.location,
            (t.recurrence_rule IS NOT NULL OR t.recurrence_parent_id IS NOT NULL) AS recurring,
            ${groupName} AS group_name
       FROM task_ids ids
       JOIN tasks t ON t.id = ids.id
      WHERE ($2::date IS NULL OR COALESCE(t.date_end, t.date) >= $2::date)
        AND ($3::date IS NULL OR t.date <= $3::date)
        AND (NOT $7::boolean
             OR ($4::text[] IS NOT NULL AND (t.title ILIKE ANY($4::text[]) OR t.description ILIKE ANY($4::text[]) OR t.location ILIKE ANY($4::text[])))
             OR ($8::text[] IS NOT NULL AND (t.title ~* ANY($8::text[]) OR t.location ~* ANY($8::text[]))))
        AND ($5::boolean IS NULL OR t.completed = $5::boolean)
        AND t.date IS NOT NULL
      ORDER BY t.date ${order === 'desc' ? 'DESC' : 'ASC'}, t.time ${order === 'desc' ? 'DESC' : 'ASC'} NULLS LAST
      LIMIT $6`,
    [userId, from, to, patterns, completed, Math.min(Math.max(limit, 1), 120), hasTerms, wordRegexes]
  );
  return rows;
}

const QUESTION_START = /^(wann|wie\s+oft|wie\s+viele|wie\s+lange|welche[nrs]?|was\s+(steht|hab|habe|hatte|ist|war|mach)|wo\s+(ist|war|findet|sind)|hab(e)?\s+ich|hatte\s+ich|bin\s+ich|war\s+ich|gibt\s+es|when|what|how\s+often|do\s+i|did\s+i)\b/i;

function looksLikeQuestion(input) {
  const s = String(input || '').trim();
  if (!s) return false;
  if (/^(erinner|denk|nicht vergessen)/i.test(s)) return false;
  return QUESTION_START.test(s) || /\?\s*$/.test(s);
}

// Grobe Stichwoerter, falls die KI keine geliefert hat: Substantive (gross geschrieben)
// ohne Fuellwoerter, z.B. "Wann war der Zahnarzttermin?" -> ["Zahnarzt"].
function guessSearchTerms(input) {
  const stop = new Set(['wann', 'termin', 'termine', 'aufgabe', 'aufgaben', 'uhr', 'tag', 'woche', 'monat', 'jahr', 'heute', 'morgen', 'gestern', 'kalender', 'ich', 'mein', 'meine', 'meinen', 'der', 'die', 'das', 'den', 'dem', 'zeit', 'wochenende', 'januar', 'februar', 'märz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember', 'montag', 'dienstag', 'mittwoch', 'donnerstag', 'freitag', 'samstag', 'sonntag']);
  const words = String(input || '').replace(/[?!.,;:]/g, ' ').split(/\s+/).filter(Boolean);
  const out = [];
  for (let i = 1; i < words.length; i++) {
    let w = words[i];
    if (!/^[A-ZÄÖÜ]/.test(w)) continue;
    w = w.replace(/(termins?|termine)$/i, '');
    if (w.length < 2 || stop.has(w.toLowerCase())) continue;
    out.push(w);
  }
  return out.slice(0, 4);
}

function shiftDate(dateValue, days) {
  const d = toDateOnly(dateValue);
  if (!d) return null;
  d.setDate(d.getDate() + days);
  return formatDateOnly(d);
}

const RECURRENCE_WORDS = /wiederhol|wiederkehr|jährlich|jaehrlich|jedes jahr|jede woche|wöchentlich|woechentlich|täglich|taeglich|jeden (tag|monat|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)|monatlich|werktags|alle \d+ (tage|wochen|monate)|serie|einmal im jahr|zweiwöchentlich/;

const EXTEND_NUMBERS = { ein: 1, einen: 1, eine: 1, zwei: 2, drei: 3, vier: 4, 'fünf': 5, fuenf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10 };

// "verlaengere Urlaub um 2 Tage", "Urlaub eine Woche laenger", "kuerze Reise um 1 Tag"
// -> Anzahl Tage (negativ = kuerzer), sonst null.
function detectExtendDays(input) {
  const s = String(input || '').toLowerCase();
  if (!/verläng|verlaeng|erweiter|verkürz|verkuerz|kürz|kuerz|länger|laenger|kürzer|kuerzer/.test(s)) return null;
  const m = s.match(/(?:um\s+|noch\s+)?(\d{1,3}|einen|eine|ein|zwei|drei|vier|fünf|fuenf|sechs|sieben|acht|neun|zehn)\s*(tag|tage|tagen|woche|wochen)(?![a-zäöüß])/);
  if (!m) return null;
  const n = (/^\d+$/.test(m[1]) ? Number(m[1]) : EXTEND_NUMBERS[m[1]]) * (m[2].startsWith('woche') ? 7 : 1);
  if (!n) return null;
  return /verkürz|verkuerz|kürz|kuerz/.test(s) ? -n : n;
}

const MONTH_INDEX = [/januar|jänner|\bjan\b/, /februar|\bfeb\b/, /märz|maerz/, /april/, /\bmai\b/, /juni/, /juli/, /august/, /september/, /oktober/, /november/, /dezember/];

// Mehrere Eintraege mit passendem Titel: den nehmen, den der Satz meint
// (genannter Monat), sonst den naechsten anstehenden, sonst den juengsten.
function pickBestTaskMatch(candidates, input, today) {
  if (!candidates || candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];
  const s = String(input || '').toLowerCase();
  let list = candidates;
  const month = MONTH_INDEX.findIndex((re) => re.test(s));
  if (month >= 0) {
    const inMonth = list.filter((t) => {
      const start = normalizeDateString(t.date);
      const end = normalizeDateString(t.date_end) || start;
      if (!start) return false;
      const m1 = Number(start.slice(5, 7)) - 1;
      const m2 = Number(end.slice(5, 7)) - 1;
      return m1 === month || m2 === month;
    });
    if (inMonth.length > 0) list = inMonth;
  }
  const withDate = list.filter((t) => normalizeDateString(t.date));
  const upcoming = withDate
    .filter((t) => (normalizeDateString(t.date_end) || normalizeDateString(t.date)) >= today)
    .sort((a, b) => normalizeDateString(a.date).localeCompare(normalizeDateString(b.date)));
  if (upcoming.length > 0) return upcoming[0];
  const past = withDate.sort((a, b) => normalizeDateString(b.date).localeCompare(normalizeDateString(a.date)));
  return past[0] || list[0];
}

function normalizeDateString(value) {
  if (!value) return null;
  if (value instanceof Date) return formatDateOnly(value);
  return String(value).substring(0, 10);
}

function formatDateDe(value) {
  const d = toDateOnly(value);
  if (!d) return String(value || '');
  return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function timeToMinutes(value) {
  if (!value) return null;
  const m = String(value).match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (Number.isNaN(hh) || Number.isNaN(mm)) return null;
  return hh * 60 + mm;
}

function rangesOverlap(startA, endA, startB, endB) {
  return startA < endB && startB < endA;
}

function taskOccursOnDate(task, dateStr) {
  const start = normalizeDateString(task.date);
  const end = normalizeDateString(task.date_end) || start;
  if (!start || !end) return false;
  return dateStr >= start && dateStr <= end;
}

function hasTimeConflict(newTask, existingTask) {
  const newStart = timeToMinutes(newTask.time);
  const existingStart = timeToMinutes(existingTask.time);

  // If either side is all-day/without time, treat as overlap for that day.
  if (newStart === null || existingStart === null) return true;

  const newEnd = timeToMinutes(newTask.time_end) ?? (newStart + 60);
  const existingEnd = timeToMinutes(existingTask.time_end) ?? (existingStart + 60);

  return rangesOverlap(newStart, newEnd, existingStart, existingEnd);
}

function buildSuggestionLabel(dateStr, timeStr) {
  const base = formatDateDe(dateStr);
  return timeStr ? `${base} um ${String(timeStr).substring(0, 5)} Uhr` : base;
}

function buildPermissionDeniedMessage(taskTitle, actionVerb) {
  return `Du hast nicht die Rechte, die Aufgabe "${taskTitle}" zu ${actionVerb}.`;
}

function getAiProviderErrorResponse(err) {
  if (err?.message === 'MISTRAL_API_KEY nicht konfiguriert') {
    return { status: 503, error: 'KI-Dienst ist serverseitig nicht konfiguriert.' };
  }
  if (err?.status === 401 || err?.status === 403) {
    return { status: 503, error: 'KI-Dienst lehnt die Server-Anmeldung ab. Bitte API-Konfiguration prüfen.' };
  }
  if (err?.status === 429) {
    return { status: 503, error: 'KI-Dienst ist ausgelastet oder das Kontingent ist erschöpft. Bitte später erneut versuchen.' };
  }
  if (Number(err?.status) >= 500) {
    return { status: 503, error: 'KI-Dienst ist vorübergehend nicht verfügbar. Bitte später erneut versuchen.' };
  }
  if (err instanceof TypeError && /fetch/i.test(err.message)) {
    return { status: 502, error: 'KI-Dienst ist vom Server aus momentan nicht erreichbar.' };
  }
  return null;
}

async function detectConflictWithSuggestion(pool, userId, parsedTask) {
  if (!parsedTask?.date) return null;

  const targetDate = normalizeDateString(parsedTask.date);
  if (!targetDate) return null;

  const horizonEnd = shiftDate(targetDate, 14) || targetDate;
  const existingRes = await pool.query(
    `SELECT id, title, date, date_end, time, time_end, type
     FROM tasks
     WHERE user_id = $1
       AND completed = false
       AND date IS NOT NULL
       AND date <= $3
       AND (date_end IS NULL OR date_end >= $2)
     ORDER BY date ASC, time ASC NULLS LAST`,
    [userId, targetDate, horizonEnd]
  );

  const tasksOnTargetDate = existingRes.rows.filter((t) => taskOccursOnDate(t, targetDate));
  const conflicting = tasksOnTargetDate.filter((t) => hasTimeConflict(parsedTask, t));
  if (conflicting.length === 0) return null;

  let suggestedDate = null;
  for (let offset = 1; offset <= 14; offset += 1) {
    const candidateDate = shiftDate(targetDate, offset);
    if (!candidateDate) continue;
    const tasksOnCandidate = existingRes.rows.filter((t) => taskOccursOnDate(t, candidateDate));
    const hasConflict = tasksOnCandidate.some((t) => hasTimeConflict(parsedTask, t));
    if (!hasConflict) {
      suggestedDate = candidateDate;
      break;
    }
  }

  const conflictTitles = conflicting.slice(0, 3).map((t) => t.title).filter(Boolean);
  const suggestion = suggestedDate
    ? {
        date: suggestedDate,
        time: parsedTask.time || null,
        label: buildSuggestionLabel(suggestedDate, parsedTask.time || null),
      }
    : null;

  const message = suggestion
    ? `KI-Hinweis: Am ${formatDateDe(targetDate)} gibt es bereits Überschneidungen (${conflictTitles.join(', ') || `${conflicting.length} Termin(e)`}). Vorschlag: ${suggestion.label}.`
    : `KI-Hinweis: Am ${formatDateDe(targetDate)} gibt es bereits Überschneidungen (${conflictTitles.join(', ') || `${conflicting.length} Termin(e)`}).`;

  return {
    has_conflict: true,
    date: targetDate,
    conflict_count: conflicting.length,
    conflicts: conflicting.map((t) => ({
      id: t.id,
      title: t.title,
      time: t.time,
      time_end: t.time_end,
      date: normalizeDateString(t.date),
    })),
    suggestion,
    message,
  };
}

function nextOccurrenceDate(currentDate, rule, interval = 1) {
  const d = toDateOnly(currentDate);
  if (!d || !rule) return null;

  switch (rule) {
    case 'daily':
      d.setDate(d.getDate() + interval);
      break;
    case 'weekly':
      d.setDate(d.getDate() + 7 * interval);
      break;
    case 'biweekly':
      d.setDate(d.getDate() + 14);
      break;
    case 'monthly':
      d.setMonth(d.getMonth() + interval);
      break;
    case 'yearly':
      d.setFullYear(d.getFullYear() + interval);
      break;
    case 'weekdays':
      do {
        d.setDate(d.getDate() + 1);
      } while (d.getDay() === 0 || d.getDay() === 6);
      break;
    default:
      return null;
  }

  return formatDateOnly(d);
}

function buildRecurringDates(startDate, rule, interval, endDate) {
  if (!startDate || !rule || !endDate) return [];

  const dates = [];
  let cursor = startDate;
  let guard = 0;

  while (guard < 366) {
    const next = nextOccurrenceDate(cursor, rule, interval);
    if (!next || next > endDate) break;
    dates.push(next);
    cursor = next;
    guard += 1;
  }

  return dates;
}

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();

  const user = verifyToken(req);
  if (!user) return res.status(401).json({ error: 'Nicht autorisiert' });

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Methode nicht erlaubt' });
  }

  const subPath = req.query.__path || '';
  const segments = subPath.split('/').filter(Boolean);
  const action = segments[0] || '';
  const pool = getPool();

  // POST /api/ai/parse
  if (action === 'parse') {
    try {
      const { input } = req.body;
      const tz = safeTimeZone(req.body?.tz);
      if (!input) {
        return res.status(400).json({ error: 'Eingabe ist erforderlich' });
      }

      // Get user's groups for recognition
      const groupsRes = await pool.query(
        `SELECT g.id, g.name, g.color, g.image_url FROM groups g JOIN group_members gm ON gm.group_id = g.id WHERE gm.user_id = $1`,
        [user.id]
      );
      const groupNames = groupsRes.rows.map(g => g.name);

      // Echte Kategorien + häufige Orte des Nutzers laden (best-effort), damit die
      // KI auf Bestehendes matcht statt zu erfinden.
      let categoryRows = [];
      let knownLocations = [];
      try {
        const catRes = await pool.query('SELECT id, name FROM categories WHERE user_id = $1 ORDER BY name', [user.id]);
        categoryRows = catRes.rows;
      } catch (e) { /* categories optional */ }
      try {
        const locRes = await pool.query(
          `SELECT location, COUNT(*) AS n FROM tasks
             WHERE user_id = $1 AND location IS NOT NULL AND location <> ''
             GROUP BY location ORDER BY n DESC LIMIT 20`,
          [user.id]
        );
        knownLocations = locRes.rows.map(r => r.location);
      } catch (e) { /* locations optional */ }
      const categoryNames = categoryRows.map(c => c.name);

      const parsed = await parseTaskWithAI(input, {
        groupNames, categoryNames, knownLocations, tz,
        habits: await loadUserHabits(pool, user.id),
      });

      // Kategorie auf eine bestehende category_id mappen (exakt, sonst fuzzy).
      if (parsed.category && categoryRows.length > 0) {
        const wanted = parsed.category.toLowerCase().trim();
        const matchedCat = categoryRows.find((c) => c.name.toLowerCase() === wanted)
          || categoryRows.find((c) => {
            const n = c.name.toLowerCase();
            return n.includes(wanted) || wanted.includes(n);
          });
        if (matchedCat) {
          parsed.category_id = matchedCat.id;
          parsed.category = matchedCat.name;
        }
      }

      let matchedGroup = null;
      if (parsed.group_name) {
        matchedGroup = groupsRes.rows.find(
          (g) => g.name.toLowerCase() === parsed.group_name.toLowerCase()
            || g.name.toLowerCase().includes(parsed.group_name.toLowerCase())
            || parsed.group_name.toLowerCase().includes(g.name.toLowerCase())
        ) || null;
      }
      if (matchedGroup) {
        parsed.group_id = matchedGroup.id;
        parsed.group_color = matchedGroup.color || null;
        parsed.group_image_url = matchedGroup.image_url || null;
      }
      return res.json({ parsed });
    } catch (err) {
      console.error('AI parse error:', err);
      const providerError = getAiProviderErrorResponse(err);
      if (providerError) return res.status(providerError.status).json({ error: providerError.error });
      return res.status(500).json({ error: 'KI-Analyse fehlgeschlagen' });
    }
  }

  // POST /api/ai/permissions — parse natural language permissions
  if (action === 'permissions') {
    try {
      const { input } = req.body;
      if (!input) return res.status(400).json({ error: 'Eingabe erforderlich' });

      // Get user's friends
      const friends = await pool.query(
        `SELECT u.id, u.name FROM friends f
         JOIN users u ON u.id = CASE WHEN f.user_id = $1 THEN f.friend_id ELSE f.user_id END
         WHERE (f.user_id = $1 OR f.friend_id = $1) AND f.status = 'accepted'`,
        [user.id]
      );

      const friendNames = friends.rows.map((f) => f.name);
      const parsed = await parsePermissionsWithAI(input, friendNames);

      // Resolve names to user IDs
      const resolvedVisibleTo = [];
      const resolvedEditableBy = [];

      if (parsed.visible_to) {
        for (const name of parsed.visible_to) {
          const match = friends.rows.find((f) =>
            f.name.toLowerCase().includes(name.toLowerCase())
          );
          if (match) resolvedVisibleTo.push({ id: match.id, name: match.name });
        }
      }

      if (Array.isArray(parsed.editable_by)) {
        for (const name of parsed.editable_by) {
          const match = friends.rows.find((f) =>
            f.name.toLowerCase().includes(name.toLowerCase())
          );
          if (match) resolvedEditableBy.push({ id: match.id, name: match.name });
        }
      }

      // Handle exclusions
      let excluded = [];
      if (parsed.excluded) {
        for (const name of parsed.excluded) {
          const match = friends.rows.find((f) =>
            f.name.toLowerCase().includes(name.toLowerCase())
          );
          if (match) excluded.push({ id: match.id, name: match.name });
        }
      }

      return res.json({
        parsed: {
          ...parsed,
          resolved_visible_to: resolvedVisibleTo,
          resolved_editable_by: parsed.editable_by === 'all' ? 'all' : resolvedEditableBy,
          resolved_excluded: excluded,
        },
      });
    } catch (err) {
      console.error('AI permissions error:', err);
      return res.status(500).json({ error: 'KI-Berechtigungsanalyse fehlgeschlagen' });
    }
  }

  // POST /api/ai/spending-parse — Freitext zu Einnahme/Ausgabe
  if (action === 'spending-parse') {
    try {
      const { input } = req.body || {};
      if (!String(input || '').trim()) {
        return res.status(400).json({ error: 'Eingabe ist erforderlich' });
      }
      const parsed = await parseSpendingWithAI(input);
      return res.json({ parsed });
    } catch (err) {
      console.error('AI spending-parse error:', err);
      return res.status(500).json({ error: 'KI-Analyse fehlgeschlagen' });
    }
  }

  // POST /api/ai/note-checklist
  if (action === 'note-checklist') {
    try {
      const { input } = req.body || {};
      if (!String(input || '').trim()) {
        return res.status(400).json({ error: 'Eingabe ist erforderlich' });
      }

      const parsed = await parseChecklistWithAI(input);

      const intro = parsed?.intro ? String(parsed.intro).trim() : null;
      const items = Array.isArray(parsed?.items)
        ? parsed.items
            .map((entry) => ({
              text: String(entry?.text || '').trim(),
              checked: entry?.checked === true,
            }))
            .filter((entry) => entry.text.length > 0)
            .slice(0, 20)
        : [];

      const checklist_markdown = items.map((entry) => `- [${entry.checked ? 'x' : ' '}] ${entry.text}`).join('\n');

      return res.json({
        parsed: {
          intro,
          items,
          checklist_markdown,
          confidence: Number(parsed?.confidence) || 0.5,
        },
      });
    } catch (err) {
      console.error('AI note-checklist error:', err);
      return res.status(500).json({ error: 'KI-Checklist-Analyse fehlgeschlagen' });
    }
  }

  // POST /api/ai/note-summarize — 2-4 Bulletpoints aus einer Notiz.
  if (action === 'note-summarize') {
    try {
      const { input } = req.body || {};
      if (!String(input || '').trim()) {
        return res.status(400).json({ error: 'Eingabe ist erforderlich' });
      }
      const result = await summarizeNoteWithAI(input);
      return res.json({ result });
    } catch (err) {
      console.error('AI note-summarize error:', err);
      return res.status(500).json({ error: 'KI-Zusammenfassung fehlgeschlagen' });
    }
  }

  // POST /api/ai/note-rewrite — Inhalt ueberarbeiten (style: cleanup|short|formal|casual).
  if (action === 'note-rewrite') {
    try {
      const { input, style } = req.body || {};
      if (!String(input || '').trim()) {
        return res.status(400).json({ error: 'Eingabe ist erforderlich' });
      }
      const allowed = ['cleanup', 'short', 'formal', 'casual'];
      const safeStyle = allowed.includes(style) ? style : 'cleanup';
      const result = await rewriteNoteWithAI(input, safeStyle);
      return res.json({ result, style: safeStyle });
    } catch (err) {
      console.error('AI note-rewrite error:', err);
      return res.status(500).json({ error: 'KI-Rewrite fehlgeschlagen' });
    }
  }

  // POST /api/ai/note-tags — Tag-Vorschlaege.
  if (action === 'note-tags') {
    try {
      const { input } = req.body || {};
      if (!String(input || '').trim()) {
        return res.status(400).json({ error: 'Eingabe ist erforderlich' });
      }
      const result = await suggestNoteTagsWithAI(input);
      return res.json({ result });
    } catch (err) {
      console.error('AI note-tags error:', err);
      return res.status(500).json({ error: 'KI-Tag-Vorschläge fehlgeschlagen' });
    }
  }

  // POST /api/ai/parse-and-create
  if (action === 'parse-and-create') {
    try {
      const {
        input,
        visibility: reqVisibility,
        permissions: reqPermissions,
        type: typeHint,
        groupContext,
        reminder_at_override,
      } = req.body;
      const tz = safeTimeZone(req.body?.tz);
      if (!input) {
        return res.status(400).json({ error: 'Eingabe ist erforderlich' });
      }

      // Plan-Gate: KI-Anfragen-Kontingent (Free: 5/Monat). Diese Aktion ist
      // der eigentliche Erstell-Schritt -> hier wird verbraucht (nicht in /smart).
      const pacPlanId = await getUserPlan(pool, user.id);
      const pacUsage = await consumeAiCall(pool, user.id, pacPlanId);
      if (!pacUsage.ok) {
        return paymentRequired(res, {
          feature: 'aiCalls',
          message: `Dein KI-Kontingent ist aufgebraucht (${pacUsage.limit}/Monat im Free-Plan). Upgrade auf Pro für mehr KI-Anfragen.`,
        });
      }

      // Enrich input with type hint so AI correctly classifies
      let enrichedInput = input;
      if (typeHint === 'aufgabe') enrichedInput = `Aufgabe (task): ${input}`;
      else if (typeHint === 'termin') enrichedInput = `Termin (event) mit fester Uhrzeit: ${input}`;
      else if (typeHint === 'erinnerung') enrichedInput = `Erinnerung – bitte hasReminder auf true setzen: ${input}`;

      const categories = await pool.query(
        'SELECT id, name FROM categories WHERE user_id = $1',
        [user.id]
      );

      // Häufige Orte des Nutzers, damit die KI bekannte Orte wiedererkennt.
      let knownLocations = [];
      try {
        const locRes = await pool.query(
          `SELECT location, COUNT(*) AS n FROM tasks
             WHERE user_id = $1 AND location IS NOT NULL AND location <> ''
             GROUP BY location ORDER BY n DESC LIMIT 20`,
          [user.id]
        );
        knownLocations = locRes.rows.map(r => r.location);
      } catch (e) { /* locations optional */ }

      // Get user's groups for recognition
      const groupsRes = await pool.query(
        `SELECT g.id, g.name, g.color, g.image_url FROM groups g JOIN group_members gm ON gm.group_id = g.id WHERE gm.user_id = $1`,
        [user.id]
      );
      const groupNames = groupsRes.rows.map(g => g.name);

      const parsed = await parseTaskWithAI(enrichedInput, {
        groupNames,
        groupContext,
        categoryNames: categories.rows.map((c) => c.name),
        knownLocations,
        habits: await loadUserHabits(pool, user.id),
        tz,
      });
      if (!parsed || !parsed.title) {
        return res.status(400).json({ error: 'Aufgabe konnte nicht erkannt werden' });
      }

      // Plan-Gate: Wiederkehrende Aufgaben sind ein bezahltes Feature.
      // Für Free-User die von der KI erkannte Wiederholung verwerfen, statt
      // den Erstell-Vorgang komplett abzubrechen.
      if (!canUseFeature(pacPlanId, 'recurringTasks')) {
        parsed.recurrence_rule = null;
        parsed.recurrence_interval = null;
        parsed.recurrence_end = null;
      }

      // Reminder flow must never create events. It should always create a task
      // with a notification timestamp chosen by the user when provided.
      if (typeHint === 'erinnerung') {
        parsed.type = 'task';
        parsed.hasReminder = true;
        if (reminder_at_override) {
          const overridden = new Date(reminder_at_override);
          if (!isNaN(overridden.getTime())) {
            parsed.reminder_at = overridden.toISOString();
            if (!parsed.date) parsed.date = nowInZone(tz).date;
          }
        }
      }

      // Chat-created entries should always be visible in calendar: if no date,
      // assign today for this chat flow.
      if (groupContext && !parsed.date) {
        parsed.date = nowInZone(tz).date;
        parsed.auto_assigned_date = true;
      }

      // Map AI category name to category_id (exakt, sonst fuzzy)
      let categoryId = null;
      if (parsed.category) {
        const wanted = parsed.category.toLowerCase().trim();
        const match = categories.rows.find((c) => c.name.toLowerCase() === wanted)
          || categories.rows.find((c) => {
            const n = c.name.toLowerCase();
            return n.includes(wanted) || wanted.includes(n);
          });
        if (match) categoryId = match.id;
      }

      // Determine visibility and permissions
      let finalVisibility = reqVisibility || 'private';
      let permissions = reqPermissions || [];
      let sharedWithNames = [];

      // If AI detected share_with names, auto-resolve to friends
      if (parsed.share_with && Array.isArray(parsed.share_with) && parsed.share_with.length > 0) {
        const friends = await pool.query(
          `SELECT u.id, u.name FROM friends f
           JOIN users u ON u.id = CASE WHEN f.user_id = $1 THEN f.friend_id ELSE f.user_id END
           WHERE (f.user_id = $1 OR f.friend_id = $1) AND f.status = 'accepted'`,
          [user.id]
        );

        const resolvedPerms = [];
        for (const name of parsed.share_with) {
          const friend = friends.rows.find(
            (f) => f.name.toLowerCase().includes(name.toLowerCase()) ||
                   name.toLowerCase().includes(f.name.split(' ')[0].toLowerCase())
          );
          if (friend) {
            resolvedPerms.push({ user_id: friend.id, can_view: true, can_edit: true });
            sharedWithNames.push(friend.name);
          }
        }

        if (resolvedPerms.length > 0) {
          finalVisibility = 'selected_users';
          permissions = resolvedPerms;
        } else {
          // Names given but no matching friends found
          parsed.share_error = `Kein Freund gefunden für: ${parsed.share_with.join(', ')}. Füge sie zuerst als Freund hinzu!`;
        }
      }

      const maxOrder = await pool.query(
        'SELECT COALESCE(MAX(sort_order), 0) + 1 as next_order FROM tasks WHERE user_id = $1',
        [user.id]
      );

      const recurrenceRule = parsed.recurrence_rule || null;
      const recurrenceInterval = Math.max(1, Number(parsed.recurrence_interval) || 1);
      // Wenn keine Enddatum für Wiederholung angegeben: Standard 5 Jahre
      let recurrenceEnd = parsed.recurrence_end || null;
      if (recurrenceRule && !recurrenceEnd && parsed.date) {
        const defaultEnd = new Date(parsed.date + 'T00:00:00');
        defaultEnd.setFullYear(defaultEnd.getFullYear() + 5);
        recurrenceEnd = defaultEnd.toISOString().split('T')[0];
      }
      const extraDates = buildRecurringDates(parsed.date || null, recurrenceRule, recurrenceInterval, recurrenceEnd);

      let spanDays = 0;
      if (parsed.date && parsed.date_end) {
        const start = toDateOnly(parsed.date);
        const end = toDateOnly(parsed.date_end);
        if (start && end) {
          spanDays = Math.max(0, Math.round((end - start) / 86400000));
        }
      }

      const taskType = (typeHint === 'erinnerung') ? 'task' : (parsed.type === 'event' ? 'event' : 'task');

      const conflictInfo = taskType === 'event'
        ? await detectConflictWithSuggestion(pool, user.id, parsed)
        : null;

      // Compute reminder_at from AI response or from date+time when hasReminder
      let reminderAt = null;
      // KI liefert Ortszeit ohne Zone -> in UTC umrechnen (Server laeuft in UTC).
      if (parsed.reminder_at) {
        reminderAt = aiLocalTimestampToUtcIso(parsed.reminder_at, tz);
      }
      if (!reminderAt && parsed.hasReminder && parsed.date) {
        reminderAt = zonedToUtcIso(parsed.date, parsed.time || '09:00', tz);
      }
      // Abstand Erinnerung -> Termin fuer die Folgetermine einer Serie merken.
      const reminderLocal = (() => {
        const m = String(parsed.reminder_at || '').match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
        if (m && parsed.date) {
          const diff = Math.round((Date.parse(`${m[1]}T00:00:00Z`) - Date.parse(`${parsed.date}T00:00:00Z`)) / 86400000);
          return { dayOffset: diff, time: m[2] };
        }
        return { dayOffset: 0, time: parsed.time || '09:00' };
      })();

      const result = await pool.query(
        `INSERT INTO tasks (user_id, title, description, date, date_end, time, time_end, priority, category_id, reminder_at, sort_order, visibility,
         recurrence_rule, recurrence_interval, recurrence_end, type, location)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
         RETURNING *`,
        [user.id, parsed.title, parsed.description || null, parsed.date || null,
         parsed.date_end || null, parsed.time || null, parsed.time_end || null,
         parsed.priority || 'medium', categoryId,
         reminderAt, maxOrder.rows[0].next_order, finalVisibility,
         recurrenceRule, recurrenceInterval, recurrenceEnd, taskType, parsed.location || null]
      );

      const firstTask = result.rows[0];
      const createdTasks = [firstTask];
      const taskIds = [firstTask.id];

      for (let i = 0; i < extraDates.length; i++) {
        const occurrenceDate = extraDates[i];
        const occurrenceDateEnd = spanDays > 0 ? shiftDate(occurrenceDate, spanDays) : null;

        const ins = await pool.query(
          `INSERT INTO tasks (user_id, title, description, date, date_end, time, time_end, priority, category_id, reminder_at, sort_order, visibility,
           recurrence_rule, recurrence_interval, recurrence_end, recurrence_parent_id, type, location)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
           RETURNING *`,
          [user.id, parsed.title, parsed.description || null, occurrenceDate,
           occurrenceDateEnd, parsed.time || null, parsed.time_end || null,
           parsed.priority || 'medium', categoryId,
           reminderAt ? zonedToUtcIso(addDays(occurrenceDate, reminderLocal.dayOffset), reminderLocal.time, tz) : null,
           maxOrder.rows[0].next_order + i + 1, finalVisibility,
           recurrenceRule, recurrenceInterval, recurrenceEnd, firstTask.id, taskType, parsed.location || null]
        );

        createdTasks.push(ins.rows[0]);
        taskIds.push(ins.rows[0].id);
      }

      // Set permissions
      if (permissions && Array.isArray(permissions) && permissions.length > 0) {
        for (const currentTaskId of taskIds) {
          for (const perm of permissions) {
            if (!perm.user_id) continue;
            await pool.query(
              `INSERT INTO task_permissions (task_id, user_id, can_view, can_edit)
               VALUES ($1, $2, $3, $4)
               ON CONFLICT (task_id, user_id) DO UPDATE SET can_view = $3, can_edit = $4`,
              [currentTaskId, perm.user_id, perm.can_view !== false, perm.can_edit === true]
            );
          }
        }
      }

      // Auto-link to group if AI recognized a group name
      let groupInfo = null;
      if (parsed.group_name) {
        const matchedGroup = groupsRes.rows.find(
          (g) => g.name.toLowerCase() === parsed.group_name.toLowerCase()
            || g.name.toLowerCase().includes(parsed.group_name.toLowerCase())
            || parsed.group_name.toLowerCase().includes(g.name.toLowerCase())
        );
        if (matchedGroup) {
          for (const currentTaskId of taskIds) {
            await pool.query(
              `INSERT INTO group_tasks (group_id, task_id, created_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
              [matchedGroup.id, currentTaskId, user.id]
            );
          }
          groupInfo = {
            id: matchedGroup.id,
            name: matchedGroup.name,
            color: matchedGroup.color || null,
            image_url: matchedGroup.image_url || null,
          };
        }
      }

      return res.status(201).json({
        task: firstTask,
        created_tasks: createdTasks,
        created_count: createdTasks.length,
        parsed,
        shared_with: sharedWithNames,
        group: groupInfo,
        conflict_info: conflictInfo,
      });
    } catch (err) {
      console.error('AI parse-and-create error:', err);
      return res.status(500).json({ error: 'KI-Erstellung fehlgeschlagen' });
    }
  }

  // POST /api/ai/smart – Unified smart action (create, delete, move, update)
  if (action === 'smart') {
    try {
      const { input } = req.body;
      const tz = safeTimeZone(req.body?.tz);
      if (!input) return res.status(400).json({ error: 'Eingabe ist erforderlich' });

      const collabEnabled = await hasColumn(pool, 'tasks', 'visibility');

      // Fetch user's tasks for matching
      let userTasks = [];
      if (collabEnabled) {
        const taskResult = await pool.query(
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
             JOIN group_members gm ON gm.group_id = gt.group_id
             WHERE gm.user_id = $1
           ),
           task_ids AS (
             SELECT DISTINCT id FROM visible_ids
           )
           SELECT t.id, t.title, t.date, t.date_end, t.time, t.time_end, t.priority, t.completed, t.category_id,
                  t.recurrence_parent_id, t.recurrence_rule,
                  CASE
                    WHEN t.user_id = $1 THEN true
                    ELSE EXISTS (
                      SELECT 1 FROM task_permissions tp
                      WHERE tp.task_id = t.id AND tp.user_id = $1 AND tp.can_edit = true
                    )
                  END AS can_edit
           FROM task_ids ids
           JOIN tasks t ON t.id = ids.id
           WHERE t.completed = false
           ORDER BY t.date DESC NULLS LAST
           LIMIT 150`,
          [user.id]
        );
        userTasks = taskResult.rows;
      } else {
        const taskResult = await pool.query(
          `SELECT id, title, date, date_end, time, time_end, priority, completed, category_id, recurrence_parent_id, recurrence_rule,
                  true AS can_edit
           FROM tasks WHERE user_id = $1 AND completed = false
           ORDER BY date DESC NULLS LAST LIMIT 150`,
          [user.id]
        );
        userTasks = taskResult.rows;
      }

      const intent = await classifyIntentWithAI(input, userTasks.map(t => ({
        title: t.title,
        date: normalizeDateString(t.date),
        date_end: normalizeDateString(t.date_end),
        time: t.time ? String(t.time).slice(0, 5) : null,
        recurring: !!(t.recurrence_rule || t.recurrence_parent_id),
      })), { tz });

      // "Urlaub um 2 Tage verlaengern" sicher erkennen, auch wenn die KI es als
      // neuen Eintrag deuten wuerde.
      const extendDaysFromText = detectExtendDays(input);
      if (extendDaysFromText != null && ['create', 'move'].includes(intent.intent)) {
        if (!intent.task_title) {
          const lower = input.toLowerCase();
          const hit = userTasks
            .filter((t) => t.title && t.title.length >= 3 && lower.includes(t.title.toLowerCase()))
            .sort((a, b) => b.title.length - a.title.length)[0];
          if (hit) intent.task_title = hit.title;
        }
        if (intent.task_title) {
          intent.intent = 'update';
          intent.scope = 'single';
        }
      }

      // Sicherheitsnetz: Eine Frage darf nie als neue Aufgabe angelegt werden
      // (sonst entsteht ein Eintrag "Wann war der Zahnarzt?").
      if (intent.intent === 'create' && looksLikeQuestion(input)) {
        intent.intent = 'query';
        if (!intent.search_terms || intent.search_terms.length === 0) intent.search_terms = guessSearchTerms(input);
      }
      // Fragt jemand nach einem Eintrag, ohne dass die KI Stichwoerter geliefert hat, selbst raten.
      if (intent.intent === 'query' && (!intent.search_terms || intent.search_terms.length === 0)) {
        const guessed = guessSearchTerms(input);
        if (guessed.length > 0) intent.search_terms = guessed;
      }

      // === CREATE → delegate to parse-and-create logic ===
      // Hier NICHT abrechnen: das Kontingent wird im /parse-and-create-Schritt
      // verbraucht, damit ein einzelnes Erstellen nicht doppelt zaehlt.
      if (intent.intent === 'create') {
        return res.json({ intent: 'create', redirect: true });
      }

      // Plan-Gate: Alle anderen Assistenten-Intents (query/delete/move/update/attach)
      // sind eine echte KI-Anfrage und zaehlen je 1 gegen das Monatskontingent.
      const smartPlanId = await getUserPlan(pool, user.id);
      const smartUsage = await consumeAiCall(pool, user.id, smartPlanId);
      if (!smartUsage.ok) {
        return paymentRequired(res, {
          feature: 'aiCalls',
          message: `Dein KI-Kontingent ist aufgebraucht (${smartUsage.limit}/Monat im Free-Plan). Upgrade auf Pro für mehr KI-Anfragen.`,
        });
      }

      // === QUERY → answer free time / capacity question ===
      if (intent.intent === 'query') {
        const zoneNow = nowInZone(tz);
        const today = zoneNow.date;
        const end = addDays(today, 13);

        // Die naechsten 14 Tage (offen) fuer Frei-Zeit-Fragen und "was steht an".
        const upcoming = await fetchTasksForQuery(pool, user.id, collabEnabled, { from: today, to: end, completed: false, limit: 120 });
        const calDays = [];
        for (let i = 0; i < 14; i++) {
          const dateStr = addDays(today, i);
          calDays.push({
            date: dateStr,
            dayName: DAY_NAMES[new Date(`${dateStr}T00:00:00Z`).getUTCDay()],
            tasks: upcoming
              .filter((t) => t.date <= dateStr && (t.date_end || t.date) >= dateStr)
              .map((t) => ({ title: t.title, time: t.time, time_end: t.time_end })),
          });
        }

        // Gezielte Suche ("Wann war der Zahnarzt?"): letzte Treffer vor heute + naechste ab heute.
        const terms = Array.isArray(intent.search_terms) ? intent.search_terms : null;
        let matches = null;
        if (terms && terms.length > 0) {
          const [past, next] = await Promise.all([
            fetchTasksForQuery(pool, user.id, collabEnabled, { to: addDays(today, -1), terms, order: 'desc', limit: 20 }),
            fetchTasksForQuery(pool, user.id, collabEnabled, { from: today, terms, order: 'asc', limit: 20 }),
          ]);
          matches = { past, upcoming: next };
        }

        // Nichts gefunden (Tippfehler, anderes Wort)? Dann Eintraege rund um heute
        // mitgeben, damit die KI selbst einen passenden Titel erkennt.
        let nearby = null;
        if (!matches || (matches.past.length === 0 && matches.upcoming.length === 0)) {
          nearby = await fetchTasksForQuery(pool, user.id, collabEnabled, { from: addDays(today, -60), to: addDays(today, 180), limit: 120 });
        }

        // Zeitraum aus der Frage ("letzte Woche", "im Maerz"), hoechstens ein Jahr.
        let range = null;
        if (intent.date_from && intent.date_to && intent.date_from <= intent.date_to) {
          const to = intent.date_to > addDays(intent.date_from, 366) ? addDays(intent.date_from, 366) : intent.date_to;
          const items = await fetchTasksForQuery(pool, user.id, collabEnabled, { from: intent.date_from, to, terms, limit: 80 });
          range = { from: intent.date_from, to, items };
        }

        const answer = await answerCalendarQueryWithAI(input, {
          today,
          todayName: zoneNow.weekday,
          nowTime: zoneNow.time,
          days: calDays,
          matches,
          range,
          nearby,
          terms: terms || [],
        });

        return res.json({ intent: 'query', answer });
      }

      // Find matching task by fuzzy title
      let matchedTask = null;
      if (intent.task_title) {
        const search = intent.task_title.toLowerCase();

        // If scope=single and target_date provided: prefer matching by title + exact date
        if (intent.scope === 'single' && intent.target_date) {
          matchedTask = userTasks.find(t =>
            normalizeDateString(t.date) <= intent.target_date
            && (normalizeDateString(t.date_end) || normalizeDateString(t.date)) >= intent.target_date && (
              t.title.toLowerCase() === search ||
              t.title.toLowerCase().includes(search) ||
              search.includes(t.title.toLowerCase())
            )
          );
        }

        // Fallback: match by title only
        if (!matchedTask) {
          const exact = userTasks.filter(t => t.title.toLowerCase() === search);
          const partial = exact.length > 0 ? exact : userTasks.filter(t => t.title.toLowerCase().includes(search));
          const candidates = partial.length > 0 ? partial : userTasks.filter(t => search.includes(t.title.toLowerCase()));
          matchedTask = pickBestTaskMatch(candidates, input, nowInZone(tz).date);
        }
      }

      const permissionDeniedResponse = (intentName, task, actionVerb) => ({
        intent: intentName,
        success: false,
        permission_denied: true,
        task: task ? { id: task.id, title: task.title } : null,
        message: buildPermissionDeniedMessage(task?.title || intent.task_title || 'diese Aufgabe', actionVerb),
      });

      // === DELETE ===
      if (intent.intent === 'delete') {
        if (!matchedTask) {
          return res.json({
            intent: 'delete',
            success: false,
            message: `Aufgabe "${intent.task_title}" nicht gefunden. Hast du den Namen richtig geschrieben?`,
          });
        }

        if (!matchedTask.can_edit) {
          return res.json(permissionDeniedResponse('delete', matchedTask, 'löschen'));
        }

        // Delete the task and all recurring children
        await pool.query('DELETE FROM tasks WHERE id = $1 OR recurrence_parent_id = $1', [matchedTask.id]);

        return res.json({
          intent: 'delete',
          success: true,
          deleted_task: { id: matchedTask.id, title: matchedTask.title },
          message: `"${matchedTask.title}" wurde gelöscht`,
        });
      }

      // === MOVE ===
      if (intent.intent === 'move') {
        if (!matchedTask) {
          return res.json({
            intent: 'move',
            success: false,
            message: `Aufgabe "${intent.task_title}" nicht gefunden.`,
          });
        }

        if (!matchedTask.can_edit) {
          return res.json(permissionDeniedResponse('move', matchedTask, 'verschieben'));
        }

        const updates = {};
        if (intent.new_date) updates.date = intent.new_date;
        if (intent.new_time) updates.time = intent.new_time;

        if (Object.keys(updates).length === 0) {
          return res.json({
            intent: 'move',
            success: false,
            message: 'Kein neues Datum oder neue Uhrzeit erkannt. Wohin soll verschoben werden?',
          });
        }

        // Update reminder_at if task has one
        const { rows: [fullTask] } = await pool.query('SELECT reminder_at FROM tasks WHERE id = $1', [matchedTask.id]);
        if (fullTask?.reminder_at) {
          const newDate = updates.date || matchedTask.date;
          const newTime = updates.time || matchedTask.time || '09:00';
          const newDateStr = newDate instanceof Date ? formatDateOnly(toDateOnly(newDate)) : String(newDate || '').slice(0, 10);
          const nextReminder = newDateStr ? zonedToUtcIso(newDateStr, String(newTime).slice(0, 5), tz) : null;
          if (nextReminder) updates.reminder_at = nextReminder;
        }

        const setClauses = Object.keys(updates).map((k, i) => `${k} = $${i + 2}`);
        const values = Object.values(updates);

        // scope=all → update all occurrences (parent + children)
        if (intent.scope === 'all') {
          const parentId = matchedTask.recurrence_parent_id || matchedTask.id;

          if (collabEnabled) {
            const permissionScope = await pool.query(
              `SELECT COUNT(*)::int AS total_count,
                      COUNT(*) FILTER (
                        WHERE t.user_id = $2
                          OR EXISTS (
                            SELECT 1 FROM task_permissions tp
                            WHERE tp.task_id = t.id AND tp.user_id = $2 AND tp.can_edit = true
                          )
                      )::int AS editable_count
               FROM tasks t
               WHERE t.id = $1 OR t.recurrence_parent_id = $1`,
              [parentId, user.id]
            );
            const scopeRow = permissionScope.rows[0] || { total_count: 0, editable_count: 0 };
            if (scopeRow.total_count > 0 && scopeRow.editable_count < scopeRow.total_count) {
              return res.json(permissionDeniedResponse('move', matchedTask, 'alle Wiederholungen verschieben'));
            }
          }

          await pool.query(
            `UPDATE tasks SET ${setClauses.join(', ')}, updated_at = NOW() WHERE (id = $1 OR recurrence_parent_id = $1)`,
            [parentId, ...values]
          );
          const updatedCount = await pool.query(
            'SELECT COUNT(*) FROM tasks WHERE id = $1 OR recurrence_parent_id = $1',
            [parentId]
          );
          return res.json({
            intent: 'move',
            success: true,
            task: { id: matchedTask.id, title: matchedTask.title, ...updates },
            scope: 'all',
            updated_count: parseInt(updatedCount.rows[0].count),
            message: `Alle Termine "${matchedTask.title}" aktualisiert${updates.date ? ` auf ${updates.date}` : ''}${updates.time ? ` um ${updates.time}` : ''}`,
          });
        }

        // scope=single (default) → nur diesen einen Termin
        await pool.query(
          `UPDATE tasks SET ${setClauses.join(', ')}, updated_at = NOW() WHERE id = $1`,
          [matchedTask.id, ...values]
        );

        return res.json({
          intent: 'move',
          success: true,
          task: { id: matchedTask.id, title: matchedTask.title, ...updates },
          scope: 'single',
          message: `"${matchedTask.title}" verschoben${updates.date ? ` auf ${updates.date}` : ''}${updates.time ? ` um ${updates.time}` : ''}`,
        });
      }

      // === UPDATE ===
      if (intent.intent === 'update') {
        if (!matchedTask) {
          return res.json({
            intent: 'update',
            success: false,
            message: `Aufgabe "${intent.task_title}" nicht gefunden.`,
          });
        }

        if (!matchedTask.can_edit) {
          return res.json(permissionDeniedResponse('update', matchedTask, 'ändern'));
        }

        const allowed = ['title', 'description', 'priority', 'date', 'time', 'time_end', 'date_end', 'recurrence_rule', 'recurrence_interval', 'recurrence_end'];
        const updates = {};
        if (intent.updates && typeof intent.updates === 'object') {
          for (const [k, v] of Object.entries(intent.updates)) {
            if (allowed.includes(k) && v != null) updates[k] = v;
          }
        }

        // Wiederholung nur, wenn der Satz sie wirklich verlangt (die KI hat sonst
        // z.B. aus "Urlaub im Januar verlaengern" eine jaehrliche Serie gemacht).
        if (!RECURRENCE_WORDS.test(input.toLowerCase())) {
          delete updates.recurrence_rule;
          delete updates.recurrence_interval;
          delete updates.recurrence_end;
        }

        // Verlaengern/Verkuerzen und Beginn verschieben werden hier berechnet, nicht von der KI.
        const rawExtend = extendDaysFromText != null ? extendDaysFromText : Number(intent.updates?.extend_days);
        const rawShift = Number(intent.updates?.start_shift_days);
        const curStart = normalizeDateString(matchedTask.date);
        const curEnd = normalizeDateString(matchedTask.date_end) || curStart;
        if (curStart && Number.isInteger(rawExtend) && rawExtend !== 0 && Math.abs(rawExtend) <= 366) {
          const newEnd = addDays(curEnd, rawExtend);
          if (newEnd < curStart) {
            return res.json({ intent: 'update', success: false, message: `So stark kann "${matchedTask.title}" nicht gekürzt werden.` });
          }
          delete updates.date;
          updates.date_end = newEnd === curStart ? null : newEnd;
        }
        if (curStart && Number.isInteger(rawShift) && rawShift !== 0 && Math.abs(rawShift) <= 366) {
          const newStart = addDays(curStart, rawShift);
          const end = updates.date_end !== undefined ? (updates.date_end || curStart) : curEnd;
          if (newStart > end) {
            return res.json({ intent: 'update', success: false, message: 'Der Beginn kann nicht nach dem Ende liegen.' });
          }
          updates.date = newStart;
          if (updates.date_end === undefined && normalizeDateString(matchedTask.date_end)) updates.date_end = curEnd;
        }
        if (updates.date_end && (updates.date || curStart) && updates.date_end <= (updates.date || curStart)) {
          updates.date_end = null;
        }
        const changesDates = 'date' in updates || 'date_end' in updates;

        // Plan-Gate: Free darf bestehende Tasks nicht nachtraeglich wiederkehrend machen.
        if (!canUseFeature(smartPlanId, 'recurringTasks')) {
          delete updates.recurrence_rule;
          delete updates.recurrence_interval;
          delete updates.recurrence_end;
        }

        const hasUpdates = Object.keys(updates).length > 0;
        if (!hasUpdates) {
          return res.json({
            intent: 'update',
            success: false,
            message: 'Keine Änderungen erkannt.',
          });
        }

        const setClauses = Object.keys(updates).map((k, i) => `${k} = $${i + 2}`);
        const values = Object.values(updates);

        // === SPECIAL: Nachträglich wiederkehrend machen ===
        // Wenn recurrence_rule gesetzt wird und der Task noch KEINE Kinder hat → Folge-Einträge erstellen
        if (updates.recurrence_rule && matchedTask.date) {
          // Task hatte vorher keine Wiederholung → recurrence_parent_id ist null
          const hasChildren = await pool.query(
            'SELECT COUNT(*) FROM tasks WHERE recurrence_parent_id = $1',
            [matchedTask.id]
          );
          const childCount = parseInt(hasChildren.rows[0].count);

          // Update den bestehenden Task (wird Parent)
          await pool.query(
            `UPDATE tasks SET ${setClauses.join(', ')}, updated_at = NOW() WHERE id = $1`,
            [matchedTask.id, ...values]
          );

          // Nur neue Kinder erstellen wenn noch keine existieren
          if (childCount === 0) {
            const rule = updates.recurrence_rule;
            const interval = Math.max(1, Number(updates.recurrence_interval) || 1);
            // Enddatum: toDateOnly() damit Date-Objekte von PostgreSQL korrekt verarbeitet werden
            const baseDate = toDateOnly(matchedTask.date);
            if (!baseDate) {
              return res.json({ intent: 'update', success: false, message: 'Termindatum ungültig.' });
            }
            const endFallback = new Date(baseDate.getTime());
            endFallback.setFullYear(endFallback.getFullYear() + 5);
            const recEnd = updates.recurrence_end || formatDateOnly(endFallback);
            const startDateStr = formatDateOnly(baseDate);

            const extraDates = buildRecurringDates(startDateStr, rule, interval, recEnd);
            let createdCount = 0;

            for (let i = 0; i < extraDates.length; i++) {
              const oDate = extraDates[i];
              await pool.query(
                `INSERT INTO tasks (user_id, title, description, date, date_end, time, time_end, priority, category_id, sort_order, visibility,
                 recurrence_rule, recurrence_interval, recurrence_end, recurrence_parent_id, type, location)
                 SELECT user_id, title, description, $2::date,
                        CASE WHEN date_end IS NOT NULL AND date IS NOT NULL THEN $2::date + (date_end - date) END,
                        time, time_end, priority, category_id, sort_order + $3, visibility,
                        $4, $5, $6, $1, type, location FROM tasks WHERE id = $1`,
                [matchedTask.id, oDate, i + 1, rule, interval, recEnd]
              );
              createdCount++;
            }

            return res.json({
              intent: 'update',
              success: true,
              task: { id: matchedTask.id, title: matchedTask.title, ...updates },
              scope: 'all',
              updated_count: createdCount + 1,
              message: `"${matchedTask.title}" ist jetzt wiederkehrend (${rule}) – ${createdCount + 1} Termine insgesamt`,
            });
          }
        }

        // scope=all → update all occurrences (parent + children).
        // Absolute Datumsaenderungen gelten immer nur fuer den einen Eintrag.
        if (intent.scope === 'all' && !changesDates) {
          const parentId = matchedTask.recurrence_parent_id || matchedTask.id;

          if (collabEnabled) {
            const permissionScope = await pool.query(
              `SELECT COUNT(*)::int AS total_count,
                      COUNT(*) FILTER (
                        WHERE t.user_id = $2
                          OR EXISTS (
                            SELECT 1 FROM task_permissions tp
                            WHERE tp.task_id = t.id AND tp.user_id = $2 AND tp.can_edit = true
                          )
                      )::int AS editable_count
               FROM tasks t
               WHERE t.id = $1 OR t.recurrence_parent_id = $1`,
              [parentId, user.id]
            );
            const scopeRow = permissionScope.rows[0] || { total_count: 0, editable_count: 0 };
            if (scopeRow.total_count > 0 && scopeRow.editable_count < scopeRow.total_count) {
              return res.json(permissionDeniedResponse('update', matchedTask, 'alle Wiederholungen ändern'));
            }
          }

          await pool.query(
            `UPDATE tasks SET ${setClauses.join(', ')}, updated_at = NOW() WHERE (id = $1 OR recurrence_parent_id = $1)`,
            [parentId, ...values]
          );
          const updatedCount = await pool.query(
            'SELECT COUNT(*) FROM tasks WHERE id = $1 OR recurrence_parent_id = $1',
            [parentId]
          );
          return res.json({
            intent: 'update',
            success: true,
            task: { id: matchedTask.id, title: matchedTask.title, ...updates },
            scope: 'all',
            updated_count: parseInt(updatedCount.rows[0].count),
            message: `Alle Termine "${matchedTask.title}" wurden aktualisiert`,
          });
        }

        // scope=single (default) → nur diesen einen Termin
        await pool.query(
          `UPDATE tasks SET ${setClauses.join(', ')}, updated_at = NOW() WHERE id = $1`,
          [matchedTask.id, ...values]
        );

        const finalStart = updates.date || curStart;
        const finalEnd = 'date_end' in updates ? updates.date_end : normalizeDateString(matchedTask.date_end);
        const message = changesDates && finalStart
          ? (finalEnd
            ? `"${matchedTask.title}" geht jetzt vom ${formatDateDe(finalStart)} bis ${formatDateDe(finalEnd)}`
            : `"${matchedTask.title}" ist jetzt am ${formatDateDe(finalStart)}`)
          : `"${matchedTask.title}" wurde aktualisiert`;
        return res.json({
          intent: 'update',
          success: true,
          task: { id: matchedTask.id, title: matchedTask.title, ...updates },
          scope: 'single',
          message,
        });
      }

      // === ATTACH ===
      if (intent.intent === 'attach') {
        if (!matchedTask) {
          return res.json({
            intent: 'attach',
            success: false,
            message: `Aufgabe "${intent.task_title}" nicht gefunden.`,
          });
        }

        if (!matchedTask.can_edit) {
          return res.json(permissionDeniedResponse('attach', matchedTask, 'Dateien anhängen'));
        }

        return res.json({
          intent: 'attach',
          success: true,
          task: { id: matchedTask.id, title: matchedTask.title },
          message: `Wähle eine Datei für "${matchedTask.title}"`,
        });
      }

      // Fallback
      return res.json({ intent: 'create', redirect: true });

    } catch (err) {
      console.error('AI smart error:', err);
      const providerError = getAiProviderErrorResponse(err);
      if (providerError) return res.status(providerError.status).json({ error: providerError.error });
      return res.status(500).json({ error: 'KI-Aktion fehlgeschlagen' });
    }
  }

  return res.status(404).json({ error: 'Route nicht gefunden' });
};
