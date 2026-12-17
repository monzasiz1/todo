// Gastzugaenge: Beschriftungen, Voreinstellungen und Laufzeiten.
// Die verbindliche Pruefung passiert serverseitig (api/_lib/guestAccess.js) –
// die Schluessel hier muessen mit PERMISSION_KEYS dort uebereinstimmen.

export const GUEST_PERMISSIONS = [
  { key: 'view_event', label: 'Termin ansehen', hint: 'Titel, Datum, Ort, Beschreibung', locked: true },
  { key: 'view_participants', label: 'Teilnehmerliste ansehen' },
  { key: 'vote', label: 'An Umfragen teilnehmen', hint: 'Zu- oder absagen' },
  { key: 'comment', label: 'Kommentare schreiben' },
  { key: 'view_items', label: 'Aufgaben ansehen' },
  { key: 'claim_items', label: 'Aufgaben übernehmen', requires: 'view_items' },
  { key: 'complete_own_items', label: 'Eigene Aufgaben abhaken', requires: 'view_items' },
  { key: 'view_notes', label: 'Notizen ansehen', hint: 'Mit dem Termin verknüpfte Notizen' },
  { key: 'view_files', label: 'Dateien ansehen', hint: 'Anhänge des Termins' },
  { key: 'invite_guests', label: 'Weitere Gäste einladen' },
  { key: 'edit_event', label: 'Termin bearbeiten' },
];

const ALL_OFF = Object.fromEntries(GUEST_PERMISSIONS.map((p) => [p.key, false]));

export const GUEST_PRESETS = [
  {
    id: 'view',
    label: 'Nur ansehen',
    permissions: { ...ALL_OFF, view_event: true, view_participants: true },
  },
  {
    id: 'participate',
    label: 'Teilnehmen',
    permissions: {
      ...ALL_OFF, view_event: true, view_participants: true, vote: true, comment: true,
      view_items: true, claim_items: true, complete_own_items: true,
    },
  },
  {
    id: 'coorganize',
    label: 'Mitorganisieren',
    permissions: Object.fromEntries(GUEST_PERMISSIONS.map((p) => [p.key, true])),
  },
];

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
  if (out.claim_items || out.complete_own_items) out.view_items = true;
  return out;
}

export function togglePermission(perms, key) {
  const next = { ...perms, [key]: !perms[key] };
  // Ohne "ansehen" kein "uebernehmen/abhaken"
  if (key === 'view_items' && !next.view_items) {
    next.claim_items = false;
    next.complete_own_items = false;
  }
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
