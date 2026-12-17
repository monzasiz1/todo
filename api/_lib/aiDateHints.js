// Fester (nicht-KI) Erkenner fuer deutsche Datums- und Uhrzeitangaben.
// Kleine Sprachmodelle verrechnen sich bei Wochentagen, "halb 3" oder
// "Freitag naechste Woche". Was hier sicher erkannt wird, bekommt die KI als
// verbindlichen Hinweis und wird nach der KI-Antwort durchgesetzt.

const { addDays } = require('./aiTime');

const LB = '(?<![\\p{L}\\d])';
const RB = '(?![\\p{L}\\d])';

const WEEKDAYS = {
  sonntag: 0, montag: 1, dienstag: 2, mittwoch: 3, donnerstag: 4, freitag: 5, samstag: 6, sonnabend: 6,
  'mo.': 1, 'di.': 2, 'mi.': 3, 'do.': 4, 'fr.': 5, 'sa.': 6,
};
const WD_RE = '(sonntag|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonnabend|mo\\.|di\\.|mi\\.|do\\.|fr\\.|sa\\.)';

const MONTH_WORDS = [
  ['januar', 'jan', 'jänner'], ['februar', 'feb'], ['märz', 'maerz', 'mär', 'mrz'], ['april', 'apr'], ['mai'],
  ['juni', 'jun'], ['juli', 'jul'], ['august', 'aug'], ['september', 'sept', 'sep'], ['oktober', 'okt'],
  ['november', 'nov'], ['dezember', 'dez'],
];
const MONTH_LOOKUP = {};
MONTH_WORDS.forEach((words, i) => words.forEach((w) => { MONTH_LOOKUP[w] = i + 1; }));
const MONTH_RE = `(${Object.keys(MONTH_LOOKUP).sort((a, b) => b.length - a.length).join('|')})\\.?`;

const NUM_WORDS = {
  ein: 1, eins: 1, eine: 1, einen: 1, einem: 1, einer: 1, zwei: 2, drei: 3, vier: 4, 'fünf': 5, fuenf: 5,
  sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10, elf: 11, 'zwölf': 12, zwoelf: 12,
};
const NUM_RE = `(\\d{1,2}|${Object.keys(NUM_WORDS).sort((a, b) => b.length - a.length).join('|')})`;
// Fuer Uhrzeiten ohne "ein/eine/einen" ("eine Uhr kaufen" ist keine Uhrzeit).
const HOUR_RE = `(\\d{1,2}|${Object.keys(NUM_WORDS).filter((w) => !/^ein(e[nmr]?)?$/.test(w)).sort((a, b) => b.length - a.length).join('|')})`;

const UNIT_AFTER = '(?!\\s*(?:min|minute|minuten|std|stunde|stunden|h' + RB + '|tag|tage|tagen|woche|wochen|monat|monate|jahr|jahre|euro|eur|€|%|prozent|leute|personen|mal|stück|kg|km|liter|l' + RB + '|cm|m' + RB + '|x' + RB + '|\\.\\d))';

const SPECIAL_DAYS = [
  [/heiligabend|heilig abend/, 12, 24],
  [/silvester/, 12, 31],
  [/neujahr/, 1, 1],
  [/valentinstag/, 2, 14],
  [/halloween/, 10, 31],
  [/nikolaus(?:tag)?/, 12, 6],
  [/tag der deutschen einheit/, 10, 3],
  [/(?:1\.|erste[rnm]?) weihnachtstag/, 12, 25],
  [/(?:2\.|zweite[rnm]?) weihnachtstag/, 12, 26],
];

function num(v) {
  if (v == null) return null;
  const s = String(v).toLowerCase();
  if (/^\d+$/.test(s)) return Number(s);
  return NUM_WORDS[s] ?? null;
}

function pad(n) { return String(n).padStart(2, '0'); }

