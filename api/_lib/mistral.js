const MISTRAL_API_URL = 'https://api.mistral.ai/v1/chat/completions';
const { buildDateContext, addDays } = require('./aiTime');
const { extractDateTimeHints, describeHints, applyDateHints } = require('./aiDateHints');

const DEFAULT_TASK_CATEGORIES = ['Arbeit', 'Persönlich', 'Gesundheit', 'Finanzen', 'Einkaufen', 'Haushalt', 'Bildung', 'Soziales'];
const VALID_PRIORITIES = new Set(['low', 'medium', 'high', 'urgent']);
const VALID_RECURRENCE = new Set(['daily', 'weekly', 'biweekly', 'monthly', 'yearly', 'weekdays']);

function cleanDate(v) {
  const s = String(v || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
}

function cleanTime(v) {
  const m = String(v || '').trim().match(/^(\d{1,2})(?:[:.](\d{2}))?(?::\d{2})?\s*(?:uhr|h)?$/i);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2] || 0);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function cleanText(v, max) {
  if (v == null) return null;
  const s = String(v).trim();
  if (!s || /^(null|none|keine?|-)$/i.test(s)) return null;
  return s.slice(0, max);
}

// Plausibilitaets-Checks nach der KI: kaputte Formate verwerfen statt
// falsche Termine anzulegen.
function sanitizeParsedTask(parsed, input, ctx) {
  const out = {
    type: parsed.type === 'event' ? 'event' : 'task',
    title: cleanText(parsed.title, 120) || String(input).trim().slice(0, 120),
    description: cleanText(parsed.description, 2000),
    location: cleanText(parsed.location, 200),
    date: cleanDate(parsed.date),
    date_end: cleanDate(parsed.date_end),
    time: cleanTime(parsed.time),
    time_end: cleanTime(parsed.time_end),
    category: cleanText(parsed.category, 60) || 'Persönlich',
    priority: VALID_PRIORITIES.has(parsed.priority) ? parsed.priority : 'medium',
    hasReminder: parsed.hasReminder === true || parsed.hasReminder === 'true',
    reminder_at: null,
    recurrence_rule: VALID_RECURRENCE.has(parsed.recurrence_rule) ? parsed.recurrence_rule : null,
    recurrence_interval: Math.min(Math.max(parseInt(parsed.recurrence_interval, 10) || 1, 1), 52),
    recurrence_end: cleanDate(parsed.recurrence_end),
    share_with: Array.isArray(parsed.share_with)
      ? parsed.share_with.map((n) => cleanText(n, 60)).filter(Boolean).slice(0, 20)
      : null,
    group_name: cleanText(parsed.group_name, 120),
    all_day: parsed.all_day === true,
    confidence: Math.min(Math.max(Number(parsed.confidence) || 0.8, 0), 1),
  };
  if (out.share_with && out.share_with.length === 0) out.share_with = null;

  // Personen sind kein Ort: "Melanie Altmayer teilen" wurde als Ort erkannt.
  if (out.location) {
    const loc = out.location.toLowerCase();
    const esc = loc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const shareVerb = new RegExp(`${esc}\\s+(?:teilen|freigeben|zeigen|schicken|senden|einladen)|(?:teilen|freigeben|zeigen|schicken|einladen)\\s+(?:mit|für|an)\\s+${esc}|(?:mit|für|an)\\s+${esc}\\s+(?:teilen|freigeben)`, 'i');
    const sameAsShare = (out.share_with || []).some((n) => {
      const name = n.toLowerCase();
      return loc === name || loc.includes(name) || name.includes(loc) || loc.split(/\s+/)[0] === name.split(/\s+/)[0];
    });
    if (shareVerb.test(String(input))) {
      if (!out.share_with) out.share_with = [out.location];
      out.location = null;
    } else if (sameAsShare) {
      out.location = null;
    }
  }

  // Kategorie nur aus der erlaubten Liste (sonst landeten Namen wie "Melanie" dort).
  if (Array.isArray(ctx.categories) && ctx.categories.length > 0) {
    const hit = ctx.categories.find((cat) => cat.toLowerCase() === out.category.toLowerCase());
    out.category = hit || (ctx.categories.includes('Persönlich') ? 'Persönlich' : ctx.categories[0]);
  }

  // Explizites Datum ohne Jahr, das die KI in die Vergangenheit gelegt hat
  // (z.B. "am 3.1." im Dezember) -> naechstes Jahr.
  const mentionsPast = /gestern|vorgestern|letzte[nmrs]?\b|vergangen|war\b/i.test(input);
  const hasYear = /\b(19|20)\d{2}\b/.test(input);
  if (out.date && !mentionsPast && !hasYear && out.date < ctx.addDays(ctx.today, -1)) {
    const shift = (d) => (d ? `${Number(d.slice(0, 4)) + 1}${d.slice(4)}` : d);
    while (out.date < ctx.addDays(ctx.today, -1)) {
      out.date = shift(out.date);
      out.date_end = shift(out.date_end);
    }
  }

  if (out.date_end && (!out.date || out.date_end <= out.date)) out.date_end = null;
  if (out.recurrence_end && out.date && out.recurrence_end < out.date) out.recurrence_end = null;
  if (!out.recurrence_rule) { out.recurrence_end = null; out.recurrence_interval = 1; }

  if (out.all_day) {
    out.time = null;
    out.time_end = null;
  } else if (!out.time) {
    out.time_end = null;
  } else if (out.time_end && out.time_end <= out.time && !out.date_end) {
    // Endzeit vor Startzeit am selben Tag ergibt keinen Sinn.
    out.time_end = null;
  }

  if (out.hasReminder || parsed.reminder_at) {
    const m = String(parsed.reminder_at || '').match(/^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}[:.]\d{2})/);
    const rDate = m ? cleanDate(m[1]) : null;
    const rTime = m ? cleanTime(m[2]) : null;
    if (rDate && rTime) {
      out.hasReminder = true;
      out.reminder_at = `${rDate}T${rTime}:00`;
    } else if (out.hasReminder && out.date) {
      out.reminder_at = `${out.date}T${out.time || '09:00'}:00`;
    }
  }

  // Titel nie leer und ohne Satzzeichen am Ende.
  out.title = out.title.replace(/[\s,.;:!-]+$/, '') || out.title;
  out.title = out.title.charAt(0).toUpperCase() + out.title.slice(1);
  return out;
}

