// API-Client fuer die Gastansicht (Personen ohne Account).
//
// Bewusst NICHT ueber request() aus api.js: der haengt das Bearer-Token eines
// evtl. eingeloggten Nutzers an, cached Antworten im localStorage und loggt bei
// 401 aus. Ein Gast authentifiziert sich ausschliesslich mit seinem eigenen
// Sitzungstoken ("Authorization: Guest <token>").
import { API_BASE_URL } from './api';

const SESSION_PREFIX = 'beequ_guest_session:';

// Sitzung pro Einladungslink merken, damit der Gast beim erneuten Oeffnen
// nicht wieder seinen Namen eingeben muss.
async function sessionKey(inviteToken) {
  try {
    const data = new TextEncoder().encode(String(inviteToken));
    const digest = await crypto.subtle.digest('SHA-256', data);
    const hex = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
    return SESSION_PREFIX + hex.slice(0, 32);
  } catch {
    return SESSION_PREFIX + String(inviteToken).slice(0, 12);
  }
}

export async function loadGuestSession(inviteToken) {
  try { return localStorage.getItem(await sessionKey(inviteToken)); } catch { return null; }
}

export async function saveGuestSession(inviteToken, guestToken) {
  try { localStorage.setItem(await sessionKey(inviteToken), guestToken); } catch { /* privater Modus */ }
}

export async function clearGuestSession(inviteToken) {
  try { localStorage.removeItem(await sessionKey(inviteToken)); } catch { /* ignore */ }
}

async function call(path, { method = 'GET', body, guestToken } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (guestToken) headers.Authorization = `Guest ${guestToken}`;
  let res;
  try {
    res = await fetch(`${API_BASE_URL}/guest-access${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    const err = new Error('Keine Verbindung. Bitte prüfe deine Internetverbindung.');
    err.status = 0;
    throw err;
  }
  let data = {};
  try { data = await res.json(); } catch { /* leerer Body */ }
  if (!res.ok) {
    const err = new Error(data.error || `Anfrage fehlgeschlagen (${res.status})`);
    err.status = res.status;
    err.code = data.code || null;
    throw err;
  }
  return data;
}

// Absolute URL fuer Datei-Links (API_BASE_URL kann relativ sein).
export function guestFileUrl(relativeUrl) {
  if (!relativeUrl) return '';
  const base = API_BASE_URL.replace(/\/api$/i, '');
  return /^https?:\/\//i.test(base) ? `${base}${relativeUrl}` : relativeUrl;
}

export const guestApi = {
  openInvite: (inviteToken) => call(`/open/${encodeURIComponent(inviteToken)}`),
  join: (inviteToken, name) => call('/join', { method: 'POST', body: { token: inviteToken, name } }),
  getView: (guestToken) => call('/me', { guestToken }),
  vote: (guestToken, status) => call('/me/vote', { method: 'POST', body: { status }, guestToken }),
  addComment: (guestToken, text) => call('/me/comments', { method: 'POST', body: { text }, guestToken }),
  deleteComment: (guestToken, id) => call(`/me/comments/${id}`, { method: 'DELETE', guestToken }),
  addItem: (guestToken, title) => call('/me/items', { method: 'POST', body: { title }, guestToken }),
  deleteItem: (guestToken, id) => call(`/me/items/${id}`, { method: 'DELETE', guestToken }),
  updateItem: (guestToken, id, payload) => call(`/me/items/${id}`, { method: 'PATCH', body: payload, guestToken }),
  votePoll: (guestToken, optionId, vote) => call(`/me/poll/${optionId}`, { method: 'POST', body: { vote: vote === true }, guestToken }),
  addPollOption: (guestToken, label) => call('/me/poll/options', { method: 'POST', body: { label }, guestToken }),
  deletePollOption: (guestToken, optionId) => call(`/me/poll/${optionId}`, { method: 'DELETE', guestToken }),
  updateEvent: (guestToken, payload) => call('/me/event', { method: 'PATCH', body: payload, guestToken }),
  createInvite: (guestToken, payload) => call('/me/invites', { method: 'POST', body: payload, guestToken }),
  leave: (guestToken) => call('/me', { method: 'DELETE', guestToken }),
};
