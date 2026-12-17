// Zeit-Helfer fuer die KI: Vercel laeuft in UTC, Nutzer aber in ihrer
// Ortszeit (Standard Europe/Berlin). Ohne diese Helfer war "morgen" zwischen
// 0 und 1 Uhr falsch und KI-Erinnerungen kamen 1-2 Stunden zu spaet.

const DEFAULT_TZ = 'Europe/Berlin';
const DAY_NAMES = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const MONTH_NAMES = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

function safeTimeZone(tz) {
  if (!tz || typeof tz !== 'string' || tz.length > 64) return DEFAULT_TZ;
  try {
    new Intl.DateTimeFormat('de-DE', { timeZone: tz }).format(new Date());
    return tz;
  } catch {
    return DEFAULT_TZ;
  }
}

function zonedParts(date, tz) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  });
  const p = {};
  for (const { type, value } of fmt.formatToParts(date)) p[type] = value;
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}`,
    seconds: Number(p.second),
  };
}

// Datum-String (YYYY-MM-DD) um n Tage verschieben, unabhaengig von Zeitzonen.
function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function weekdayIndex(dateStr) {
  return new Date(`${dateStr}T00:00:00Z`).getUTCDay();
}

function formatGerman(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return `${DAY_NAMES[weekdayIndex(dateStr)]}, ${d}. ${MONTH_NAMES[m - 1]} ${y}`;
}

// "Jetzt" in der Zeitzone des Nutzers.
function nowInZone(tz = DEFAULT_TZ) {
  const zone = safeTimeZone(tz);
  const parts = zonedParts(new Date(), zone);
  return {
    tz: zone,
    date: parts.date,
    time: parts.time,
    weekday: DAY_NAMES[weekdayIndex(parts.date)],
  };
}

// Lokale Wanduhrzeit (Datum + HH:MM in tz) -> UTC-ISO-String.
function zonedToUtcIso(dateStr, timeStr = '09:00', tz = DEFAULT_TZ) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return null;
  const zone = safeTimeZone(tz);
  const t = /^\d{1,2}:\d{2}/.test(String(timeStr || '')) ? String(timeStr).slice(0, 5).padStart(5, '0') : '09:00';
  const asUtc = new Date(`${dateStr}T${t}:00Z`);
  if (Number.isNaN(asUtc.getTime())) return null;
  // Offset der Zone zu diesem Zeitpunkt bestimmen und abziehen (zweimal fuer DST-Grenzen).
  let guess = asUtc.getTime();
  for (let i = 0; i < 2; i++) {
    const p = zonedParts(new Date(guess), zone);
    const shownAsUtc = new Date(`${p.date}T${p.time}:${String(p.seconds).padStart(2, '0')}Z`).getTime();
    guess -= shownAsUtc - asUtc.getTime();
  }
  return new Date(guess).toISOString();
}

// KI-Zeitstempel "YYYY-MM-DDTHH:MM(:SS)" ohne Zone als Ortszeit lesen.
// Hat er schon eine Zone (Z oder +01:00), bleibt er unveraendert.
function aiLocalTimestampToUtcIso(value, tz = DEFAULT_TZ) {
  if (!value) return null;
  const s = String(value).trim();
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:\d{2})/);
  if (!m) return null;
  return zonedToUtcIso(m[1], m[2], tz);
}

// Kalender-Tabelle fuer den Prompt: heute + die naechsten `days` Tage,
// damit die KI Wochentage nicht selbst ausrechnen muss.
function buildDateContext(tz = DEFAULT_TZ, days = 21) {
  const now = nowInZone(tz);
  const lines = [];
  for (let i = 0; i < days; i++) {
    const d = addDays(now.date, i);
    let label = '';
    if (i === 0) label = ' (heute)';
    else if (i === 1) label = ' (morgen)';
    else if (i === 2) label = ' (übermorgen)';
    lines.push(`- ${DAY_NAMES[weekdayIndex(d)]} ${d}${label}`);
  }
  // Wochengrenzen (Mo-So) fuer "diese/naechste/uebernaechste Woche".
  const wd = weekdayIndex(now.date);
  const thisMonday = addDays(now.date, -((wd + 6) % 7));
  return {
    now,
    tomorrow: addDays(now.date, 1),
    dayAfter: addDays(now.date, 2),
    thisWeek: [thisMonday, addDays(thisMonday, 6)],
    nextWeek: [addDays(thisMonday, 7), addDays(thisMonday, 13)],
    weekAfterNext: [addDays(thisMonday, 14), addDays(thisMonday, 20)],
    table: lines.join('\n'),
    pretty: formatGerman(now.date),
  };
}

module.exports = {
  DEFAULT_TZ,
  DAY_NAMES,
  safeTimeZone,
  addDays,
  nowInZone,
  zonedToUtcIso,
  aiLocalTimestampToUtcIso,
  buildDateContext,
};