async function parseTaskWithAI(input, options = {}) {
  const key = process.env.MISTRAL_API_KEY;
  if (!key) throw new Error('MISTRAL_API_KEY nicht konfiguriert');

  const {
    groupNames = [],
    groupContext = null,
    categoryNames = [],
    knownLocations = [],
    habits = [],
    tz,
  } = options;

  const dc = buildDateContext(tz, 21);
  const today = dc.now.date;
  // Fester Datums-/Uhrzeit-Erkenner: was er sicher findet, gilt (siehe applyDateHints).
  const hints = extractDateTimeHints(input, { today, nowTime: dc.now.time });
  const hintText = describeHints(hints);
  const exDate = (phrase) => extractDateTimeHints(phrase, { today, nowTime: dc.now.time }).date || '<Datum>';
  const habitLines = (habits || []).filter(Boolean).slice(0, 25);
  const userCategories = (categoryNames || []).filter(Boolean).slice(0, 40);
  const categoryList = userCategories.length > 0 ? userCategories : DEFAULT_TASK_CATEGORIES;
  const locations = (knownLocations || []).filter(Boolean).slice(0, 20);
  const year = today.slice(0, 4);

  const systemPrompt = `Du bist der Eingabe-Parser der App BeeQu. Der Nutzer tippt einen Satz (meist Deutsch, umgangssprachlich, oft mit Tippfehlern, manchmal Englisch). Du machst daraus GENAU EINE Aufgabe oder EINEN Termin als JSON.

═══ ZEIT-KONTEXT (verbindlich, nicht selbst rechnen) ═══
Jetzt: ${dc.pretty}, ${dc.now.time} Uhr (Zeitzone ${dc.now.tz})
Kalender ab heute:
${dc.table}
Diese Woche (Mo–So): ${dc.thisWeek[0]} bis ${dc.thisWeek[1]}
Nächste Woche: ${dc.nextWeek[0]} bis ${dc.nextWeek[1]}
Übernächste Woche: ${dc.weekAfterNext[0]} bis ${dc.weekAfterNext[1]}
${hintText ? `
═══ VOM SYSTEM IM SATZ ERKANNT ═══
${hintText}
Als „sicher erkannt“ markierte Werte NICHT ändern – sie wurden exakt berechnet.` : ''}
${habitLines.length > 0 ? `
═══ GEWOHNHEITEN DES NUTZERS (aus früheren Einträgen) ═══
${habitLines.map((l) => `- ${l}`).join('\n')}
Passt der Eintrag zu einer Gewohnheit (gleicher oder sehr ähnlicher Titel), übernimm Typ, Kategorie, Ort und Dauer von dort, wenn der Satz nichts anderes sagt. Uhrzeit und Datum NIE aus Gewohnheiten erfinden.` : ''}
${groupContext ? `
Gruppenkontext: Der Eintrag entsteht in der Gruppe "${groupContext.groupName}" mit ${groupContext.memberCount || '?'} Mitgliedern. Berücksichtige das (Ort, Dauer, Kategorie).` : ''}

═══ 1. AUFGABE ODER TERMIN ═══
- "event" (Termin): fester Zeitpunkt, an dem man irgendwo ist oder etwas stattfindet – Arzt, Friseur, Meeting, Call, Probe, Training, Party, Geburtstag, Konzert, Urlaub, Reise, Flug, Feier, Essen gehen, Treffen mit jemandem, Kurs, Vorlesung, Prüfung, Elternabend.
- "task" (Aufgabe): etwas, das man erledigen und abhaken muss – kaufen, bezahlen, überweisen, anrufen, schreiben, putzen, aufräumen, waschen, abholen, bringen, kündigen, beantragen, erledigen, vorbereiten, lernen, reparieren.
- Im Zweifel: Uhrzeit + Ort/Person → event. Tätigkeit ohne festen Ort → task. "erinnere mich ..." → task.

═══ 2. DATUM ═══
- Nimm Daten IMMER aus der Kalender-Tabelle oben.
- "heute", "morgen", "übermorgen" laut Tabelle. "heute Abend"/"heute Nacht" = heute.
- Wochentag allein ("Freitag", "am Freitag", "nächsten Freitag", "kommenden Freitag") = der NÄCHSTE Freitag NACH heute laut Tabelle (nie heute selbst, außer "heute").
- "diesen Freitag" = Freitag dieser Woche; liegt er schon zurück → nächster Freitag.
- "Freitag nächste Woche", "nächste Woche Freitag" = Freitag im Bereich "Nächste Woche". "übernächsten Freitag" = Freitag im Bereich "Übernächste Woche".
- "nächste Woche" ohne Tag: Aufgabe → Montag nächste Woche; mehrtägiges Event (Urlaub etc.) → Montag bis Freitag nächste Woche.
- "Wochenende"/"am Wochenende" = kommender Samstag (bei Events mit Dauer Sa–So).
- "in 3 Tagen" = heute + 3. "in einer Woche"/"in 2 Wochen" = heute + 7/14 Tage. "in einem Monat" = gleicher Tag nächsten Monat.
- "Monatsende"/"Ende des Monats" = letzter Tag des aktuellen Monats. "Anfang nächsten Monats" = der 1. des nächsten Monats.
- Konkrete Daten: "5.3.", "05.03.", "5. März", "am 5." (= 5. des aktuellen Monats, falls schon vorbei: nächster Monat). Ohne Jahresangabe: ${year}, liegt das Datum dann in der Vergangenheit → nächstes Jahr.
- Feste Tage: Heiligabend 24.12., 1. Weihnachtstag 25.12., Silvester 31.12., Neujahr 01.01., Valentinstag 14.02.
- DATUMSBEREICH: "vom 20. bis 24. April", "20.–24.4.", "Montag bis Mittwoch" → date = Start, date_end = Ende.
- Kein Datum erkennbar → date: null (nicht raten). Ausnahme: Uhrzeit ohne Datum → heute; liegt die Uhrzeit heute schon mehr als 1 Stunde zurück → morgen.

═══ 3. UHRZEIT ═══
- Format immer HH:MM (24 h). "18 Uhr" → 18:00, "14.30" → 14:30, "9" → 09:00.
- "halb 3" = 2:30 → am Tag 14:30. "viertel nach 8" = 08:15, "viertel vor 9" = 08:45, "dreiviertel 9" = 08:45.
- Ohne am/pm-Angabe: Stunden 1–6 bei Terminen → Nachmittag (13–18 Uhr), außer "früh", "morgens", "nachts". 7–11 → Vormittag, außer "abends". "8 Uhr abends" → 20:00.
- Tageszeit ohne Zahl: "morgens"/"früh" 08:00, "vormittags" 10:00, "mittags" 12:00, "nachmittags" 15:00, "abends" 19:00, "nachts" 22:00. ACHTUNG: "Morgen" (Tag) ≠ "morgens" (Tageszeit); "morgen früh" = morgen 08:00.
- ZEITRAUM: "von 14 bis 16 Uhr", "14–16 Uhr", "9-12" → time + time_end. "bis 18 Uhr" → time_end.
- DAUER: "2 Stunden", "1,5 h", "für 30 Minuten", "eine Stunde lang" → time_end = time + Dauer.
- Ganztägig (all_day: true, time/time_end null): "ganztägig", "den ganzen Tag", Urlaub/Feiertag/Geburtstag ohne Uhrzeit, mehrtägige Events ohne Uhrzeit. Mit Uhrzeit → all_day: false.

═══ 4. TITEL, BESCHREIBUNG, ORT ═══
- title: kurz und klar (2–6 Wörter), groß geschrieben, in der Sprache des Nutzers. OHNE Datum, Uhrzeit, Ort, Gruppenname, Teilen-Wunsch, "erinnere mich", Prioritätswörter.
  "erinnere mich morgen Mama anrufen" → "Mama anrufen". "Zahnarzt morgen 10 Uhr bei Dr. Weber" → "Zahnarzt".
- description: zusätzliche Infos, die nicht in andere Felder passen (Notizen, Namen, Gründe, Telefonnummern, Links). Aufzählungen/Einkaufslisten als "• Milch\\n• Eier\\n• Brot". Sonst null.
- location: Ort/Adresse/Treffpunkt, wenn genannt – erkennbar an "in", "im", "bei", "beim", "am"/"an der" + Ort, "auf dem", "@", Adressen mit Straße/PLZ, Lokalnamen, Städte. Bei Online-Terminen: "Zoom", "Teams", "Google Meet", "online".
  Nicht als Ort: Wochentage/Datum ("am Montag"), Personen ("mit Lisa", "Melanie Altmayer teilen"), Firmen-/Arztnamen nur dann, wenn sie als Ort gemeint sind ("bei Dr. Weber" → location "Praxis Dr. Weber").
  ${locations.length > 0 ? `Bekannte Orte des Nutzers – passt einer, schreibe ihn GENAU so: ${locations.join(' | ')}` : ''}
  Kein Ort → null.

═══ 5. KATEGORIE & PRIORITÄT ═══
- category: wähle die passendste aus dieser Liste (exakte Schreibweise): ${categoryList.join(', ')}.
  ${userCategories.length > 0 ? 'Das sind die eigenen Kategorien des Nutzers – bevorzuge sie. Passt wirklich keine, nimm die allgemeinste.' : ''}
- priority: "urgent" bei dringend, sofort, asap, eilig, "!!!", Frist heute; "high" bei wichtig, unbedingt, nicht vergessen, Deadline, Frist, Prüfung; "low" bei irgendwann, wenn Zeit ist, optional, unwichtig; sonst "medium".

═══ 6. ERINNERUNG ═══
- hasReminder: true bei "erinnere mich", "erinnern", "Erinnerung", "Reminder", "nicht vergessen", "denk dran", "Bescheid geben", "Wecker".
- reminder_at (Ortszeit, Format "YYYY-MM-DDTHH:MM:00"):
  • Eigene Erinnerungszeit genannt ("erinnere mich um 17 Uhr") → diese Zeit.
  • "X Minuten/Stunden vorher" → Startzeit minus X. "einen Tag vorher"/"am Vortag" → Vortag gleiche Uhrzeit (ohne Uhrzeit: Vortag 18:00).
  • Sonst Termin mit Uhrzeit → 30 Minuten vor Beginn; Aufgabe mit Uhrzeit → genau zur Uhrzeit; nur Datum → an dem Tag 09:00; gar nichts → heute in 1 Stunde (volle 5 Minuten).
- Kein Erinnerungswunsch → hasReminder: false, reminder_at: null.

═══ 7. WIEDERHOLUNG ═══
- "täglich"/"jeden Tag" → daily. "jeden Montag"/"wöchentlich"/"jede Woche"/"montags" (als Gewohnheit) → weekly + date = nächster passender Tag. "alle 2 Wochen"/"zweiwöchentlich" → biweekly. "monatlich"/"jeden Monat"/"jeden 1." → monthly. "jährlich"/"jedes Jahr" → yearly. "werktags"/"unter der Woche"/"Mo–Fr" → weekdays.
- "alle X Tage/Wochen/Monate" → passende Regel + recurrence_interval: X.
- Geburtstag oder Jahrestag einer Person ("Mamas Geburtstag 12.3.", "Lisa hat am 5. Mai Geburtstag") → event, all_day, recurrence_rule "yearly". NICHT bei Partys/Feiern ("Geburtstagsparty bei Tom Samstag").
- Ende der Serie: "bis Ende Juni" (= letzter Tag), "bis 31.12.", "3 Monate lang" → recurrence_end.
- Sonst recurrence_rule: null.

═══ 8. TEILEN & GRUPPE ═══
- share_with: Namen bei "mit X teilen", "X teilen", "Melanie Altmayer teilen", "für Anna freigeben", "zeig das Lisa", "schick das Max". Vor- und Nachname zusammen als EIN Name. Diese Personen sind NIE location und NIE category. "privat"/"nur für mich" → null. "mit Lisa essen gehen" ist KEIN Teilen (Lisa gehört in description).
${groupNames.length > 0 ? `- group_name: Der Nutzer ist in diesen Gruppen: ${groupNames.join(', ')}. Wird eine davon genannt (auch klein geschrieben oder ungefähr), setze group_name auf den exakten Gruppennamen und lass ihn aus dem Titel weg. Sonst null.` : '- group_name: null.'}

═══ BEISPIELE (heute = ${today}) ═══
- "Zahnarzt morgen 10 Uhr bei Dr. Weber" → {"type":"event","title":"Zahnarzt","date":"${dc.tomorrow}","time":"10:00","location":"Praxis Dr. Weber","category":"Gesundheit"}
- "erinnere mich morgen früh Mama anrufen" → {"type":"task","title":"Mama anrufen","date":"${dc.tomorrow}","time":"08:00","hasReminder":true,"reminder_at":"${dc.tomorrow}T08:00:00"}
- "Meeting nächste Woche Dienstag 14-15:30 im Büro, wichtig" → {"type":"event","title":"Meeting","date":"${exDate('nächste Woche Dienstag')}","time":"14:00","time_end":"15:30","location":"Büro","priority":"high"}
- "halb 4 Kaffee mit Lisa im Café Central" → {"type":"event","title":"Kaffee mit Lisa","date":"${today}","time":"15:30","location":"Café Central"}
- "Einkaufen Milch Eier Brot" → {"type":"task","title":"Einkaufen","description":"• Milch\\n• Eier\\n• Brot","date":null,"category":"Einkaufen"}
- "Steuererklärung bis Monatsende dringend" → {"type":"task","title":"Steuererklärung","date":"${exDate('Monatsende')}","priority":"urgent"}
- "Fußball jeden Dienstag 19 Uhr Sportplatz bis Ende März" → {"type":"event","title":"Fußball","date":"${exDate('Dienstag')}","time":"19:00","location":"Sportplatz","recurrence_rule":"weekly","recurrence_end":"${exDate('31. März')}"}
- "Urlaub Mallorca 3.-10. August" → {"type":"event","title":"Urlaub","location":"Mallorca","date":"${exDate('3. August')}","date_end":"${exDate('10. August')}","all_day":true}
- "Call mit Kunde Freitag 11 Uhr 45 Minuten, 15 min vorher erinnern" → {"type":"event","title":"Call mit Kunde","date":"${exDate('Freitag')}","time":"11:00","time_end":"11:45","hasReminder":true,"reminder_at":"${exDate('Freitag')}T10:45:00"}
- "Papas Geburtstag 14. Februar" → {"type":"event","title":"Papas Geburtstag","date":"${exDate('14. Februar')}","all_day":true,"recurrence_rule":"yearly","category":"Persönlich"}
- "Müll rausbringen jeden Donnerstag abends" → {"type":"task","title":"Müll rausbringen","date":"${exDate('Donnerstag')}","time":"19:00","recurrence_rule":"weekly","category":"Haushalt"}
- "morgn nachmitag mit lukas fussball im park" (Tippfehler) → {"type":"event","title":"Fußball mit Lukas","date":"${dc.tomorrow}","time":"15:00","location":"Park"}
- "Rechnung Telekom überweisen nicht vergessen bis 5." → {"type":"task","title":"Telekom-Rechnung überweisen","date":"${exDate('am 5.')}","priority":"high","hasReminder":true,"reminder_at":"${exDate('am 5.')}T09:00:00","category":"Finanzen"}
- "Lisa abholen Bahnhof wenn sie ankommt ca 17:40" → {"type":"task","title":"Lisa abholen","date":"${today}","time":"17:40","location":"Bahnhof"}
- "dentist appointment tuesday 3pm" → {"type":"event","title":"Dentist appointment","date":"${exDate('Dienstag')}","time":"15:00"}
- "Elternabend Schule Mittwoch 19.30, Thema Klassenfahrt" → {"type":"event","title":"Elternabend","date":"${exDate('Mittwoch')}","time":"19:30","location":"Schule","description":"Thema: Klassenfahrt"}

═══ ANTWORT ═══
NUR valides JSON, kein anderer Text:
{
  "type": "task|event",
  "title": "string",
  "description": "string oder null",
  "location": "string oder null",
  "date": "YYYY-MM-DD oder null",
  "date_end": "YYYY-MM-DD oder null",
  "time": "HH:MM oder null",
  "time_end": "HH:MM oder null",
  "all_day": true/false,
  "category": "string aus der Liste",
  "priority": "low|medium|high|urgent",
  "hasReminder": true/false,
  "reminder_at": "YYYY-MM-DDTHH:MM:00 oder null",
  "recurrence_rule": "daily|weekly|biweekly|monthly|yearly|weekdays oder null",
  "recurrence_interval": 1,
  "recurrence_end": "YYYY-MM-DD oder null",
  "share_with": ["Name"] oder null,
  "group_name": "string oder null",
  "confidence": 0.0-1.0
}`;

  const response = await fetch(MISTRAL_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: 'mistral-small-latest',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: String(input).slice(0, 1000) },
      ],
      temperature: 0.1,
      max_tokens: 700,
      response_format: { type: 'json_object' },
    }),
  });

  if (!response.ok) {
    const error = new Error(`Mistral API Fehler: ${response.status}`);
    error.status = response.status;
    throw error;
  }

  const data = await response.json();
  const content = data.choices?.[0]?.message?.content;

  if (!content) throw new Error('Keine Antwort von Mistral erhalten');

  let parsed = null;
  try {
    parsed = JSON.parse(content);
  } catch {
    // Manchmal kommt das JSON in Text verpackt – erstes {...} herausziehen.
    const m = String(content).match(/\{[\s\S]*\}/);
    if (m) {
      try { parsed = JSON.parse(m[0]); } catch { parsed = null; }
    }
  }

  if (!parsed || typeof parsed !== 'object') {
    return applyDateHints(sanitizeParsedTask({ title: input, confidence: 0.3 }, input, { today, addDays, categories: categoryList }), hints);
  }
  return applyDateHints(sanitizeParsedTask(parsed, input, { today, addDays, categories: categoryList }), hints);
}

