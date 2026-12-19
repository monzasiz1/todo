// Dauer eines Termins fuer die Zeitanzeige ("6 Std", "1 Tag 6 Std").
// Beruecksichtigt das Enddatum: 19.12. 14:57 – 20.12. 20:57 sind 30 Stunden,
// nicht 6. Ohne Enddatum gilt: Endzeit vor Startzeit = ueber Mitternacht.

const toMinutes = (t) => {
  const [h, m] = String(t).split(':').map(Number);
  return Number.isFinite(h) ? h * 60 + (Number.isFinite(m) ? m : 0) : NaN;
};

const dayIndex = (d) => {
  const s = String(d || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  // UTC, damit Sommer-/Winterzeit keine Stunde verschiebt
  return Math.round(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 864e5);
};

export function eventDurationMinutes({ date, date_end: dateEnd, time, time_end: timeEnd } = {}) {
  if (!time || !timeEnd) return null;
  const start = toMinutes(time);
  const end = toMinutes(timeEnd);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;

  const startDay = dayIndex(date);
  const endDay = dayIndex(dateEnd);
  const days = startDay != null && endDay != null ? endDay - startDay : 0;

  let diff = days * 1440 + (end - start);
  if (days <= 0 && diff <= 0) diff += 1440; // gleicher Tag: ueber Mitternacht
  return diff > 0 ? diff : null;
}

export function formatDuration(minutes) {
  if (!Number.isFinite(minutes) || minutes <= 0) return '';
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  if (d > 0) {
    const dayText = d === 1 ? '1 Tag' : `${d} Tage`;
    return h ? `${dayText} ${h} Std` : dayText;
  }
  if (!h) return `${m} Min`;
  return m ? `${h} Std ${m} Min` : `${h} Std`;
}

export function formatEventDuration(event) {
  return formatDuration(eventDurationMinutes(event));
}
