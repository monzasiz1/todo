// Gastzugaenge: Beschriftungen, Voreinstellungen und Laufzeiten.
// Die verbindliche Pruefung passiert serverseitig (api/_lib/guestAccess.js) –
// die Schluessel hier muessen mit PERMISSION_KEYS dort uebereinstimmen.

// Alle Einzelrechte (wie PERMISSION_KEYS auf dem Server).
export const GUEST_PERMISSIONS = [
  { key: 'view_event' }, { key: 'edit_event' },
  { key: 'view_participants' },
  { key: 'view_rsvp' }, { key: 'vote' },
  { key: 'view_poll' }, { key: 'vote_poll' },
  { key: 'view_items' }, { key: 'claim_items' }, { key: 'complete_own_items' },
  { key: 'view_comments' }, { key: 'comment' },
  { key: 'view_notes' }, { key: 'view_files' },
  { key: 'invite_guests' },
];

// Einheitlich je Bereich: Aus / Ansehen / Mitmachen. "Mitmachen" schliesst
// "Ansehen" ein. Bereiche ohne act kennen nur Aus / Ansehen.
export const GUEST_PERMISSION_AREAS = [
  { id: 'event', label: 'Termin / Aufgabe', hint: 'Titel, Datum, Ort, Beschreibung', view: 'view_event', act: ['edit_event'], actLabel: 'Bearbeiten', viewLocked: true },
  { id: 'participants', label: 'Teilnehmerliste', view: 'view_participants' },
  { id: 'rsvp', label: 'Zu-/Absage', view: 'view_rsvp', act: ['vote'], actLabel: 'Abstimmen' },
  { id: 'poll', label: 'Umfrage', view: 'view_poll', act: ['vote_poll'], actLabel: 'Abstimmen' },
  { id: 'items', label: 'Aufgaben', hint: 'Übernehmen und eigene abhaken', view: 'view_items', act: ['claim_items', 'complete_own_items'], actLabel: 'Übernehmen' },
  { id: 'comments', label: 'Kommentare', view: 'view_comments', act: ['comment'], actLabel: 'Schreiben' },
  { id: 'notes', label: 'Notizen', hint: 'Mit dem Termin verknüpfte Notizen', view: 'view_notes' },
  { id: 'files', label: 'Dateien', hint: 'Anhänge des Termins', view: 'view_files' },
];

export const GUEST_EXTRA_PERMISSIONS = [
  { key: 'invite_guests', label: 'Weitere Gäste einladen' },
];

// "Mitmachen" setzt "Ansehen" voraus (wie PERMISSION_REQUIRES auf dem Server).
const REQUIRES = GUEST_PERMISSION_AREAS.flatMap((a) => (a.act || []).map((k) => [k, a.view]));

const ALL_OFF = Object.fromEntries(GUEST_PERMISSIONS.map((p) => [p.key, false]));
const ALL_VIEW = Object.fromEntries(GUEST_PERMISSION_AREAS.map((a) => [a.view, true]));

export const GUEST_PRESETS = [
  {
    id: 'view',
    label: 'Nur ansehen',
    permissions: {
      ...ALL_OFF, view_event: true, view_participants: true,
      view_rsvp: true, view_poll: true, view_items: true, view_comments: true,
    },
  },
  {
    id: 'participate',
    label: 'Teilnehmen',
    permissions: {
      ...ALL_OFF, view_event: true, view_participants: true,
      view_rsvp: true, vote: true, view_poll: true, vote_poll: true,
      view_items: true, claim_items: true, complete_own_items: true,
      view_comments: true, comment: true,
    },
  },
  {
    id: 'coorganize',
    label: 'Mitorganisieren',
    permissions: { ...ALL_VIEW, ...Object.fromEntries(GUEST_PERMISSIONS.map((p) => [p.key, true])) },
  },
];

// Stufe eines Bereichs: 'off' | 'view' | 'act'
export function getAreaLevel(perms, area) {
  const p = perms || {};
  if (area.act && area.act.some((k) => p[k])) return 'act';
  return p[area.view] ? 'view' : 'off';
}

export function setAreaLevel(perms, area, level) {
  const next = { ...perms };
  next[area.view] = level !== 'off';
  (area.act || []).forEach((k) => { next[k] = level === 'act'; });
  return normalizePermissions(next);
}

export const DEFAULT_GUEST_PRESET = 'participate';

export const GUEST_DURATIONS = [
  { id: '24h', label: '24 Std.' },
  { id: '3d', label: '3 Tage' },
  { id: '7d', label: '7 Tage' },
  { id: '14d', label: '14 Tage' },
  { id: '30d', label: '30 Tage' },
  { id: 'custom', label: 'Datum…' },
];

export function normalizePermissions(perms) {
  const out = { ...ALL_OFF, ...(perms || {}) };
  out.view_event = true;
  REQUIRES.forEach(([act, view]) => { if (out[act]) out[view] = true; });
  return out;
}

export function togglePermission(perms, key) {
  const next = { ...perms, [key]: !perms[key] };
  // Ohne "ansehen" kein "mitmachen"
  REQUIRES.forEach(([act, view]) => { if (key === view && !next[view]) next[act] = false; });
  return normalizePermissions(next);
}

export function matchPreset(perms) {
  const p = normalizePermissions(perms);
  const hit = GUEST_PRESETS.find((preset) =>
    GUEST_PERMISSIONS.every(({ key }) => !!preset.permissions[key] === !!p[key]));
  return hit ? hit.id : null;
}

export function formatRemaining(expiresAt) {
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return 'abgelaufen';
  const h = Math.round(ms / 3600000);
  if (h < 1) return 'läuft in < 1 Std. ab';
  if (h < 48) return `noch ${h} Std.`;
  return `noch ${Math.round(h / 24)} Tage`;
}

export function buildGuestInviteText({ title, url, organizerName }) {
  const who = organizerName ? `${organizerName} lädt dich ein` : 'Du bist eingeladen';
  return `${who}: „${title || 'Termin'}“\n\nHier siehst du alle Infos – ohne Anmeldung und ohne App:\n${url}`;
}