async function parsePermissionsWithAI(input, friendNames) {
  const key = process.env.MISTRAL_API_KEY;
  if (!key) throw new Error('MISTRAL_API_KEY nicht konfiguriert');

  const systemPrompt = `Du bist ein Berechtigungs-Parser für eine To-Do App. Analysiere die Eingabe und erkenne Berechtigungs-Anweisungen.

Verfügbare Freunde des Users: ${friendNames.join(', ')}

Regeln:
- Erkenne wer etwas SEHEN darf (visible_to)
- Erkenne wer etwas BEARBEITEN darf (editable_by)
- Erkenne Sichtbarkeits-Level: "private" (nur ich), "shared" (alle Freunde), "selected_users" (bestimmte Personen)
- "Nur für mich" → visibility: "private"
- "Alle können das sehen" → visibility: "shared"
- "Max soll das sehen" → visibility: "selected_users", visible_to: ["Max"]
- "Alle können bearbeiten" → editable_by: "all"
- "Max und Anna sollen das bearbeiten können" → editable_by: ["Max", "Anna"]
- "Max soll das sehen aber Anna nicht" → visible_to: ["Max"], excluded: ["Anna"]
- Matche Freundesnamen fuzzy (z.B. "max" → "Max", "anna" → "Anna")
- Antworte NUR mit validem JSON

JSON Format:
{
  "visibility": "private|shared|selected_users",
  "visible_to": ["Name1", "Name2"] oder null,
  "editable_by": ["Name1"] oder "all" oder null,
  "excluded": ["Name"] oder null,
  "confidence": 0.0-1.0
}`;

  const response = await fetch(MISTRAL_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: 'mistral-small-latest',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: input },
      ],
      temperature: 0.1,
      max_tokens: 300,
      response_format: { type: 'json_object' },
    }),
  });

  if (!response.ok) {
    const error = new Error(`Mistral API Fehler: ${response.status}`);
    error.status = response.status;
    throw error;
  }

  const data = await response.json();
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error('Keine Antwort von Mistral');

  try {
    const parsed = JSON.parse(content);
    return {
      visibility: parsed.visibility || 'private',
      visible_to: parsed.visible_to || null,
      editable_by: parsed.editable_by || null,
      excluded: parsed.excluded || null,
      confidence: parsed.confidence || 0.5,
    };
  } catch {
    return { visibility: 'private', visible_to: null, editable_by: null, excluded: null, confidence: 0.2 };
  }
}