function validDate(y, m, d) {
  if (!y || !m || !d || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const s = `${y}-${pad(m)}-${pad(d)}`;
  const t = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === s ? s : null;
}

function weekdayOf(dateStr) {
  return new Date(`${dateStr}T00:00:00Z`).getUTCDay();
}

function lastDayOfMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function addMonths(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const total = (m - 1) + n;
  const ny = y + Math.floor(total / 12);
  const nm = ((total % 12) + 12) % 12 + 1;
  return validDate(ny, nm, Math.min(d, lastDayOfMonth(ny, nm)));
}

function toMinutes(t) {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

function fromMinutes(min) {
  return `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
}

// Naechster Tag mit Wochentag wd strikt nach `from`.
function nextWeekday(from, wd) {
  const diff = ((wd - weekdayOf(from)) + 7) % 7 || 7;
  return addDays(from, diff);
}

function mondayOf(dateStr) {
  return addDays(dateStr, -((weekdayOf(dateStr) + 6) % 7));
}

function parseYear(v) {
  if (!v) return null;
  const n = Number(v);
  return v.length === 2 ? 2000 + n : n;
}

/**
 * Erkennt Datum/Uhrzeit in einem deutschen Satz.
 * @param {string} input
 * @param {{today: string, nowTime: string}} ctx  Ortszeit des Nutzers
 */
function extractDateTimeHints(input, ctx) {
  const today = ctx.today;
  const nowTime = ctx.nowTime || '12:00';
  const original = String(input || '').slice(0, 1000);
  let s = original.toLowerCase().replace(/[–—]/g, '-').replace(/\s+/g, ' ');
  const base = s;
  const mentionsPast = /gestern|vorgestern|letzte[nmrs]?(?![\p{L}])|vergangen|(?<![\p{L}])war(?![\p{L}])/u.test(s);

  const dates = [];   // { date, end?, soft?, label, start, stop }
  const times = [];   // { h, min, end?, fixed, label }
  const spans = [];
  let durationMin = null;
  let relativeTime = null;

  // Treffer im Arbeitsstring ausblenden, damit spaetere Muster sie nicht noch einmal finden.
  const mask = (start, len) => {
    s = s.slice(0, start) + ' '.repeat(len) + s.slice(start + len);
    spans.push([start, start + len]);
  };
  const each = (pattern, fn) => {
    const re = new RegExp(pattern, 'gu');
    const found = [...s.matchAll(re)];
    for (const m of found) {
      const consumed = fn(m);
      if (consumed !== false) mask(m.index, m[0].length);
    }
  };

  const rollYear = (y, m, d, hasYear) => {
    let date = validDate(y, m, d);
    if (!date) return null;
    if (!hasYear && !mentionsPast) {
      while (date < today) {
        y += 1;
        date = validDate(y, m, d) || validDate(y, m, Math.min(d, lastDayOfMonth(y, m)));
      }
    }
    return date;
  };
  const curYear = Number(today.slice(0, 4));
  const addDate = (m, date, extra = {}) => {
    if (date) dates.push({ date, start: m.index, stop: m.index + m[0].length, label: m[0].trim(), ...extra });
  };

  // ── 1. Datumsangaben ──────────────────────────────────────────────
  each(`${LB}(\\d{4})-(\\d{2})-(\\d{2})${RB}`, (m) => addDate(m, validDate(+m[1], +m[2], +m[3])));

  // "3.-10. August", "vom 3. bis 10. aug 2027"
  each(`${LB}(\\d{1,2})\\.?\\s*(?:-|bis(?:\\s+zum)?|bis\\s+einschließlich)\\s*(\\d{1,2})\\.?\\s*${MONTH_RE}(?:\\s*(\\d{4}))?${RB}`, (m) => {
    const mon = MONTH_LOOKUP[m[3]];
    const y = parseYear(m[4]) || curYear;
    const start = rollYear(y, mon, +m[1], !!m[4]);
    if (!start) return false;
    let end = validDate(Number(start.slice(0, 4)), mon, +m[2]);
    if (end && end < start) end = null;
    addDate(m, start, { end });
  });

  // "20.4.-24.4.", "28.12.-3.1.2027"
  each(`(?<![\\d.])(\\d{1,2})\\.(\\d{1,2})\\.(\\d{4}|\\d{2}(?!\\d))?\\s*(?:-|bis(?:\\s+zum)?|bis\\s+einschließlich)\\s*(\\d{1,2})\\.(\\d{1,2})\\.?(\\d{4}|\\d{2}(?!\\d))?(?![\\d])`, (m) => {
    const y1 = parseYear(m[3]) || parseYear(m[6]) || curYear;
    const start = rollYear(y1, +m[2], +m[1], !!(m[3] || m[6]));
    if (!start) return false;
    let end = validDate(Number(start.slice(0, 4)), +m[5], +m[4]);
    if (end && end < start) end = validDate(Number(start.slice(0, 4)) + 1, +m[5], +m[4]);
    addDate(m, start, { end });
  });

  // "20.-24.4."
  each(`(?<![\\d.])(\\d{1,2})\\.\\s*(?:-|bis(?:\\s+zum)?|bis\\s+einschließlich)\\s*(\\d{1,2})\\.(\\d{1,2})\\.?(\\d{4}|\\d{2}(?!\\d))?(?![\\d])`, (m) => {
    const y = parseYear(m[4]) || curYear;
    const start = rollYear(y, +m[3], +m[1], !!m[4]);
    if (!start) return false;
    const end = validDate(Number(start.slice(0, 4)), +m[3], +m[2]);
    addDate(m, start, { end: end && end > start ? end : null });
  });

  // "5. März", "5 märz 2027"
  each(`${LB}(\\d{1,2})\\.?\\s*${MONTH_RE}(?:\\s*(\\d{4}))?${RB}`, (m) => {
    const date = rollYear(parseYear(m[3]) || curYear, MONTH_LOOKUP[m[2]], +m[1], !!m[3]);
    if (!date) return false;
    addDate(m, date);
  });

  // "5.3.", "05.03.2027", "5.3.27"
  each(`(?<![\\d.:])(\\d{1,2})\\.(\\d{1,2})\\.(\\d{4}|\\d{2}(?![\\d:.]))?(?![\\d:])`, (m) => {
    const date = rollYear(parseYear(m[3]) || curYear, +m[2], +m[1], !!m[3]);
    if (!date) return false;
    addDate(m, date);
  });

  // "5.3" ohne Schlusspunkt: nur einstelliger Monat oder mit "am/den/ab/bis" davor (sonst evtl. Uhrzeit).
  each(`(?<![\\d.:])((?:am|den|ab|bis|zum)\\s+)?(\\d{1,2})\\.(\\d{1,2})(?![\\d.:])(?!\\s*uhr)`, (m) => {
    const mon = +m[3];
    if (mon > 12 || (!m[1] && m[3].length > 1)) return false;
    const date = rollYear(curYear, mon, +m[2], false);
    if (!date) return false;
    addDate(m, date);
  });

  // Feste Tage
  for (const [re, mon, day] of SPECIAL_DAYS) {
    each(`${LB}${re.source}${RB}`, (m) => addDate(m, rollYear(curYear, mon, day, false)));
  }

  // "am 5.", "den 12." (Tag im aktuellen bzw. naechsten Monat)
  each(`${LB}(?:am|den|zum|ab dem|bis zum|(?<!\\d\\s?(?:uhr\\s)?)bis)\\s+(\\d{1,2})\\.(?!\\s*\\d)(?!\\s*(?:mal|klasse|stock|platz|geburtstag))`, (m) => {
    const d = +m[1];
    const [y, mon] = today.split('-').map(Number);
    let date = validDate(y, mon, d);
    if (!date || date < today) {
      const nm = addMonths(`${y}-${pad(mon)}-01`, 1);
      date = validDate(Number(nm.slice(0, 4)), Number(nm.slice(5, 7)), d);
    }
    if (!date) return false;
    addDate(m, date);
  });

  // Monatsanfang/-ende
  each(`${LB}(?:monatsende|ende (?:des|dieses|diesen) monats?|ende (?:des )?monat)${RB}`, (m) => {
    const [y, mon] = today.split('-').map(Number);
    addDate(m, validDate(y, mon, lastDayOfMonth(y, mon)));
  });
  each(`${LB}(?:anfang|beginn) (?:des )?(?:nächsten|naechsten|kommenden) monats?${RB}`, (m) => {
    addDate(m, addMonths(`${today.slice(0, 7)}-01`, 1));
  });
  each(`${LB}ende (?:des )?(?:nächsten|naechsten|kommenden) monats?${RB}`, (m) => {
    const first = addMonths(`${today.slice(0, 7)}-01`, 1);
    const [y, mon] = first.split('-').map(Number);
    addDate(m, validDate(y, mon, lastDayOfMonth(y, mon)));
  });

  // "in 3 Tagen", "in einer Woche", "in 2 Monaten"
  each(`${LB}in\\s+${NUM_RE}\\s+(tag|tagen|woche|wochen|monat|monaten)${RB}`, (m) => {
    const n = num(m[1]);
    if (!n) return false;
    const unit = m[2];
    let date;
    if (unit.startsWith('tag')) date = addDays(today, n);
    else if (unit.startsWith('woche')) date = addDays(today, 7 * n);
    else date = addMonths(today, n);
    addDate(m, date);
  });

  // "in 2 Stunden", "in 30 Minuten" -> Startzeit relativ zu jetzt
  each(`${LB}in\\s+(\\d{1,3}(?:[.,]5)?|${NUM_RE.slice(1, -1)}|einer halben|einer viertel|anderthalb|eineinhalb)\\s+(stunden?|std\\.?|minuten|min)${RB}`, (m) => {
    const raw = m[1];
    let n = /halben/.test(raw) ? 0.5 : /viertel/.test(raw) ? 0.25 : /anderthalb|eineinhalb/.test(raw) ? 1.5
      : Number(String(raw).replace(',', '.')) || num(raw);
    if (!n) return false;
    const minutes = /^min/.test(m[2]) ? n : n * 60;
    let total = toMinutes(nowTime) + Math.round(minutes);
    total = Math.ceil(total / 5) * 5;
    const dayShift = Math.floor(total / 1440);
    relativeTime = fromMinutes(total % 1440);
    addDate(m, addDays(today, dayShift));
  });

  // Relative Tage
  each(`${LB}(?:heute|heut)\\s+(?:morgen|früh|frueh)${RB}`, (m) => { addDate(m, today); times.push({ daypart: 'morgens' }); });
  each(`${LB}(?:übermorgen|uebermorgen|ubermorgen)${RB}`, (m) => addDate(m, addDays(today, 2)));
  each(`${LB}vorgestern${RB}`, (m) => addDate(m, addDays(today, -2)));
  each(`${LB}gestern${RB}`, (m) => addDate(m, addDays(today, -1)));
  each(`${LB}(?:heute|heut|heute abend|heute nacht)${RB}`, (m) => addDate(m, today));
  // "morgen" als Tag – nicht "am Morgen", "jeden Morgen", "guten Morgen"
  each(`(?<!(?:^|[^\\p{L}])(?:am|jeden|den|guten|zum|einen|dem|der|vom)\\s)${LB}(?:morgen|morgn)(?![\\p{L}\\d])(?!s)`, (m) => addDate(m, addDays(today, 1)));

  // Wochentage mit Wochenbezug: "nächste Woche Freitag", "Freitag nächste Woche"
  const weekOffset = (w) => (/^(übernächste|uebernaechste|ubernachste)/.test(w) ? 2 : /^(nächste|naechste|nachste|kommende)/.test(w) ? 1 : 0);
  each(`${LB}(übernächste|uebernaechste|nächste|naechste|nachste|kommende|diese)n?\\s+woche\\s+(?:am\\s+)?${WD_RE}s?${RB}`, (m) => {
    const wd = WEEKDAYS[m[2]];
    const monday = addDays(mondayOf(today), 7 * weekOffset(m[1]));
    addDate(m, addDays(monday, (wd + 6) % 7));
  });
  each(`${LB}${WD_RE}s?\\s+(?:in\\s+der\\s+)?(übernächste|uebernaechste|nächste|naechste|nachste|kommende|diese)n?\\s+woche${RB}`, (m) => {
    const wd = WEEKDAYS[m[1]];
    const monday = addDays(mondayOf(today), 7 * weekOffset(m[2]));
    addDate(m, addDays(monday, (wd + 6) % 7));
  });
  // Einzelner Wochentag, optional mit "nächsten", "kommenden", "diesen", "übernächsten", "jeden"
  each(`${LB}(?:(übernächste[nmrs]?|uebernaechste[nmrs]?|nächste[nmrs]?|naechste[nmrs]?|kommende[nmrs]?|diese[nmrs]?|jede[nmrs]?|am|ab)\\s+)?${WD_RE}(s?)(?![\\p{L}\\d])`, (m) => {
    const wd = WEEKDAYS[m[2]];
    const mod = m[1] || '';
    let date;
    if (/^(übernächste|uebernaechste)/.test(mod)) {
      date = addDays(nextWeekday(today, wd), 7);
    } else if (/^diese/.test(mod)) {
      date = addDays(mondayOf(today), (wd + 6) % 7);
      if (date < today) date = nextWeekday(today, wd);
    } else {
      date = nextWeekday(today, wd);
    }
    addDate(m, date);
  });

  // Unsichere Angaben: nur als Hinweis an die KI
  each(`${LB}(?:am |übers |ueber?s |dieses |kommendes )?wochenende${RB}`, (m) => {
    const wd = weekdayOf(today);
    const sat = wd === 6 ? today : addDays(today, (6 - wd + 7) % 7 || 7);
    addDate(m, sat, { soft: true, end: addDays(sat, 1) });
  });
  each(`${LB}(?:nächste|naechste|kommende)n? woche${RB}`, (m) => {
    addDate(m, addDays(mondayOf(today), 7), { soft: true });
  });

  // ── 2. Uhrzeiten ──────────────────────────────────────────────────
  const daypartMatch = s.match(/(?<![\p{L}])(morgens|früh|frueh|vormittags?|mittags?|nachmittags?|abends?|nachts?)(?![\p{L}])/u);
  let daypart = daypartMatch ? daypartMatch[1] : null;
  for (const t of times) if (t.daypart) daypart = daypart || t.daypart;
  times.length = 0;

  const addTime = (h, min, extra = {}) => {
    if (h == null || h > 24 || min > 59) return false;
    times.push({ h: h % 24, min, ...extra });
    return true;
  };

  // Zeitraum: "von 14 bis 16 Uhr", "14:00-15:30", "9 - 12 Uhr"
  each(`${LB}(von\\s+)?(\\d{1,2})(?:[:.](\\d{2}))?\\s*(uhr\\s*)?(?:-|bis)\\s*(\\d{1,2})(?:[:.](\\d{2}))?\\s*(uhr|h(?![\\p{L}]))?${UNIT_AFTER}`, (m) => {
    const hasMinutes = m[3] != null || m[6] != null;
    if (!m[1] && !m[4] && !m[7] && !hasMinutes) return false;
    const h1 = +m[2], h2 = +m[5];
    if (h1 > 24 || h2 > 24) return false;
    return addTime(h1, +(m[3] || 0), { end: { h: h2, min: +(m[6] || 0) }, fixed: m[2].length === 2 && m[2].startsWith('0') });
  });

  // "halb 3", "viertel nach 8", "viertel vor 9", "dreiviertel 9"
  each(`${LB}halb\\s+${HOUR_RE}${RB}`, (m) => { const h = num(m[1]); return h ? addTime((h + 23) % 24, 30) : false; });
  each(`${LB}viertel\\s+nach\\s+${HOUR_RE}${RB}`, (m) => { const h = num(m[1]); return h != null ? addTime(h, 15) : false; });
  each(`${LB}(?:viertel\\s+vor|dreiviertel)\\s+${HOUR_RE}${RB}`, (m) => { const h = num(m[1]); return h ? addTime((h + 23) % 24, 45) : false; });

  // "14:30", "14.30 Uhr", "um 9.15"
  each(`(um\\s+)?(?<![\\d.:])(\\d{1,2}):(\\d{2})(?![\\d:])\\s*(uhr)?`, (m) => addTime(+m[2], +m[3], { fixed: +m[2] >= 13 || m[2].startsWith('0') }));
  each(`(um\\s+)?(?<![\\d.:])(\\d{1,2})\\.(\\d{2})(?![\\d.])\\s*(uhr)?`, (m) => {
    if (!m[1] && !m[4] && +m[3] <= 12) return false;
    return addTime(+m[2], +m[3], { fixed: +m[2] >= 13 || m[2].startsWith('0') });
  });

  // "18 Uhr", "acht uhr"
  each(`${LB}${HOUR_RE}\\s*uhr${RB}`, (m) => {
    const h = num(m[1]);
    return h != null ? addTime(h, 0, { fixed: /^\d{2}$/.test(m[1]) && (+m[1] >= 13 || m[1].startsWith('0')) }) : false;
  });

  // "um 10"
  each(`${LB}(?:um|gegen|ab)\\s+${HOUR_RE}(?![\\d.,:\\p{L}])${UNIT_AFTER}`, (m) => {
    const h = num(m[1]);
    return h != null && h <= 24 ? addTime(h, 0, { fixed: /^\d{2}$/.test(m[1]) && +m[1] >= 13 }) : false;
  });

  // Nackte Zahl direkt nach einem Datum: "Zahnarzt morgen 10 bei Dr. Weber"
  if (times.length === 0) {
    for (const d of dates) {
      if (d.soft) continue;
      const rest = s.slice(d.stop);
      const m = rest.match(/^\s*,?\s*(\d{1,2})(?:[:.](\d{2}))?(?=\s*$|\s*[,;!-]|\s+(?:bei|beim|im|in|am|an|mit|für|fuer|zum|zur|und|bis|@|treffen|termin)(?![\p{L}]))/u);
      if (m && +m[1] <= 23) {
        addTime(+m[1], +(m[2] || 0), { fixed: +m[1] >= 13 });
        break;
      }
    }
  }

  // Dauer: "2 Stunden", "1,5 h", "45 Minuten", "eine halbe Stunde" – nicht "15 min vorher"
  const durRe = new RegExp(`${LB}(\\d{1,3}(?:[.,]\\d)?|${NUM_RE.slice(1, -1)}|eine halbe|einer halben|halbe|anderthalb|eineinhalb)\\s*(stunden?|std\\.?|h|minuten|min)${RB}(?!\\s*(?:vorher|davor|früher|frueher|zuvor|vor(?![\\p{L}])|bevor|später|spaeter|nach(?![\\p{L}])))`, 'u');
  const dm = s.match(durRe);
  if (dm) {
    const raw = dm[1];
    const n = /halbe/.test(raw) ? 0.5 : /anderthalb|eineinhalb/.test(raw) ? 1.5
      : Number(String(raw).replace(',', '.')) || num(raw);
    if (n) durationMin = Math.round(/^min/.test(dm[2]) ? n : n * 60);
  }

  // ── 3. Zusammenfassen ─────────────────────────────────────────────
  const hard = dates.filter((d) => !d.soft);
  const soft = dates.filter((d) => d.soft);
  const uniq = [...new Set(hard.map((d) => d.date))];
  const result = {
    date: null,
    date_end: null,
    time: null,
    time_end: null,
    timeAmbiguous: false,
    timeBase: null,
    daypart,
    durationMin,
    allDates: hard.map((d) => ({ date: d.date, end: d.end || null, label: d.label })),
    softDates: soft.map((d) => ({ date: d.date, end: d.end || null, label: d.label })),
    multipleDates: uniq.length > 1,
    multipleTimes: false,
  };

  if (uniq.length === 1) {
    result.date = uniq[0];
    const withEnd = hard.find((d) => d.end);
    if (withEnd && withEnd.end > uniq[0]) result.date_end = withEnd.end;
  } else if (uniq.length === 2 && hard.length === 2) {
    // "Montag bis Mittwoch", "vom 20.4. bis zum 24.4."
    const [a, b] = [...hard].sort((x, y) => x.start - y.start);
    const between = base.slice(a.stop, b.start);
    if (/^\s*(?:-|bis(?: zum| einschließlich)?)\s*$/.test(between) && b.date > a.date) {
      result.date = a.date;
      result.date_end = b.date;
    }
  }

  if (relativeTime) {
    result.time = relativeTime;
  } else if (times.length > 0) {
    const distinct = [...new Set(times.map((t) => `${t.h}:${t.min}`))];
    if (distinct.length > 1) {
      result.multipleTimes = true;
    } else {
      const t = times[0];
      let h = t.h;
      const dp = daypart || '';
      let ambiguous = false;
      if (!t.fixed && h < 12) {
        if (/abend|nachmittag/.test(dp)) h += 12;
        else if (/^nacht/.test(dp) && h >= 7) h += 12;
        else if (/^mittag/.test(dp) && h <= 4) h += 12;
        // 1–5 Uhr ohne Tageszeit ist praktisch immer nachmittags gemeint.
        else if (!/morgens|früh|frueh|vormittag/.test(dp) && h >= 1 && h <= 5) h += 12;
        else if (!/morgens|früh|frueh|vormittag/.test(dp) && h >= 6) ambiguous = true;
      }
      result.timeBase = fromMinutes(h * 60 + t.min);
      result.timeAmbiguous = ambiguous;
      // Standard ohne Tageszeit: 1–6 Uhr -> Nachmittag
      if (ambiguous && h <= 6) h += 12;
      result.time = fromMinutes(h * 60 + t.min);
      if (t.end) {
        let eh = t.end.h;
        const startMin = h * 60 + t.min;
        let endMin = eh * 60 + t.end.min;
        if (endMin <= startMin && eh < 12 && (eh + 12) * 60 + t.end.min > startMin) endMin += 12 * 60;
        if (endMin > startMin && endMin < 24 * 60) result.time_end = fromMinutes(endMin);
      }
    }
  }

  if (result.time && !result.time_end && durationMin && durationMin > 0) {
    const end = toMinutes(result.time) + durationMin;
    if (end < 24 * 60) result.time_end = fromMinutes(end);
  }

  return result;
}

// Text-Block fuer den Prompt.
function describeHints(h) {
  const lines = [];
  if (h.date) lines.push(`- Datum: ${h.date}${h.date_end ? ` bis ${h.date_end}` : ''} (sicher erkannt – genau so übernehmen)`);
  else if (h.multipleDates) lines.push(`- Mehrere Daten erkannt: ${h.allDates.map((d) => `„${d.label}“ = ${d.date}`).join(', ')}. Entscheide, welches der Termin ist (ein anderes kann z. B. die Erinnerung sein).`);
  if (!h.date && !h.multipleDates && h.softDates.length > 0) {
    lines.push(`- Unsicher: ${h.softDates.map((d) => `„${d.label}“ ≈ ${d.date}${d.end ? `–${d.end}` : ''}`).join(', ')}`);
  }
  if (h.time && h.timeAmbiguous) {
    lines.push(`- Uhrzeit: ${h.timeBase} oder ${h.time} – vormittags oder nachmittags nach Kontext wählen (Standard ${h.time}).`);
  } else if (h.time) {
    lines.push(`- Uhrzeit: ${h.time} (sicher erkannt – genau so übernehmen)`);
  } else if (h.multipleTimes) {
    lines.push('- Mehrere Uhrzeiten im Satz: eine ist der Beginn, eine evtl. die Erinnerung – nach Kontext zuordnen.');
  }
  if (h.time_end) lines.push(`- Ende: ${h.time_end}`);
  else if (h.durationMin) lines.push(`- Dauer: ${h.durationMin} Minuten`);
  return lines.join('\n');
}

// Nach der KI: sicher Erkanntes durchsetzen und Folgefelder mitziehen.
function applyDateHints(out, h) {
  if (!h) return out;
  const before = { date: out.date, time: out.time };

  if (h.date) {
    out.date = h.date;
    if (h.date_end) out.date_end = h.date_end;
    else if (out.date_end && out.date_end <= out.date) out.date_end = null;
  }

  if (h.time) {
    let target = h.time;
    if (h.timeAmbiguous && out.time) {
      // KI darf zwischen vormittags und nachmittags entscheiden.
      const alt = h.timeBase;
      if (out.time === alt || out.time === h.time) target = out.time;
    }
    if (out.time !== target) {
      const oldDur = out.time && out.time_end ? toMinutes(out.time_end) - toMinutes(out.time) : null;
      out.time = target;
      if (!h.time_end && oldDur && oldDur > 0) {
        const end = toMinutes(target) + oldDur;
        out.time_end = end < 24 * 60 ? fromMinutes(end) : null;
      }
    }
    if (h.time_end) {
      out.time_end = toMinutes(h.time_end) > toMinutes(out.time) ? h.time_end : out.time_end;
    }
    if (out.time_end && toMinutes(out.time_end) <= toMinutes(out.time) && !out.date_end) out.time_end = null;
    out.all_day = false;
  } else if (!out.time_end && out.time && h.durationMin) {
    const end = toMinutes(out.time) + h.durationMin;
    if (end < 24 * 60) out.time_end = fromMinutes(end);
  }

  // Erinnerung um dieselbe Verschiebung mitziehen.
  const changed = before.date !== out.date || before.time !== out.time;
  if (changed && out.reminder_at) {
    if (before.date) {
      const oldStart = Date.parse(`${before.date}T${before.time || out.time || '09:00'}:00Z`);
      const newStart = Date.parse(`${out.date}T${out.time || before.time || '09:00'}:00Z`);
      const rem = Date.parse(`${out.reminder_at.slice(0, 16)}:00Z`);
      if (!Number.isNaN(oldStart) && !Number.isNaN(newStart) && !Number.isNaN(rem)) {
        out.reminder_at = `${new Date(rem + (newStart - oldStart)).toISOString().slice(0, 16)}:00`;
      }
    } else if (out.date) {
      const t = out.time || '09:00';
      const base = Date.parse(`${out.date}T${t}:00Z`) - (out.type === 'event' && out.time ? 30 * 60000 : 0);
      out.reminder_at = `${new Date(base).toISOString().slice(0, 16)}:00`;
    }
  }
  return out;
}

module.exports = { extractDateTimeHints, describeHints, applyDateHints };