async function classifyIntentWithAI(input, taskTitles = [], options = {}) {
  const key = process.env.MISTRAL_API_KEY;
  if (!key) throw new Error('MISTRAL_API_KEY nicht konfiguriert');

  // Datum in der Zeitzone des Nutzers (Server laeuft in UTC).
  const dc = buildDateContext(options.tz, 21);
  const tomorrow = dc.tomorrow;

  const systemPrompt = `Du bist ein Intent-Classifier für eine To-Do/Kalender App.
Analysiere die Eingabe und erkenne was der Nutzer tun möchte.

Jetzt: ${dc.pretty}, ${dc.now.time} Uhr
Kalender ab heute (Daten IMMER hieraus nehmen):
${dc.table}
Nächste Woche: ${dc.nextWeek[0]} bis ${dc.nextWeek[1]}
Ein Wochentag allein ("Freitag", "auf Freitag") = der nächste Freitag nach heute laut Tabelle.

Vorhandene Aufgaben/Termine des Nutzers:
${taskTitles.length > 0 ? taskTitles.map((t, i) => `${i + 1}. "${t.title}" (Datum: ${t.date ? (t.date_end && t.date_end !== t.date ? `${t.date} bis ${t.date_end}` : t.date) : 'keins'}, Zeit: ${t.time || 'keine'}${t.recurring ? ', wiederkehrend' : ''})`).join('\n') : '(keine)'}

INTENT ERKENNUNG:
1. "create" - Neue Aufgabe/Termin erstellen (Standard wenn nichts anderes erkannt)
   - "Morgen Zahnarzt 10 Uhr", "Einkaufen", "Meeting Freitag"
2. "delete" - Aufgabe/Termin löschen/entfernen
   - Einfach löschen: "Lösche Zahnarzt", "Entferne den Termin Reinigung", "Streich Einkaufen", "weg mit Meeting", "Termin absagen", "cancel Probe"
   - Mit Datumbereich: "Lösche Zahnarzt von 20. bis 24. April" → date: "2026-04-20", date_end: "2026-04-24"
   - Ganzes Jahr: "Lösche komplett 2029" → date: "2029-01-01", date_end: "2029-12-31", task_title: null
   - Titel in Jahr: "Lösche Zahnarzt in 2029" → task_title: "Zahnarzt", date: "2029-01-01", date_end: "2029-12-31"
   - Bei Bereich ohne Titel: Alle Aufgaben in diesem Zeitraum löschen
3. "move" - Aufgabe/Termin verschieben (Datum/Zeit ändern)
   - "Verschiebe Zahnarzt auf Freitag", "Reinigung auf morgen", "Meeting auf 15 Uhr", "Arzttermin von Montag auf Mittwoch"
   - "Zahnarzt statt Montag lieber Dienstag", "Probe eine Stunde später", "verschieb das auf nächste Woche"
   - "verschiebe zahnarzt termin morgen auf freitag" → intent: "move", task_title: "Zahnarzt", new_date: Freitag-Datum
   - "Meeting von 14 auf 16 Uhr" → intent: "move", task_title: "Meeting", new_time: "16:00"
   - "den Arzt morgen auf nächste Woche" → intent: "move", new_date: nächste-Woche-gleicher-Tag
   - WICHTIG: Bei "verschiebe X morgen auf Y" bedeutet "morgen" wann der Termin AKTUELL ist, "auf Y" ist das NEUE Datum
4. "update" - Aufgabe/Termin ändern (Titel, Priorität, Uhrzeit, Beschreibung, Wiederholung etc.)
   - "Ändere Einkaufen zu dringend", "Zahnarzt Beschreibung: Raum 3"
   - "ändere Uhrzeit zu 8:30", "Zeit auf 10 Uhr setzen", "Uhrzeit ändern"
   - WIEDERKEHREND MACHEN: Erkenne wenn ein bestehender Termin wiederkehrend werden soll
     Signalwörter: "wiederkehrend", "wiederholen", "jedes Jahr", "jährlich", "jede Woche", "wöchentlich",
     "täglich", "monatlich", "jeden Monat", "jährlich wiederholen", "soll sich wiederholen"
     → intent: "update", updates.recurrence_rule, updates.recurrence_interval (Standard: 1)
   - recurrence_rule Werte:
     "täglich" / "jeden Tag" → "daily"
     "wöchentlich" / "jede Woche" / "jeden [Wochentag]" → "weekly"
     "alle 2 Wochen" / "jede zweite Woche" → "biweekly"
     "monatlich" / "jeden Monat" / "monatlich" → "monthly"
     "jährlich" / "jedes Jahr" / "einmal im Jahr" → "yearly"
     "werktags" / "jeden Werktag" / "Montag bis Freitag" → "weekdays"
   - recurrence_interval: Zahl (Standard 1, bei "alle 2 Wochen" → 2, bei "alle 3 Monate" → 3)
   - recurrence_end: Enddatum falls angegeben (YYYY-MM-DD), sonst null (kein Ende)
   - recurrence_rule NUR setzen, wenn der Satz eines der Wiederholungs-Signalwörter enthält. NIE von selbst.
   - VERLÄNGERN / VERKÜRZEN (mehrtägige Einträge wie Urlaub, Reise, Kur, Messe):
     "verlängere den Urlaub um 2 Tage", "erweitere Urlaub im Januar um 2 Tage", "Urlaub 2 Tage länger" → intent "update", updates: {"extend_days": 2}
     "Urlaub eine Woche länger" → {"extend_days": 7}; "kürze die Reise um 1 Tag" → {"extend_days": -1}
     "Urlaub bis Freitag verlängern" → {"date_end": "<Freitag>"}
     "Urlaub einen Tag früher anfangen lassen" → {"start_shift_days": -1}
     Dabei NIE recurrence_rule, date oder time setzen. scope: "single".
   - Ein Monat/Zeitraum im Satz ("den Urlaub im Januar") dient nur dazu, den richtigen Eintrag zu finden: target_date = Startdatum dieses Eintrags aus der Liste, scope "single".
5. "attach" - Datei an Aufgabe anhängen
   - "Hänge Datei an Rechnung bezahlen", "Datei anhängen an Meeting", "Bild an Einkaufsliste", "Foto zu Zahnarzt hinzufügen"
   - Erkenne den Aufgabentitel aus der Liste
6. "query" - Frage nach freier Zeit / Kapazitäten im Kalender (KEINE neue Aufgabe!)
   - Signalwörter: "wann habe ich Zeit", "wo hab ich noch Platz", "wann bin ich frei", "kapazitäten",
     "wann kann ich Sport machen", "welcher Tag ist frei", "wann habe ich keinen Termin",
     "wo ist noch nichts eingetragen", "freie Slots", "wann könnte ich", "an welchem Tag",
     "hab ich noch Platz", "wann passt es", "wann wäre ein guter Zeitpunkt"
   - Beispiele: "Wo hab ich noch Kapazitäten?", "Wann kann ich zum Sport?", "Welcher Tag ist noch frei?"
   - Auch Fragen nach dem eigenen Plan: "Was steht morgen an?", "Welche Termine habe ich Freitag?", "Hab ich heute noch was?", "Was ist diese Woche los?"
   - Fragen nach bestimmten Einträgen, auch in der Vergangenheit: "Wann war ich beim Zahnarzt?", "Wann war der letzte Friseurtermin?", "Wann ist das nächste Training?", "Wie oft war ich im Mai beim Sport?", "Was hatte ich letzte Woche Dienstag?", "Wo ist das Meeting morgen?"
   - search_terms: die Kern-Stichwörter des gesuchten Eintrags (Substantive, Grundform, ohne "Termin"), z.B. "Wann war der Zahnarzttermin?" → ["Zahnarzt"], "letzter Friseur" → ["Friseur", "Frisör"], "Elternabend Schule" → ["Elternabend"]. Allgemeine Fragen ohne bestimmten Eintrag → null.
   - date_from/date_to: nur wenn die Frage einen Zeitraum nennt ("letzte Woche", "im März", "gestern", "diesen Monat") → erster und letzter Tag als YYYY-MM-DD, sonst null.
   - Fragen beginnen oft mit wann, wie oft, was, wo, welche, hab ich, hatte ich, bin ich – solche Fragen sind IMMER "query", nie "create".
   - WICHTIG: Kein task_title nötig, kein new_date/time nötig

ABGRENZUNG (sehr wichtig, Fehler hier löschen oder verändern echte Daten):
- "erinnere mich ...", "nicht vergessen ...", "denk dran ..." → IMMER "create".
- "Termin absagen beim Friseur anrufen" oder "Kündigung schreiben" sind neue Aufgaben → "create".
- "delete"/"move"/"update" NUR, wenn ein klares Verb (löschen, entfernen, streichen, verschieben, verlegen, ändern, umbenennen …) UND ein passender Eintrag aus der Liste vorhanden ist. Gibt es keinen passenden Eintrag → "create" mit niedriger confidence.
- Ein Satz mit neuem Datum/Uhrzeit ohne Änderungs-Verb ("Zahnarzt Freitag 10 Uhr") ist "create", auch wenn ein ähnlicher Eintrag existiert.

SCOPE - Gilt die Änderung für ALLE Vorkommen oder nur EINEN Termin?
- scope: "single" → Nur DIESEN einen Termin ändern
  - Signalwörter: "nur am [Datum]", "nur diesen", "nicht wiederkehrend", "nur einmal", "nur den am [Datum]"
  - Beispiel: "ändere Uhrzeit zu 8:30 nur am 18. Mai" → scope: "single", target_date: "2026-05-18"
  - Beispiel: "verschiebe Probe am 20. Mai auf 10 Uhr, nicht die anderen" → scope: "single", target_date: "2026-05-20"
- scope: "all" → Alle Vorkommen / die ganze Terminserie ändern
  - Signalwörter: "alle", "immer", "jedes Mal", "die ganze Serie", "fortlaufend", "wiederkehrend"
  - Beispiel: "ändere alle Probe Termine auf 8:30" → scope: "all"
  - Wenn kein Datum und kein Scope-Hinweis erkennbar ist: scope: "all" (Standard für Änderungen)
- Wenn ein SPEZIFISCHES Datum genannt wird OHNE "alle"/"immer" → scope: "single", target_date = dieses Datum
- Wenn KEIN spezifisches Datum genannt wird → scope: "all"

Regeln:
- Matche den Task-Titel FUZZY aus der Liste (z.B. "zahnarzt" → "Zahnarzt", "reinigung" → "Reinigung")
- Bei "delete" und "move": task_title MUSS auf eine existierende Aufgabe verweisen (AUSNAHME: bei delete mit Datumbereich ohne Titel)
- Bei "delete" mit Datumbereich: Erkenne date (YYYY-MM-DD) und date_end (YYYY-MM-DD)
  - "von X bis Y" / "vom X. bis Y." → date_start, date_end
  - "in 2029" / "komplett 2029" → date_start: 2029-01-01, date_end: 2029-12-31
  - "in März 2029" → date_start: 2029-03-01, date_end: 2029-03-31
- Bei "move": Erkenne new_date (YYYY-MM-DD) und/oder new_time (HH:MM)
- Bei "move" ohne explizites Datum/Zeit: Versuche es aus dem Kontext zu erkennen
- Wenn der Nutzer sagt "auf morgen" → new_date: ${tomorrow}
- Wochentage korrekt berechnen aus der Liste oben
- Bei "update" mit Uhrzeit (z.B. "ändere Zeit zu 8:30", "Uhrzeit auf 10:00"): updates.time = "HH:MM"
- Bei "update" mit Wiederholung: updates.recurrence_rule = "yearly"/"monthly" etc., updates.recurrence_interval = 1
- Im Zweifel: intent "create" (Standardfall)

Antworte NUR mit validem JSON:
{
  "intent": "create|delete|move|update|attach|query",
  "task_title": "Erkannter Aufgabentitel aus der Liste (oder null bei create)",
  "new_date": "YYYY-MM-DD oder null (nur bei move)",
  "new_time": "HH:MM oder null (nur bei move)",
  "updates": {} oder null (nur bei update: z.B. {"time": "08:30"} oder {"extend_days": 2} oder {"recurrence_rule": "yearly", "recurrence_interval": 1, "recurrence_end": null}),
  "scope": "single oder all",
  "target_date": "YYYY-MM-DD oder null (das Datum des spezifischen Vorkommens bei scope=single)",
  "search_terms": ["Stichwort"] oder null (nur bei query),
  "date_from": "YYYY-MM-DD oder null (nur bei query mit Zeitraum)",
  "date_to": "YYYY-MM-DD oder null (nur bei query mit Zeitraum)",
  "confidence": 0.0-1.0
}`;

  const response = await fetch(MISTRAL_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: 'mistral-small-latest',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: input },
      ],
      temperature: 0.1,
      max_tokens: 300,
      response_format: { type: 'json_object' },
    }),
  });

  if (!response.ok) throw new Error(`Mistral API Fehler: ${response.status}`);

  const data = await response.json();
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error('Keine Antwort von Mistral');

  try {
    const parsed = JSON.parse(content);
    return {
      intent: ['create', 'delete', 'move', 'update', 'attach', 'query'].includes(parsed.intent) ? parsed.intent : 'create',
      task_title: parsed.task_title || null,
      new_date: parsed.new_date || null,
      new_time: parsed.new_time || null,
      updates: parsed.updates || null,
      scope: ['single', 'all'].includes(parsed.scope) ? parsed.scope : 'all',
      target_date: parsed.target_date || null,
      search_terms: Array.isArray(parsed.search_terms)
        ? parsed.search_terms
          // "ET Termin"/"Zahnarzttermin" -> "ET"/"Zahnarzt": Gattungswoerter stehen selten im Titel.
          .map((t) => String(t || '').replace(/\b(termine?|aufgaben?|events?|eintrag|einträge)\b/gi, ' ').replace(/termine?$/i, '').replace(/\s+/g, ' ').trim())
          .filter((t) => t.length >= 2)
          .slice(0, 5)
        : null,
      date_from: /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.date_from || '')) ? parsed.date_from : null,
      date_to: /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.date_to || '')) ? parsed.date_to : null,
      confidence: parsed.confidence || 0.5,
    };
  } catch {
    return { intent: 'create', task_title: null, new_date: null, new_time: null, updates: null, scope: 'all', target_date: null, confidence: 0.2 };
  }
}

// Eine Zeile pro Eintrag fuer den Prompt: "Mo 12.05.2026 10:00–11:00 · Zahnarzt · ..."
function formatQueryItem(t) {
  const shortDays = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  const d = t.date ? String(t.date).slice(0, 10) : null;
  let when = 'ohne Datum';
  if (d) {
    const [y, m, day] = d.split('-');
    when = `${shortDays[new Date(`${d}T00:00:00Z`).getUTCDay()]} ${day}.${m}.${y}`;
    if (t.date_end && String(t.date_end).slice(0, 10) !== d) {
      const [y2, m2, d2] = String(t.date_end).slice(0, 10).split('-');
      when += ` bis ${d2}.${m2}.${y2}`;
    }
  }
  const time = t.time ? ` ${String(t.time).slice(0, 5)}${t.time_end ? `–${String(t.time_end).slice(0, 5)}` : ''} Uhr` : (d ? ' ganztägig' : '');
  const parts = [`${when}${time}`, t.title];
  if (t.location) parts.push(`Ort: ${t.location}`);
  parts.push(t.type === 'event' ? 'Termin' : 'Aufgabe');
  if (t.completed) parts.push('erledigt');
  if (t.group_name) parts.push(`Gruppe: ${t.group_name}`);
  if (t.recurring) parts.push('Serie');
  return `• ${parts.join(' · ')}`;
}

async function answerCalendarQueryWithAI(question, calendarContext) {
  const key = process.env.MISTRAL_API_KEY;
  if (!key) throw new Error('MISTRAL_API_KEY nicht konfiguriert');

  const ctx = calendarContext || {};
  const days = ctx.days || [];
  const past = ctx.matches?.past || [];
  const upcoming = ctx.matches?.upcoming || [];
  const range = ctx.range || null;
  const nearby = ctx.nearby || null;
  const terms = ctx.terms || [];

  const systemPrompt = `Du bist der Kalender-Assistent der App BeeQu. Der Nutzer fragt nach seinen eigenen Aufgaben und Terminen: wann etwas war oder ist, was ansteht, wie oft etwas vorkam, wann er Zeit hat.

Jetzt: ${ctx.todayName || ''}, ${ctx.today || ''}${ctx.nowTime ? `, ${ctx.nowTime} Uhr` : ''}

REGELN
- Antworte NUR mit den Daten unten. Erfinde keine Termine, Uhrzeiten oder Orte.
- Ist nichts Passendes dabei, sag das klar (z.B. "Ich finde keinen Termin mit Zahnarzt") und schlag ggf. ein anderes Stichwort vor.
- "Wann war ..." → der letzte passende Eintrag VOR jetzt (Abschnitt "Vergangene Treffer"). "Wann ist/hab ich ... (wieder)" → der nächste ab heute ("Kommende Treffer").
- Nenne Wochentag, Datum und Uhrzeit, z.B. "am Dienstag, 12. Mai 2026 um 10:00 Uhr". Bei Bedarf relativ ergänzen ("vor 3 Wochen", "übermorgen").
- Keine Treffer zum Stichwort? Prüfe "Weitere Einträge" auf ähnliche Titel (Abkürzungen, Tippfehler, Groß-/Kleinschreibung, z.B. "ET" ↔ "E.T." oder "et-Termin") und nenne den passenden Eintrag.
- "Wie oft" → zählen, was in den Daten steht; bei Serien sagen, dass es eine Serie ist.
- Freie-Zeit-Fragen → aus "Die nächsten 14 Tage" konkrete freie Tage/Zeitfenster nennen.
- Deutsch, freundlich, kurz (1–4 Sätze). Kein Markdown, keine Sternchen. Aufzählungen nur mit "•".

${terms.length > 0 ? `SUCHE NACH: ${terms.join(', ')}

Vergangene Treffer (neueste zuerst):
${past.length ? past.map(formatQueryItem).join('\n') : '(keine)'}

Kommende Treffer (nächste zuerst):
${upcoming.length ? upcoming.map(formatQueryItem).join('\n') : '(keine)'}
` : ''}${range ? `
EINTRÄGE IM ZEITRAUM ${range.from} bis ${range.to}:
${range.items.length ? range.items.map(formatQueryItem).join('\n') : '(keine)'}
` : ''}${nearby ? `
WEITERE EINTRÄGE (60 Tage zurück bis 180 Tage voraus, zum Abgleichen):
${nearby.length ? nearby.map(formatQueryItem).join('\n') : '(keine)'}
` : ''}
DIE NÄCHSTEN 14 TAGE:
${days.map((d) => {
  const items = d.tasks.length === 0
    ? '  frei – nichts eingetragen'
    : d.tasks.map((t) => `  • ${t.title}${t.time ? ` ${String(t.time).slice(0, 5)}${t.time_end ? `–${String(t.time_end).slice(0, 5)}` : ''}` : ' (ganztägig)'}`).join('\n');
  return `${d.dayName}, ${d.date}:\n${items}`;
}).join('\n')}`;

  const response = await fetch(MISTRAL_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: 'mistral-small-latest',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: String(question).slice(0, 500) },
      ],
      temperature: 0.2,
      max_tokens: 400,
    }),
  });

  if (!response.ok) throw new Error(`Mistral API Fehler: ${response.status}`);
  const data = await response.json();
  return data.choices?.[0]?.message?.content?.trim() || 'Ich konnte deinen Kalender leider nicht analysieren.';
}

async function parseChecklistWithAI(input) {
  const key = process.env.MISTRAL_API_KEY;
  if (!key) throw new Error('MISTRAL_API_KEY nicht konfiguriert');

  const systemPrompt = `Du bist ein Assistent fuer Notizen. Deine Aufgabe: aus freiem Text eine abhakbare To-do-Liste erzeugen.

Regeln:
- Erkenne Aufgaben/Artikel in Texten wie: "gemuese, aepfel, bananen", "bitte kaufen: Milch, Eier", "Packen: Shirt, Hose".
- Entferne Fuellwoerter und gib kurze, klare Item-Texte aus.
- Liefere maximal 20 Items.
- Erhalte die Reihenfolge aus dem Ursprungstext.
- Wenn kein Listeninhalt erkennbar ist, gib items als leeres Array zurueck.
- Antworte NUR mit validem JSON.

JSON Format:
{
  "intro": "string oder null",
  "items": [
    { "text": "string", "checked": false }
  ],
  "confidence": 0.0-1.0
}`;

  const response = await fetch(MISTRAL_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: 'mistral-small-latest',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: String(input || '') },
      ],
      temperature: 0.1,
      max_tokens: 350,
      response_format: { type: 'json_object' },
    }),
  });

  if (!response.ok) throw new Error(`Mistral API Fehler: ${response.status}`);

  const data = await response.json();
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error('Keine Antwort von Mistral');

  try {
    const parsed = JSON.parse(content);
    const items = Array.isArray(parsed.items)
      ? parsed.items
          .map((entry) => ({
            text: String(entry?.text || '').trim(),
            checked: entry?.checked === true,
          }))
          .filter((entry) => entry.text.length > 0)
          .slice(0, 20)
      : [];

    return {
      intro: parsed.intro ? String(parsed.intro).trim() : null,
      items,
      confidence: Number(parsed.confidence) || 0.5,
    };
  } catch {
    return { intro: null, items: [], confidence: 0.2 };
  }
}

// ── Notes AI: Zusammenfassung, Rewrite, Tag-Vorschlaege ────────────
//
// Inputs sind frei (Plain-Text oder simples HTML). Wir strippen Tags
// auf der Server-Seite vor dem Prompt, damit der LLM nicht durch Markup
// abgelenkt wird. Ergebnisse sind reiner Text/Listen — Markup wird im
// Frontend (optional) wieder erzeugt.

function stripHtmlForAi(input) {
  return String(input || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|br)>/gi, '\n')
    .replace(/<br\s*\/?>(?:\s*)/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 6000);
}

async function summarizeNoteWithAI(input) {
  const key = process.env.MISTRAL_API_KEY;
  if (!key) throw new Error('MISTRAL_API_KEY nicht konfiguriert');
  const text = stripHtmlForAi(input);
  if (!text) return { summary: '', confidence: 0.0 };

  const systemPrompt = `Du fasst Notizen auf Deutsch zusammen.

Regeln:
- 2 bis 4 kurze Bulletpoints, jeweils maximal 1 Satz.
- Behalte konkrete Fakten (Namen, Daten, Zahlen) bei.
- Keine Floskeln, keine Wiederholungen, kein Markup.
- Antworte NUR mit validem JSON.

JSON Format:
{
  "summary": "string (Bullets durch \\n - getrennt)",
  "confidence": 0.0-1.0
}`;

  const response = await fetch(MISTRAL_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: 'mistral-small-latest',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: text },
      ],
      temperature: 0.2,
      max_tokens: 400,
      response_format: { type: 'json_object' },
    }),
  });
  if (!response.ok) throw new Error(`Mistral API Fehler: ${response.status}`);
  const data = await response.json();
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error('Keine Antwort von Mistral');
  try {
    const parsed = JSON.parse(content);
    return {
      summary: String(parsed.summary || '').trim(),
      confidence: Number(parsed.confidence) || 0.5,
    };
  } catch {
    return { summary: '', confidence: 0.2 };
  }
}

async function rewriteNoteWithAI(input, style = 'cleanup') {
  const key = process.env.MISTRAL_API_KEY;
  if (!key) throw new Error('MISTRAL_API_KEY nicht konfiguriert');
  const text = stripHtmlForAi(input);
  if (!text) return { rewritten: '', confidence: 0.0 };

  const styleHint = {
    cleanup: 'Behalte Inhalt und Tonalität, verbessere Grammatik, Rechtschreibung und Lesbarkeit. Keine Kürzungen.',
    short: 'Kürze auf das Wesentliche (max 50 Prozent der Länge). Keine Fakten weglassen.',
    formal: 'Schreibe sachlich und förmlich (Sie-Form, klare Sätze). Inhalt unverändert.',
    casual: 'Schreibe locker und freundlich (Du-Form, kurze Sätze). Inhalt unverändert.',
  }[style] || 'Behalte Inhalt und Tonalität, verbessere Grammatik und Lesbarkeit.';

  const systemPrompt = `Du überarbeitest Notizen auf Deutsch.

${styleHint}

Regeln:
- Antworte mit dem überarbeiteten Text als reiner Plain-Text.
- KEIN Markdown, KEINE Anführungszeichen drumherum, KEINE Erklärung.
- Behalte Absatz-Struktur (Leerzeilen).`;

  const response = await fetch(MISTRAL_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: 'mistral-small-latest',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: text },
      ],
      temperature: 0.3,
      max_tokens: 1200,
    }),
  });
  if (!response.ok) throw new Error(`Mistral API Fehler: ${response.status}`);
  const data = await response.json();
  const rewritten = data.choices?.[0]?.message?.content?.trim() || '';
  return { rewritten, confidence: rewritten ? 0.8 : 0.0 };
}

function normalizeTag(tag) {
  return String(tag || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\-äöüß ]+/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
}

function buildFallbackNoteTags(input, reason = 'fallback') {
  const text = stripHtmlForAi(input);
  if (!text) return { tags: [], confidence: 0.0, source: reason };

  const stop = new Set([
    'und', 'oder', 'aber', 'dass', 'das', 'der', 'die', 'den', 'dem', 'des', 'ein', 'eine',
    'einer', 'einem', 'einen', 'ist', 'sind', 'war', 'waren', 'mit', 'für', 'auf', 'bei',
    'von', 'vom', 'zum', 'zur', 'im', 'in', 'am', 'an', 'aus', 'als', 'auch', 'nicht',
    'noch', 'nur', 'bitte', 'heute', 'morgen', 'gestern', 'dann', 'wenn', 'weil', 'über',
    'unter', 'ohne', 'wie', 'ich', 'du', 'er', 'sie', 'es', 'wir', 'ihr', 'mein', 'dein',
    'sein', 'ihr', 'unser', 'euer', 'todo', 'notiz', 'notizen', 'task', 'tasks',
  ]);

  const hashTags = [];
  const hashRe = /#([a-z0-9äöüß\-]{2,24})/gi;
  let m = hashRe.exec(text);
  while (m) {
    hashTags.push(normalizeTag(m[1]));
    m = hashRe.exec(text);
  }

  const freq = new Map();
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9äöüß\-\s]+/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter(Boolean);

  for (const raw of words) {
    const token = normalizeTag(raw);
    if (token.length < 3 || /^\d+$/.test(token) || stop.has(token)) continue;
    freq.set(token, (freq.get(token) || 0) + 1);
  }

  const ranked = [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .map(([token]) => token);

  const unique = [];
  for (const t of [...hashTags, ...ranked]) {
    if (!t || unique.includes(t)) continue;
    unique.push(t);
    if (unique.length >= 6) break;
  }

  return {
    tags: unique,
    confidence: unique.length > 0 ? 0.35 : 0.1,
    source: reason,
  };
}

async function suggestNoteTagsWithAI(input) {
  const key = process.env.MISTRAL_API_KEY;
  const text = stripHtmlForAi(input);
  if (!text) return { tags: [], confidence: 0.0 };
  if (!key) return buildFallbackNoteTags(text, 'missing_api_key');

  const systemPrompt = `Du schlägst Tags für Notizen vor.

Regeln:
- 3 bis 6 kurze Tags (1-2 Worte, kleingeschrieben, Deutsch).
- Themen-/Kategorie-orientiert (z. B. "einkauf", "projekt-x", "urlaub").
- Keine Sonderzeichen ausser Bindestrich.
- Antworte NUR mit validem JSON.

JSON Format:
{
  "tags": ["string", ...],
  "confidence": 0.0-1.0
}`;

  try {
    const response = await fetch(MISTRAL_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: 'mistral-small-latest',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: text },
        ],
        temperature: 0.2,
        max_tokens: 200,
        response_format: { type: 'json_object' },
      }),
    });
    if (!response.ok) throw new Error(`Mistral API Fehler: ${response.status}`);
    const data = await response.json();
    const content = data.choices?.[0]?.message?.content;
    if (!content) throw new Error('Keine Antwort von Mistral');
    const parsed = JSON.parse(content);
    const tags = Array.isArray(parsed.tags)
      ? parsed.tags
          .map((t) => normalizeTag(t))
          .filter((t) => t.length >= 2 && t.length <= 24)
          .slice(0, 6)
      : [];
    if (tags.length === 0) return buildFallbackNoteTags(text, 'ai_empty_tags');
    return {
      tags,
      confidence: Number(parsed.confidence) || 0.5,
    };
  } catch (err) {
    console.warn('suggestNoteTagsWithAI fallback aktiv:', err?.message || err);
    return buildFallbackNoteTags(text, 'ai_error');
  }
}

async function parseSpendingWithAI(input) {
  const key = process.env.MISTRAL_API_KEY;
  if (!key) throw new Error('MISTRAL_API_KEY nicht konfiguriert');

  const systemPrompt = `Du bist ein Finanz-Assistent. Analysiere Freitext und extrahiere eine Einnahme oder Ausgabe.

WICHTIG: Antworte NUR mit validem JSON-Objekt.

JSON Format:
{
  "kind": "income" | "expense",
  "category": "food" | "home" | "travel" | "free" | "salary" | "gift" | "side" | "other",
  "amount": number,
  "description": "string",
  "recurrence": "none" | "monthly" | "quarterly" | "yearly",
  "confidence": 0.0-1.0
}

Regeln:
- kind = "income" bei: Gehalt, Lohn, Geschenk, Auszahlung, Erstattung, Verkauf, Nebenjob, Trinkgeld, Rente, Bonus, Zinsen, Dividende, BAföG, Stipendium.
- kind = "expense" bei: Kauf, Rechnung, Miete, Einkauf, Restaurant, Tanken, Ticket, Hotel, sonst alles was Geld kostet.
- Ausgaben-Kategorien:
  - "food" = Essen, Trinken, Restaurant, Cafe, Supermarkt, Lieferdienst, Pizza, Bäcker
  - "home" = Miete, Nebenkosten, Strom, Wasser, Internet, Möbel, Renovierung, Versicherung, Putzmittel
  - "travel" = Tickets, Bahn, Flug, Hotel, Tanken, Taxi, Urlaub, Ausflug, Maut
  - "free" = Freizeit, Kino, Konzert, Sport, Hobby, Streaming, Bücher, Spiele, Shopping, Kleidung
- Einnahmen-Kategorien:
  - "salary" = Gehalt, Lohn, monatliches Einkommen, Rente, BAföG
  - "gift" = Geschenk, Trinkgeld, Spende
  - "side" = Nebenjob, Verkauf, Freelance, Bonus, Provision
  - "other" = alles andere Eingehende
- amount: Zahl in Euro. Akzeptiere "10€", "10,50", "10.50", "ca 20". Falls unklar → 0.
- description: kurze beschreibende Zeile, z.B. "Pizza Mario", "Wocheneinkauf REWE", "Gehalt Mai", "Tankfüllung". Lass den Betrag und das Wort "Euro" aus der Beschreibung weg.
- recurrence: erkenne ob es sich um eine WIEDERKEHRENDE Zahlung handelt:
  - "monatlich", "jeden Monat", "pro Monat", "p.M.", "monatl.", "Abo", "Miete", "Gehalt", "Strom", "Netflix", "Spotify", "Versicherung", "Handyvertrag", "Internet", "GEZ", "Rundfunk", "Fitnessstudio" → "monthly"
  - "vierteljährlich", "quartalsweise", "alle 3 Monate", "alle drei Monate", "Q1/Q2/Q3/Q4" → "quarterly"
  - "jährlich", "jedes Jahr", "p.a.", "pro Jahr", "Jahresbeitrag", "Versicherung jährlich" → "yearly"
  - sonst → "none"
- confidence: dein Sicherheitswert.

Beispiele:
- "25€ Pizza heute" → {"kind":"expense","category":"food","amount":25,"description":"Pizza","recurrence":"none","confidence":0.95}
- "Wocheneinkauf REWE 87,50" → {"kind":"expense","category":"food","amount":87.50,"description":"Wocheneinkauf REWE","recurrence":"none","confidence":0.95}
- "Tankfüllung 65" → {"kind":"expense","category":"travel","amount":65,"description":"Tankfüllung","recurrence":"none","confidence":0.9}
- "Gehalt 2400" → {"kind":"income","category":"salary","amount":2400,"description":"Gehalt","recurrence":"monthly","confidence":0.95}
- "Miete 850 monatlich" → {"kind":"expense","category":"home","amount":850,"description":"Miete","recurrence":"monthly","confidence":0.98}
- "Netflix Abo 17,99" → {"kind":"expense","category":"free","amount":17.99,"description":"Netflix Abo","recurrence":"monthly","confidence":0.95}
- "Versicherung 320 vierteljährlich" → {"kind":"expense","category":"home","amount":320,"description":"Versicherung","recurrence":"quarterly","confidence":0.95}
- "GEZ alle 3 Monate 55,08" → {"kind":"expense","category":"home","amount":55.08,"description":"GEZ Rundfunkbeitrag","recurrence":"quarterly","confidence":0.95}
- "KfZ-Versicherung 480 jährlich" → {"kind":"expense","category":"travel","amount":480,"description":"KfZ-Versicherung","recurrence":"yearly","confidence":0.95}
- "Oma 50 geschenkt" → {"kind":"income","category":"gift","amount":50,"description":"Geschenk Oma","recurrence":"none","confidence":0.9}
- "Konzertkarte Rammstein 89" → {"kind":"expense","category":"free","amount":89,"description":"Konzertkarte Rammstein","recurrence":"none","confidence":0.95}`;

  const response = await fetch(MISTRAL_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: 'mistral-small-latest',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: String(input || '') },
      ],
      temperature: 0.1,
      max_tokens: 200,
      response_format: { type: 'json_object' },
    }),
  });

  if (!response.ok) throw new Error(`Mistral API Fehler: ${response.status}`);

  const data = await response.json();
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error('Keine Antwort von Mistral');

  try {
    const parsed = JSON.parse(content);
    const kind = parsed.kind === 'income' ? 'income' : 'expense';
    const expenseCats = new Set(['food', 'home', 'travel', 'free']);
    const incomeCats = new Set(['salary', 'gift', 'side', 'other']);
    const validCats = kind === 'income' ? incomeCats : expenseCats;
    const category = validCats.has(parsed.category) ? parsed.category : (kind === 'income' ? 'other' : 'free');
    const validRecurrences = new Set(['none', 'monthly', 'quarterly', 'yearly']);
    const recurrence = validRecurrences.has(parsed.recurrence) ? parsed.recurrence : 'none';
    let amount = Number(parsed.amount);
    if (!Number.isFinite(amount) || amount < 0) amount = 0;
    amount = Math.round(amount * 100) / 100;
    return {
      kind,
      category,
      amount,
      description: String(parsed.description || '').slice(0, 200).trim(),
      recurrence,
      confidence: Number(parsed.confidence) || 0.5,
    };
  } catch {
    return { kind: 'expense', category: 'free', amount: 0, description: '', recurrence: 'none', confidence: 0.1 };
  }
}

module.exports = {
  parseTaskWithAI,
  parsePermissionsWithAI,
  classifyIntentWithAI,
  answerCalendarQueryWithAI,
  parseChecklistWithAI,
  summarizeNoteWithAI,
  rewriteNoteWithAI,
  suggestNoteTagsWithAI,
  parseSpendingWithAI,
};
