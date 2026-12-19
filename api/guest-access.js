/**
 * api/guest-access.js – Temporaere Gastzugaenge fuer Termine
 *
 * Organisator (Bearer-JWT, Eigentuemer des Termins):
 *   GET    /api/guest-access/invites?taskId=        Einladungen + Gaeste
 *   POST   /api/guest-access/invites                Link erzeugen (Pro/Team)
 *   PATCH  /api/guest-access/invites/:id            Rechte/Ablauf aendern (Pro/Team)
 *   POST   /api/guest-access/invites/:id/rotate     neuen Link erzeugen, alten ungueltig (Pro/Team)
 *   DELETE /api/guest-access/invites/:id            widerrufen (+ alle Gaeste loeschen)
 *   PATCH  /api/guest-access/guests/:id             Rechte eines Gasts aendern (Pro/Team)
 *   DELETE /api/guest-access/guests/:id             einzelnen Gast entfernen
 *
 * Registrierte Teilnehmer (Bearer-JWT, Zugriff auf den Termin):
 *   GET    /api/guest-access/participants?taskId=   Gaeste in der Teilnehmeruebersicht
 *   GET    /api/guest-access/poll?taskId=           Umfrage zum Termin { enabled, question, multi, options, ... }
 *   PUT    /api/guest-access/poll/settings          { taskId, enabled?, question?, multi?, allow_add? }
 *   POST   /api/guest-access/poll/options           { taskId, label } Antwort hinzufuegen
 *   POST   /api/guest-access/poll/:optionId         { vote } abstimmen
 *   DELETE /api/guest-access/poll/:optionId         Antwort loeschen
 *   POST   /api/guest-access/me/poll/:optionId      { vote } Gast stimmt ab
 *   POST   /api/guest-access/me/poll/options        { label } Gast ergaenzt Antwort (falls erlaubt)
 *   DELETE /api/guest-access/me/poll/:optionId      Gast loescht eigene Antwort
 *   POST   /api/guest-access/me/items               { title } Gast ergaenzt Aufgabe (falls erlaubt)
 *   DELETE /api/guest-access/me/items/:id           Gast loescht eigene Aufgabe
 *   GET    /api/guest-access/items?taskId=          Aufgaben zum Termin { enabled, can_manage, items }
 *   PUT    /api/guest-access/items/settings         { taskId, enabled?, allow_add? } Aufgaben ein-/ausschalten, Ergaenzen erlauben
 *   POST   /api/guest-access/items                  { taskId, title } (nur wenn aktiviert)
 *   PATCH  /api/guest-access/items/:id              { claim?, done?, title? }
 *   DELETE /api/guest-access/items/:id
 *
 * Gast (ohne Account):
 *   GET    /api/guest-access/open/:token            Einladung pruefen (oeffentlich)
 *   POST   /api/guest-access/join                   { token, name } -> Gast-Sitzung
 *                                                   (Name pro Termin eindeutig, sonst 409 name_taken)
 *   (alle folgenden mit "Authorization: Guest <sitzungstoken>")
 *   GET    /api/guest-access/me                     freigegebene Terminansicht
 *   POST   /api/guest-access/me/vote                { status: 'yes'|'no'|null }
 *   POST   /api/guest-access/me/comments            { text }
 *   DELETE /api/guest-access/me/comments/:id
 *   PATCH  /api/guest-access/me/items/:id           { claim?, done? }
 *   PATCH  /api/guest-access/me/event               Termin bearbeiten
 *   POST   /api/guest-access/me/invites             weitere Gaeste einladen
 *   DELETE /api/guest-access/me                     Gastzugang selbst beenden
 *   GET    /api/guest-access/files/:attachmentId?t= Datei (kurzlebiges Token)
 */

const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const { getPool } = require('./_lib/db');
const { verifyToken, cors, getJwtSecret } = require('./_lib/auth');
const { paymentRequired } = require('./_lib/plans');
const { cacheManager } = require('./_lib/cache');
const ga = require('./_lib/guestAccess');
const { notifyTaskVoters } = require('./_lib/voteNotify');

const MAX_ACTIVE_INVITES_PER_TASK = 30;
const MAX_GUESTS_PER_TASK = 100;
const MAX_COMMENT_LENGTH = 2000;
const MAX_ITEMS_PER_TASK = 100;

const ALLOWED_FILE_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/heic',
  'application/pdf', 'text/plain', 'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);
const INLINE_FILE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/heic']);

// ── Link-Vorschau (Open Graph) fuer Gastlinks ────────────────────────
const APP_ORIGIN = (process.env.APP_BASE_URL || 'https://beequ.de').replace(/\/+$/, '');

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

function formatPreviewDate(date, time) {
  if (!date) return '';
  const d = new Date(`${String(date).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return '';
  const day = d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'long', timeZone: 'UTC' });
  return time ? `${day}, ${String(time).slice(0, 5)} Uhr` : day;
}

function buildPreviewMeta(invite, token) {
  const url = `${APP_ORIGIN}/gast/${encodeURIComponent(token)}`;
  let title = 'Du bist eingeladen – tritt als Gast bei';
  let description = 'Zu- oder absagen, abstimmen und mithelfen – ohne Account und ohne App.';
  if (invite) {
    const isTask = invite.task_type === 'task';
    const eventTitle = String(invite.task_title || (isTask ? 'Aufgabe' : 'Termin')).slice(0, 120);
    const organizer = ga.firstName(invite.organizer_name);
    const when = formatPreviewDate(invite.occurrence_date || ga.normalizeDate(invite.task_date), invite.task_time);
    const where = String(invite.task_location || '').trim().slice(0, 60);
    const poll = String(invite.task_poll_question || '').trim().slice(0, 80);
    // Titel: was und von wem – das sieht man in WhatsApp fett ueber dem Text
    title = organizer ? `${organizer} lädt dich ein: ${eventTitle}` : `Einladung: ${eventTitle}`;
    description = [
      [when, where].filter(Boolean).join(' · '),
      poll ? `Umfrage: „${poll}“` : '',
      'Als Gast dabei – ohne Account und ohne App.',
    ].filter(Boolean).join(' · ');
  }
  // Breites Vorschaubild (WhatsApp/iMessage/Telegram zeigen es gross an)
  // ?v= erhoehen, wenn sich das Bild aendert (WhatsApp merkt sich Bilder je URL)
  const image = `${APP_ORIGIN}/og/guest-invite.jpg?v=2`;
  const t = escapeHtml(title);
  const d = escapeHtml(description);
  const u = escapeHtml(url);
  const tags = `<title>${t}</title>
<meta name="description" content="${d}">
<meta name="robots" content="noindex, nofollow">
<meta property="og:type" content="website">
<meta property="og:site_name" content="BeeQu">
<meta property="og:locale" content="de_DE">
<meta property="og:title" content="${t}">
<meta property="og:description" content="${d}">
<meta property="og:url" content="${u}">
<meta property="og:image" content="${escapeHtml(image)}">
<meta property="og:image:type" content="image/jpeg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="BeeQu – Du bist eingeladen">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${t}">
<meta name="twitter:description" content="${d}">
<meta name="twitter:image" content="${escapeHtml(image)}">`;
  return { t, d, u, tags };
}

// Schlichte Seite nur mit Vorschau-Tags (Fallback, falls die App-Huelle fehlt).
function buildPreviewHtml(invite, token) {
  const { t, d, u, tags } = buildPreviewMeta(invite, token);
  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${tags}
</head>
<body>
<h1>${t}</h1>
<p>${d}</p>
<p><a href="${u}">Einladung öffnen</a></p>
</body>
</html>`;
}

// App-Huelle (frontend/dist/index.html) einmal laden und cachen. Sie kommt per
// includeFiles (vercel.json) mit in die Funktion; sonst aus der Live-Seite.
let appShellCache = null;
async function loadAppShell() {
  if (appShellCache && appShellCache.expires > Date.now()) return appShellCache.html;
  let html = null;
  for (const file of [
    path.join(process.cwd(), 'frontend', 'dist', 'index.html'),
    path.join(__dirname, '..', 'frontend', 'dist', 'index.html'),
  ]) {
    try { html = fs.readFileSync(file, 'utf8'); break; } catch { /* naechster Pfad */ }
  }
  if (!html && process.env.VERCEL && process.env.VERCEL_ENV !== 'preview' && typeof fetch === 'function') {
    try {
      const r = await fetch(`${APP_ORIGIN}/index.html`, { headers: { 'user-agent': 'BeeQu-GuestShell' } });
      if (r.ok) html = await r.text();
    } catch { /* Fallback unten */ }
  }
  if (html && /<div id="root">/.test(html)) {
    appShellCache = { html, expires: Date.now() + 5 * 60 * 1000 };
    return html;
  }
  return null;
}

// Gastseite: normale App-Seite, aber mit Einladungs-Vorschau statt der
// allgemeinen App-Beschreibung (WhatsApp & Co. fuehren kein JavaScript aus).
async function buildGuestPageHtml(invite, token) {
  const shell = await loadAppShell();
  if (!shell) return buildPreviewHtml(invite, token);
  const { tags } = buildPreviewMeta(invite, token);
  return shell
    .replace(/<meta\s+name="description"[^>]*>\s*/i, '')
    .replace(/<title>[\s\S]*?<\/title>/i, () => tags);
}

function sendError(res, status, error, extra = {}) {
  return res.status(status).json({ error, ...extra });
}

const INVALID_LINK = 'Dieser Einladungslink ist ungültig, abgelaufen oder wurde widerrufen.';
const SESSION_GONE = 'Dein Gastzugang ist abgelaufen oder wurde beendet.';

const NAME_TAKEN = 'Dieser Name ist bei diesem Termin bereits vergeben. Bitte wähle einen anderen, z. B. mit dem Anfangsbuchstaben deines Nachnamens.';
function nameTaken(res) {
  return sendError(res, 409, NAME_TAKEN, { code: 'name_taken' });
}

// Ein Gastname darf pro Termin nur einmal vorkommen – weder als anderer Gast
// (egal ueber welchen Link) noch als Name eines registrierten Teilnehmers
// (Organisator, Gruppenmitglied, freigegebene Person), damit sich niemand
// als jemand anderes ausgeben kann. Vergleich ohne Gross-/Kleinschreibung.
async function isNameTaken(pool, taskId, name) {
  const { rows } = await pool.query(
    `SELECT 1 FROM task_guests WHERE task_id = $1 AND LOWER(name) = LOWER($2) LIMIT 1`,
    [taskId, name]
  );
  if (rows.length) return true;
  const wanted = name.toLocaleLowerCase('de-DE');
  const participants = await loadParticipants(pool, taskId, null);
  return participants.some((p) => !p.is_guest
    && String(p.name || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase('de-DE') === wanted);
}

function inviteFull(res) {
  return sendError(res, 409,
    'Dieser Einladungslink wurde bereits verwendet. Bitte frag die Person, die dich eingeladen hat, nach einem eigenen Link.',
    { code: 'invite_full' });
}

function itemsDisabled(res) {
  return sendError(res, 409, 'Aufgaben sind für diesen Termin nicht aktiviert.', { code: 'items_disabled' });
}

function toInt(value) {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// ── Organisator-Hilfen ───────────────────────────────────────────────
async function requireOwnedTask(pool, rawTaskId, userId) {
  const ref = await ga.resolveTaskRef(pool, rawTaskId, userId);
  if (!ref) return { status: 404, error: 'Termin nicht gefunden' };
  if (Number(ref.task.user_id) !== Number(userId)) {
    return { status: 403, error: 'Nur der Ersteller des Termins kann Gastzugänge verwalten.' };
  }
  return { ref };
}

async function requireOwnedInvite(pool, inviteId, userId) {
  const { rows } = await pool.query(
    `SELECT i.*, t.user_id AS owner_id
       FROM task_guest_invites i JOIN tasks t ON t.id = i.task_id
      WHERE i.id = $1`,
    [inviteId]
  );
  const invite = rows[0];
  if (!invite || Number(invite.owner_id) !== Number(userId)) return null;
  return invite;
}

function guestUpgradeRequired(res) {
  return paymentRequired(res, {
    feature: 'guestAccess',
    message: 'Gastzugänge sind ab dem Pro-Plan verfügbar. Upgrade auf Pro, um Gäste ohne Account einzuladen.',
  });
}

function clampMaxGuests(value, cap = 50) {
  const n = toInt(value) || 1;
  return Math.min(Math.max(n, 1), cap);
}

function cleanLabel(raw) {
  const s = String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  return s || null;
}

async function createInvite(pool, { taskId, occurrenceDate, createdByUserId, createdByGuestId, label, permissions, maxGuests, expiresAt }) {
  const { rows: countRows } = await pool.query(
    `SELECT COUNT(*)::int AS n FROM task_guest_invites WHERE task_id = $1 AND expires_at > NOW()`,
    [taskId]
  );
  if (countRows[0].n >= MAX_ACTIVE_INVITES_PER_TASK) {
    return { status: 409, error: `Maximal ${MAX_ACTIVE_INVITES_PER_TASK} aktive Einladungen pro Termin.` };
  }
  const token = ga.generateToken();
  const { rows } = await pool.query(
    `INSERT INTO task_guest_invites
       (task_id, occurrence_date, token_hash, created_by_user_id, created_by_guest_id, label, permissions, max_guests, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
     RETURNING id, task_id, occurrence_date, label, permissions, max_guests, expires_at, created_at`,
    [taskId, occurrenceDate, ga.hashToken(token), createdByUserId, createdByGuestId || null, label,
      JSON.stringify(permissions), maxGuests, expiresAt.toISOString()]
  );
  return { invite: rows[0], token };
}

async function listInvitesForTask(pool, taskId, occurrenceDate) {
  const { rows: invites } = await pool.query(
    `SELECT i.id, i.label, i.permissions, i.max_guests, i.expires_at, i.created_at,
            i.occurrence_date, cg.name AS created_by_guest_name
       FROM task_guest_invites i
       LEFT JOIN task_guests cg ON cg.id = i.created_by_guest_id
      WHERE i.task_id = $1
        AND i.occurrence_date IS NOT DISTINCT FROM $2::date
        AND i.expires_at > NOW()
      ORDER BY i.created_at DESC`,
    [taskId, occurrenceDate]
  );
  if (!invites.length) return [];
  const { rows: guests } = await pool.query(
    `SELECT g.id, g.invite_id, g.name, g.avatar_color, g.permissions, g.expires_at,
            g.created_at, g.last_seen_at, v.status AS rsvp
       FROM task_guests g
       LEFT JOIN task_votes v ON v.guest_id = g.id
      WHERE g.invite_id = ANY($1::int[]) AND g.expires_at > NOW()
      ORDER BY g.created_at ASC`,
    [invites.map((i) => i.id)]
  );
  return invites.map((inv) => ({
    ...inv,
    permissions: ga.sanitizePermissions(inv.permissions, {}),
    guests: guests
      .filter((g) => g.invite_id === inv.id)
      .map((g) => ({ ...g, permissions: ga.sanitizePermissions(g.permissions, {}) })),
  }));
}

// ── Teilnehmer (registriert + Gaeste) ────────────────────────────────
// Profilbild registrierter Nutzer (Alias u), ausser bei Sichtbarkeit "nobody".
const AVATAR_SQL = `CASE WHEN u.profile_visibility = 'nobody' THEN NULL ELSE u.avatar_url END`;

async function loadParticipants(pool, taskId, occurrenceDate, { forGuestId = null } = {}) {
  const { rows: taskRows } = await pool.query(
    `SELECT t.user_id, u.name, u.avatar_color, ${AVATAR_SQL} AS avatar_url FROM tasks t LEFT JOIN users u ON u.id = t.user_id WHERE t.id = $1`,
    [taskId]
  );
  const owner = taskRows[0];
  const people = new Map(); // user_id -> entry

  if (owner) {
    people.set(Number(owner.user_id), {
      key: `u${owner.user_id}`, name: owner.name || 'Organisator', color: owner.avatar_color || '#007AFF', avatar_url: owner.avatar_url || null,
      kind: 'organizer', is_guest: false,
    });
  }

  const { rows: members } = await pool.query(
    `SELECT DISTINCT u.id, u.name, u.avatar_color, ${AVATAR_SQL} AS avatar_url
       FROM group_tasks gt
       JOIN group_members gm ON gm.group_id = gt.group_id
       JOIN users u ON u.id = gm.user_id
       LEFT JOIN group_subgroup_members gsm ON gsm.subgroup_id = gt.subgroup_id AND gsm.user_id = gm.user_id
      WHERE gt.task_id = $1 AND (gt.subgroup_id IS NULL OR gsm.user_id IS NOT NULL)
      LIMIT 300`,
    [taskId]
  ).catch(() => ({ rows: [] }));
  const { rows: shared } = await pool.query(
    `SELECT u.id, u.name, u.avatar_color, ${AVATAR_SQL} AS avatar_url
       FROM task_permissions tp JOIN users u ON u.id = tp.user_id
      WHERE tp.task_id = $1 AND tp.can_view = true
      LIMIT 300`,
    [taskId]
  ).catch(() => ({ rows: [] }));
  for (const m of [...members, ...shared]) {
    if (people.has(Number(m.id))) continue;
    people.set(Number(m.id), {
      key: `u${m.id}`, name: m.name || 'Mitglied', color: m.avatar_color || '#007AFF', avatar_url: m.avatar_url || null,
      kind: 'member', is_guest: false,
    });
  }

  const { rows: votes } = await pool.query(
    `SELECT user_id, guest_id, status FROM task_votes
      WHERE task_id = $1 AND (($2::date IS NULL AND occurrence_date IS NULL) OR occurrence_date = $2::date)`,
    [taskId, occurrenceDate]
  );
  const userVote = new Map();
  const guestVote = new Map();
  for (const v of votes) {
    if (v.guest_id) guestVote.set(Number(v.guest_id), v.status);
    else if (v.user_id) userVote.set(Number(v.user_id), v.status);
  }

  const registered = [...people.entries()].map(([uid, p]) => ({ ...p, rsvp: userVote.get(uid) || null }));

  const { rows: guests } = await pool.query(
    `SELECT g.id, g.name, g.avatar_color
       FROM task_guests g JOIN task_guest_invites i ON i.id = g.invite_id
      WHERE g.task_id = $1 AND g.expires_at > NOW() AND i.expires_at > NOW()
        AND i.occurrence_date IS NOT DISTINCT FROM $2::date
      ORDER BY g.created_at ASC`,
    [taskId, occurrenceDate]
  );
  const guestEntries = guests.map((g) => ({
    key: `g${g.id}`, name: g.name, color: g.avatar_color, kind: 'guest', is_guest: true,
    rsvp: guestVote.get(Number(g.id)) || null,
    is_me: forGuestId != null && Number(g.id) === Number(forGuestId),
  }));

  return [...registered, ...guestEntries];
}

// ── Aufgaben zum Termin ──────────────────────────────────────────────
// Darf der Nutzer die Aufgaben dieses Termins verwalten? Gleiche Regel wie
// beim Bearbeiten des Termins: Gruppen-Termin -> Gruppenrolle
// (tasks.js canEditGroupTask), sonst Ersteller oder Freigabe mit Bearbeiten.
async function canManageEventItems(pool, ref, userId) {
  const isOwner = Number(ref.task.user_id) === Number(userId);
  try {
    const { rows } = await pool.query(
      `SELECT 1 FROM group_tasks gt
         JOIN group_members gm ON gm.group_id = gt.group_id AND gm.user_id = $2
        WHERE gt.task_id = $1
        LIMIT 1`,
      [ref.taskId, userId]
    );
    if (rows.length > 0) {
      const { canEditGroupTask } = require('./tasks');
      if (typeof canEditGroupTask === 'function') {
        const check = await canEditGroupTask(pool, ref.taskId, userId);
        return check?.allowed === true;
      }
    }
  } catch (err) {
    console.warn('[guest-access] group permission check failed:', err.message);
  }
  return isOwner || ref.task.perm_can_edit === true;
}

async function loadItems(pool, taskId, occurrenceDate, viewer) {
  const { rows } = await pool.query(
    `SELECT it.id, it.title, it.done, it.done_at, it.created_at,
            it.assigned_user_id, it.assigned_guest_id, it.created_by_user_id, it.created_by_guest_id,
            au.name AS assigned_user_name, au.avatar_color AS assigned_user_color, ${AVATAR_SQL.replace(/\bu\./g, 'au.')} AS assigned_user_avatar_url,
            ag.name AS assigned_guest_name, ag.avatar_color AS assigned_guest_color
       FROM task_event_items it
       LEFT JOIN users au ON au.id = it.assigned_user_id
       LEFT JOIN task_guests ag ON ag.id = it.assigned_guest_id
      WHERE it.task_id = $1 AND it.occurrence_date IS NOT DISTINCT FROM $2::date
      ORDER BY it.done ASC, it.created_at ASC`,
    [taskId, occurrenceDate]
  );
  return rows.map((it) => {
    const assignee = it.assigned_user_id
      ? {
        name: it.assigned_user_name || 'Mitglied', color: it.assigned_user_color || '#007AFF', is_guest: false,
        avatar_url: it.assigned_user_avatar_url || null,
      }
      : it.assigned_guest_id
        ? { name: it.assigned_guest_name, color: it.assigned_guest_color, is_guest: true }
        : null;
    const mine = viewer.guestId
      ? Number(it.assigned_guest_id) === Number(viewer.guestId)
      : Number(it.assigned_user_id) === Number(viewer.userId);
    const out = {
      id: it.id, title: it.title, done: it.done, done_at: it.done_at, assignee, is_mine: !!(assignee && mine),
    };
    if (!viewer.guestId) {
      out.can_delete = viewer.isOwner || Number(it.created_by_user_id) === Number(viewer.userId);
    } else {
      out.can_delete = it.created_by_guest_id != null && Number(it.created_by_guest_id) === Number(viewer.guestId);
    }
    return out;
  });
}

// ── Umfrage zum Termin ───────────────────────────────────────────────
const MAX_POLL_OPTIONS = 20;
const MAX_POLL_OPTION_LENGTH = 120;
const MAX_POLL_QUESTION_LENGTH = 200;

function pollDisabled(res) {
  return sendError(res, 409, 'Die Umfrage ist für diesen Termin nicht aktiviert.', { code: 'poll_disabled' });
}

// Liefert die Umfrage eines Termin(-Vorkommens) fuer einen Betrachter.
//   viewer: { userId } oder { guestId }, canManage (Antworten anderer
//   loeschen), showNames (Gaeste ohne Teilnehmer-Recht sehen nur Zahlen).
async function loadPoll(pool, task, taskId, occurrenceDate, viewer) {
  const base = {
    enabled: task.enable_event_poll === true,
    question: task.event_poll_question || '',
    multi: task.event_poll_multi === true,
    allow_add: task.event_poll_allow_add !== false,
    options: [],
    voter_count: 0,
  };
  if (!base.enabled) return base;

  const { rows: options } = await pool.query(
    `SELECT id, label, created_by_user_id, created_by_guest_id
       FROM task_poll_options
      WHERE task_id = $1 AND occurrence_date IS NOT DISTINCT FROM $2::date
      ORDER BY created_at ASC, id ASC`,
    [taskId, occurrenceDate]
  );
  const { rows: votes } = await pool.query(
    `SELECT v.option_id, v.user_id, v.guest_id,
            u.name AS user_name, u.avatar_color AS user_color, ${AVATAR_SQL} AS user_avatar_url,
            g.name AS guest_name, g.avatar_color AS guest_color
       FROM task_poll_votes v
       JOIN task_poll_options o ON o.id = v.option_id
       LEFT JOIN users u ON u.id = v.user_id
       LEFT JOIN task_guests g ON g.id = v.guest_id
      WHERE o.task_id = $1 AND o.occurrence_date IS NOT DISTINCT FROM $2::date
      ORDER BY v.created_at ASC, v.id ASC`,
    [taskId, occurrenceDate]
  );

  const showNames = viewer.showNames !== false;
  const voterKeys = new Set();
  const byOption = new Map();
  for (const v of votes) {
    const key = v.user_id ? `u${v.user_id}` : `g${v.guest_id}`;
    voterKeys.add(key);
    const isMe = viewer.guestId
      ? Number(v.guest_id) === Number(viewer.guestId)
      : (v.user_id != null && Number(v.user_id) === Number(viewer.userId));
    const entry = byOption.get(v.option_id) || { count: 0, mine: false, voters: [] };
    entry.count += 1;
    if (isMe) entry.mine = true;
    if (showNames || isMe) {
      entry.voters.push(v.user_id
        ? { name: v.user_name || 'Mitglied', color: v.user_color || '#007AFF', avatar_url: v.user_avatar_url || null, is_guest: false, is_me: isMe }
        : { name: ga.firstName(v.guest_name) || 'Gast', color: v.guest_color || '#8E8E93', avatar_url: null, is_guest: true, is_me: isMe });
    }
    byOption.set(v.option_id, entry);
  }

  base.voter_count = voterKeys.size;
  base.options = options.map((o) => {
    const e = byOption.get(o.id) || { count: 0, mine: false, voters: [] };
    const out = { id: o.id, label: o.label, count: e.count, mine: e.mine, voters: e.voters };
    if (!viewer.guestId) {
      out.can_delete = viewer.canManage === true
        || (o.created_by_user_id != null && Number(o.created_by_user_id) === Number(viewer.userId));
    } else {
      // Gaeste duerfen nur ihre eigene Antwort wieder loeschen
      out.can_delete = o.created_by_guest_id != null && Number(o.created_by_guest_id) === Number(viewer.guestId);
    }
    return out;
  });
  return base;
}

// Stimme setzen/entfernen. Bei Einzelauswahl ersetzt eine neue Stimme die
// bisherige des Waehlers in derselben Umfrage (wie bei WhatsApp).
async function castPollVote(pool, option, { userId = null, guestId = null }, vote, multi) {
  const col = userId ? 'user_id' : 'guest_id';
  const who = userId || guestId;
  // Schnelles Umklicken schickt mehrere Anfragen parallel. Ohne Sperre koennten
  // bei Einzelauswahl zwei Stimmen gleichzeitig bestehen bleiben. Daher je
  // Abstimmendem und Umfrage nacheinander in einer Transaktion.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext('poll_vote:' || $1::text || ':' || $2::text || ':' || $3::text))`,
      [col, String(who), String(option.task_id)]
    );
    if (!vote) {
      await client.query(`DELETE FROM task_poll_votes WHERE option_id = $1 AND ${col} = $2`, [option.id, who]);
    } else {
      if (!multi) {
        // Vergleich der Vorkommen direkt in der DB (kein Datum durch JS reichen,
        // sonst kann die Zeitzone den Tag verschieben).
        await client.query(
          `DELETE FROM task_poll_votes v
            USING task_poll_options o, task_poll_options cur
            WHERE cur.id = $2
              AND v.option_id = o.id AND v.${col} = $1 AND o.id <> cur.id
              AND o.task_id = cur.task_id
              AND o.occurrence_date IS NOT DISTINCT FROM cur.occurrence_date`,
          [who, option.id]
        );
      }
      // schon abgestimmt -> nichts zu tun
      await client.query(
        `INSERT INTO task_poll_votes (option_id, ${col}) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [option.id, who]
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

function cleanPollText(raw, max) {
  return String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, max + 1);
}

async function loadComments(pool, taskId, occurrenceDate, viewerGuestId) {
  const { rows } = await pool.query(
    `SELECT c.id, c.emoji, c.text, c.created_at, c.guest_id,
            COALESCE(u.name, g.name) AS author,
            COALESCE(u.avatar_color, g.avatar_color) AS author_color,
            ${AVATAR_SQL} AS author_avatar_url
       FROM task_comments c
       LEFT JOIN users u ON u.id = c.user_id
       LEFT JOIN task_guests g ON g.id = c.guest_id
      WHERE c.task_id = $1
        AND (($2::date IS NULL AND c.occurrence_date IS NULL) OR c.occurrence_date = $2::date)
        AND (c.user_id IS NOT NULL OR g.id IS NOT NULL)
      ORDER BY c.created_at ASC
      LIMIT 500`,
    [taskId, occurrenceDate]
  );
  return rows.map((c) => ({
    id: c.id,
    emoji: c.emoji,
    text: c.text,
    created_at: c.created_at,
    author: c.author || 'Nutzer',
    author_color: c.author_color || '#8E8E93',
    author_avatar_url: c.author_avatar_url || null,
    is_guest: c.guest_id != null,
    is_mine: viewerGuestId != null && Number(c.guest_id) === Number(viewerGuestId),
  }));
}

function signGuestFileToken(guestId, attachmentId) {
  return jwt.sign({ sub: guestId, a: attachmentId }, getJwtSecret(), { expiresIn: '15m', audience: 'guest-file' });
}

// Vollstaendige Gastansicht – nur Bereiche, die der Gast sehen darf.
async function buildGuestView(pool, guest) {
  const taskId = guest.task_id;
  const occ = guest.occurrence_date;
  const { rows } = await pool.query(
    `SELECT t.id, t.title, t.description, t.date, t.date_end, t.time, t.time_end, t.location, t.type,
            t.recurrence_rule, t.enable_group_rsvp, t.enable_event_items, t.event_items_allow_add,
            t.enable_event_poll, t.event_poll_question, t.event_poll_multi, t.event_poll_allow_add,
            u.name AS organizer_name
       FROM tasks t LEFT JOIN users u ON u.id = t.user_id
      WHERE t.id = $1`,
    [taskId]
  );
  const t = rows[0];
  if (!t) return null;
  const perms = guest.permissions;

  const view = {
    guest: {
      id: guest.id, name: guest.name, color: guest.avatar_color,
      permissions: perms, expires_at: guest.expires_at,
    },
    event: {
      title: t.title,
      description: t.description || '',
      date: occ || ga.normalizeDate(t.date),
      date_end: occ ? null : ga.normalizeDate(t.date_end),
      time: t.time ? String(t.time).slice(0, 5) : null,
      time_end: t.time_end ? String(t.time_end).slice(0, 5) : null,
      location: t.location || '',
      type: t.type || 'event',
      organizer_name: ga.firstName(t.organizer_name),
      is_recurring_occurrence: !!occ,
    },
  };

  // Jeder Bereich: "ansehen" zeigt ihn, "mitmachen" erlaubt die Aktion
  // (geprueft in den /me-Routen). Die App blendet Aktionen ohne Recht aus.
  const rsvpVisible = perms.view_rsvp && t.enable_group_rsvp === true;
  if (perms.view_participants || rsvpVisible) {
    const participants = await loadParticipants(pool, taskId, occ, { forGuestId: guest.id });
    const me = participants.find((p) => p.is_me);
    // Abstimmung nur, wenn sie am Termin aktiviert ist (wie in der App).
    if (rsvpVisible) view.rsvp = {
      my_vote: me?.rsvp || null,
      yes_count: participants.filter((p) => p.rsvp === 'yes').length,
      no_count: participants.filter((p) => p.rsvp === 'no').length,
    };
    if (perms.view_participants) {
      view.participants = participants.map(({ key, name, color, avatar_url, kind, is_guest, rsvp, is_me }) => ({
        // Zu-/Absage einzelner Personen nur mit "Zu-/Absage ansehen"
        key, name, color, avatar_url: avatar_url || null, kind, is_guest, rsvp: rsvpVisible ? rsvp : null, is_me: !!is_me,
      }));
    }
  }

  if (perms.view_comments) {
    view.comments = await loadComments(pool, taskId, occ, guest.id);
  }

  // Aufgaben sind wie die Abstimmung optional: nur wenn fuer den Termin aktiviert.
  if (perms.view_items && t.enable_event_items === true) {
    view.items = await loadItems(pool, taskId, occ, { guestId: guest.id });
    view.items_allow_add = t.event_items_allow_add !== false;
  }

  // Umfrage: sehen mit "view_poll", abstimmen mit "vote_poll"; Namen der
  // Abstimmenden nur mit "Teilnehmer sehen", sonst nur die Zahlen.
  if (t.enable_event_poll === true && perms.view_poll) {
    view.poll = await loadPoll(pool, t, taskId, occ, { guestId: guest.id, showNames: perms.view_participants === true });
  }

  if (perms.view_notes) {
    // Nur Notizen des Organisators, die er mit genau diesem Termin verknuepft hat.
    const { rows: notes } = await pool.query(
      `SELECT n.id, n.title, n.content, n.updated_at
         FROM notes n
        WHERE n.linked_task_id::text = $1::text AND n.user_id = $2
        ORDER BY n.updated_at DESC NULLS LAST
        LIMIT 20`,
      [taskId, guest.owner_id]
    ).catch(() => ({ rows: [] }));
    view.notes = notes.map((n) => ({
      id: n.id, title: n.title || 'Notiz', text: ga.stripHtml(n.content).slice(0, 10000), updated_at: n.updated_at,
    }));
  }

  if (perms.view_files) {
    const { rows: files } = await pool.query(
      `SELECT id, file_name, file_type, file_size, created_at
         FROM task_attachments WHERE task_id = $1 ORDER BY created_at ASC`,
      [taskId]
    ).catch(() => ({ rows: [] }));
    view.files = files.map((f) => ({
      id: f.id, file_name: f.file_name, file_type: f.file_type, file_size: f.file_size,
      url: `/api/guest-access/files/${f.id}?t=${signGuestFileToken(guest.id, f.id)}`,
    }));
  }

  return view;
}

// ── Validierung fuer Termin-Bearbeitung ──────────────────────────────
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

function buildEventUpdate(body) {
  const sets = [];
  const values = [];
  const add = (col, val) => { values.push(val); sets.push(`${col} = $${values.length}`); };
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);

  if (has('title')) {
    const title = String(body.title ?? '').trim();
    if (!title || title.length > 500) return { error: 'Titel muss 1–500 Zeichen lang sein' };
    add('title', title);
  }
  if (has('description')) {
    const d = String(body.description ?? '');
    if (d.length > 5000) return { error: 'Beschreibung ist zu lang' };
    add('description', d);
  }
  if (has('location')) {
    const l = String(body.location ?? '').trim();
    if (l.length > 500) return { error: 'Ort ist zu lang' };
    add('location', l || null);
  }
  for (const key of ['date', 'date_end']) {
    if (!has(key)) continue;
    const v = body[key];
    if (v === null || v === '') { if (key === 'date') return { error: 'Datum ist erforderlich' }; add(key, null); continue; }
    if (!DATE_RE.test(String(v)) || Number.isNaN(new Date(`${v}T00:00:00Z`).getTime())) return { error: 'Ungültiges Datum' };
    add(key, String(v));
  }
  for (const key of ['time', 'time_end']) {
    if (!has(key)) continue;
    const v = body[key];
    if (v === null || v === '') { add(key, null); continue; }
    if (!TIME_RE.test(String(v))) return { error: 'Ungültige Uhrzeit' };
    add(key, String(v).slice(0, 5));
  }
  if (!sets.length) return { error: 'Keine Änderungen' };
  return { sets, values };
}

// ── Handler ──────────────────────────────────────────────────────────
module.exports = async function handler(req, res) {
  cors(res);
  // Gast-Sitzungen laufen ueber einen eigenen Authorization-Typ.
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const segments = String(req.query.__path || '').split('/').filter(Boolean);
  const [s0, s1, s2] = segments;
  const body = req.body && typeof req.body === 'object' ? req.body : {};

  let pool;
  try {
    pool = getPool();
    await ga.ensureGuestSchema(pool);
    ga.maybePurge(pool);
  } catch (err) {
    console.error('[guest-access] init failed:', err);
    if ((s0 === 'page' || s0 === 'preview') && s1) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(200).send(s0 === 'page' ? await buildGuestPageHtml(null, s1) : buildPreviewHtml(null, s1));
    }
    return sendError(res, 503, 'Gastzugänge sind gerade nicht verfügbar.');
  }

  const ip = ga.clientIp(req);

  try {
    // ════════════════ Oeffentlich: Datei-Download fuer Gaeste ════════════
    if (s0 === 'files' && s1 && req.method === 'GET') {
      const attachmentId = toInt(s1);
      let claims;
      try {
        claims = jwt.verify(String(req.query.t || ''), getJwtSecret(), { audience: 'guest-file' });
      } catch {
        return sendError(res, 401, 'Link abgelaufen. Bitte lade die Seite neu.');
      }
      if (!attachmentId || Number(claims.a) !== attachmentId) return sendError(res, 403, 'Keine Berechtigung');
      // Gast muss weiterhin aktiv sein und Dateien sehen duerfen.
      const { rows: gRows } = await pool.query(
        `SELECT g.task_id, g.permissions FROM task_guests g
           JOIN task_guest_invites i ON i.id = g.invite_id
          WHERE g.id = $1 AND g.expires_at > NOW() AND i.expires_at > NOW()`,
        [claims.sub]
      );
      const g = gRows[0];
      if (!g || !ga.sanitizePermissions(g.permissions, {}).view_files) return sendError(res, 403, 'Keine Berechtigung');
      const { rows } = await pool.query(
        'SELECT file_name, file_type, file_data FROM task_attachments WHERE id = $1 AND task_id = $2',
        [attachmentId, g.task_id]
      );
      if (!rows.length) return sendError(res, 404, 'Datei nicht gefunden');
      const file = rows[0];
      const buffer = Buffer.from(file.file_data, 'base64');
      const safeType = ALLOWED_FILE_TYPES.has(file.file_type) ? file.file_type : 'application/octet-stream';
      res.setHeader('Content-Type', safeType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'");
      res.setHeader('Content-Disposition', `${INLINE_FILE_TYPES.has(safeType) ? 'inline' : 'attachment'}; filename="${encodeURIComponent(file.file_name)}"`);
      res.setHeader('Content-Length', buffer.length);
      return res.status(200).send(buffer);
    }

    // ════════════════ Oeffentlich: Link-Vorschau (WhatsApp, iMessage …) ══
    // vercel.json leitet /gast/:token hierher (page): die normale App-Seite mit
    // Einladungs-Vorschau im <head>. preview = nur die Vorschau-Tags.
    // Enthaelt nur, was der Link ohnehin zeigt.
    if ((s0 === 'page' || s0 === 'preview') && s1 && (req.method === 'GET' || req.method === 'HEAD')) {
      let invite = null;
      if (!(await ga.isRateLimited(pool, `preview:${ip}`, 120, 600))) {
        invite = await ga.loadInviteByToken(pool, s1).catch(() => null);
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      return res.status(200).send(s0 === 'page' ? await buildGuestPageHtml(invite, s1) : buildPreviewHtml(invite, s1));
    }

    // ════════════════ Oeffentlich: Einladung oeffnen / beitreten ════════
    if (s0 === 'open' && s1 && req.method === 'GET') {
      if (await ga.isRateLimited(pool, `pub:${ip}`, 60, 600)) {
        return sendError(res, 429, 'Zu viele Versuche. Bitte warte ein paar Minuten.');
      }
      const invite = await ga.loadInviteByToken(pool, s1);
      if (!invite) return sendError(res, 404, INVALID_LINK, { code: 'invalid_link' });
      return res.json({
        invite: {
          title: invite.task_title,
          type: invite.task_type || 'event',
          date: invite.occurrence_date || ga.normalizeDate(invite.task_date),
          time: invite.task_time ? String(invite.task_time).slice(0, 5) : null,
          organizer_name: ga.firstName(invite.organizer_name),
          label: invite.label || null,
          expires_at: invite.expires_at,
          is_full: invite.guest_count >= invite.max_guests,
        },
      });
    }

    if (s0 === 'join' && !s1 && req.method === 'POST') {
      if (await ga.isRateLimited(pool, `pub:${ip}`, 60, 600)) {
        return sendError(res, 429, 'Zu viele Versuche. Bitte warte ein paar Minuten.');
      }
      const token = String(body.token || '');
      if (await ga.isRateLimited(pool, `join:${ip}:${ga.hashToken(token).slice(0, 16)}`, 10, 600)) {
        return sendError(res, 429, 'Zu viele Versuche. Bitte warte ein paar Minuten.');
      }
      const invite = await ga.loadInviteByToken(pool, token);
      if (!invite) return sendError(res, 404, INVALID_LINK, { code: 'invalid_link' });
      const parsed = ga.sanitizeGuestName(body.name);
      if (parsed.error) return sendError(res, 400, parsed.error);

      // Ein Name ist pro Termin eindeutig und wird nie "uebernommen": Wer
      // einen vergebenen Namen eingibt, bekommt KEINEN Zugriff auf den
      // bestehenden Gast, sondern muss einen anderen Namen waehlen.
      // Abgelaufene Gaeste dieses Termins zuerst entfernen, damit ihr Name
      // wieder frei ist (sonst erst beim naechsten Purge).
      await pool.query(
        `DELETE FROM task_guests g USING task_guest_invites i
          WHERE i.id = g.invite_id AND g.task_id = $1 AND (g.expires_at <= NOW() OR i.expires_at <= NOW())`,
        [invite.task_id]
      );
      // Volle Links zuerst abweisen: Ein verbrauchter persoenlicher Link darf
      // nicht zum Durchprobieren von Namen taugen.
      if (invite.guest_count >= invite.max_guests) return inviteFull(res);
      if (await isNameTaken(pool, invite.task_id, parsed.name)) return nameTaken(res);

      const { rows: taskCount } = await pool.query(
        `SELECT COUNT(*)::int AS n FROM task_guests WHERE task_id = $1 AND expires_at > NOW()`,
        [invite.task_id]
      );
      if (taskCount[0].n >= MAX_GUESTS_PER_TASK) {
        return sendError(res, 409, 'Für diesen Termin sind keine weiteren Gäste möglich.');
      }

      // Neuen Gast anlegen – Kapazitaet atomar im INSERT geprueft, Namens-
      // Eindeutigkeit durch uq_task_guests_task_name (auch bei Parallelitaet).
      let guestRow;
      try {
        guestRow = (await pool.query(
          `INSERT INTO task_guests (invite_id, task_id, name, avatar_color, permissions, expires_at)
           SELECT $1, $2, $3, $4, $5::jsonb, $6
            WHERE (SELECT COUNT(*) FROM task_guests WHERE invite_id = $1 AND expires_at > NOW()) < $7
           RETURNING id, name, avatar_color, permissions, expires_at`,
          [invite.id, invite.task_id, parsed.name, ga.pickGuestColor(`${invite.task_id}:${parsed.name.toLowerCase()}`),
            JSON.stringify(invite.permissions), invite.expires_at, invite.max_guests]
        )).rows[0];
      } catch (err) {
        if (err.code === '23505') return nameTaken(res); // paralleler Beitritt mit gleichem Namen
        throw err;
      }
      if (!guestRow) return inviteFull(res);

      const sessionToken = ga.generateToken();
      await pool.query(
        `INSERT INTO task_guest_sessions (guest_id, token_hash) VALUES ($1, $2)`,
        [guestRow.id, ga.hashToken(sessionToken)]
      );
      // Pro Gast hoechstens 5 Geraete-Sitzungen behalten.
      await pool.query(
        `DELETE FROM task_guest_sessions WHERE guest_id = $1 AND id NOT IN (
           SELECT id FROM task_guest_sessions WHERE guest_id = $1 ORDER BY created_at DESC LIMIT 5)`,
        [guestRow.id]
      );
      return res.status(201).json({
        guest_token: sessionToken,
        guest: { id: guestRow.id, name: guestRow.name, expires_at: guestRow.expires_at },
      });
    }

    // ════════════════ Gast-Sitzung ══════════════════════════════════════
    if (s0 === 'me') {
      const token = ga.readGuestToken(req);
      if (!token) return sendError(res, 401, SESSION_GONE, { code: 'guest_session_invalid' });
      if (await ga.isRateLimited(pool, `guestip:${ip}`, 300, 60)) {
        return sendError(res, 429, 'Zu viele Anfragen. Bitte kurz warten.');
      }
      const guest = await ga.loadGuestBySession(pool, token);
      if (!guest) return sendError(res, 401, SESSION_GONE, { code: 'guest_session_invalid' });
      if (await ga.isRateLimited(pool, `guest:${guest.id}`, 120, 60)) {
        return sendError(res, 429, 'Zu viele Anfragen. Bitte kurz warten.');
      }
      const perms = guest.permissions;
      const occ = guest.occurrence_date;

      // GET /me
      if (!s1 && req.method === 'GET') {
        const view = await buildGuestView(pool, guest);
        if (!view) return sendError(res, 404, INVALID_LINK);
        return res.json(view);
      }

      // DELETE /me – Gast beendet seinen Zugang selbst (Daten werden geloescht)
      if (!s1 && req.method === 'DELETE') {
        await pool.query('DELETE FROM task_guests WHERE id = $1', [guest.id]);
        return res.json({ ok: true });
      }

      // POST /me/vote
      if (s1 === 'vote' && req.method === 'POST') {
        if (!perms.vote) return sendError(res, 403, 'Du darfst nicht zu- oder absagen.');
        if (guest.enable_group_rsvp !== true) return sendError(res, 409, 'Die Abstimmung ist für diesen Termin nicht aktiviert.');
        const status = body.status == null ? null : String(body.status).toLowerCase();
        if (status !== null && status !== 'yes' && status !== 'no') return sendError(res, 400, 'Ungültiger Status');
        await pool.query(`DELETE FROM task_votes WHERE guest_id = $1`, [guest.id]);
        if (status) {
          await pool.query(
            `INSERT INTO task_votes (task_id, guest_id, status, occurrence_date) VALUES ($1, $2, $3, $4)`,
            [guest.task_id, guest.id, status, occ]
          );
        }
        await cacheManager.invalidateByEvent(String(guest.owner_id), 'task_updated').catch(() => {});
        await notifyTaskVoters(pool, guest.task_id);
        return res.json(await buildGuestView(pool, guest));
      }

      // POST /me/comments
      if (s1 === 'comments' && !s2 && req.method === 'POST') {
        if (!perms.comment) return sendError(res, 403, 'Du darfst keine Kommentare schreiben.');
        const text = String(body.text ?? '').trim();
        if (!text) return sendError(res, 400, 'Kommentar ist leer');
        if (text.length > MAX_COMMENT_LENGTH) return sendError(res, 400, 'Kommentar ist zu lang');
        if (await ga.isRateLimited(pool, `guestcomment:${guest.id}`, 20, 600)) {
          return sendError(res, 429, 'Du hast gerade sehr viele Kommentare geschrieben. Bitte kurz warten.');
        }
        await pool.query(
          `INSERT INTO task_comments (task_id, guest_id, emoji, text, occurrence_date) VALUES ($1, $2, $3, $4, $5)`,
          [guest.task_id, guest.id, '💬', text, occ]
        );
        return res.status(201).json({ comments: await loadComments(pool, guest.task_id, occ, guest.id) });
      }

      // DELETE /me/comments/:id – nur eigene
      if (s1 === 'comments' && s2 && req.method === 'DELETE') {
        if (!perms.comment) return sendError(res, 403, 'Keine Berechtigung');
        const { rowCount } = await pool.query(
          `DELETE FROM task_comments WHERE id = $1 AND guest_id = $2`,
          [toInt(s2), guest.id]
        );
        if (!rowCount) return sendError(res, 404, 'Kommentar nicht gefunden');
        return res.json({ comments: await loadComments(pool, guest.task_id, occ, guest.id) });
      }

      // POST /me/poll/:optionId  { vote: bool } – in der Umfrage abstimmen
      // POST /me/poll/options { label } – Antwort ergaenzen, wenn der
      // Organisator "Teilnehmer duerfen Antworten ergaenzen" erlaubt.
      if (s1 === 'poll' && s2 === 'options' && segments.length === 3 && req.method === 'POST') {
        if (!perms.vote_poll) return sendError(res, 403, 'Du darfst an dieser Umfrage nicht teilnehmen.');
        if (guest.enable_event_poll !== true) return pollDisabled(res);
        if (guest.event_poll_allow_add === false) {
          return sendError(res, 403, 'Nur der Organisator kann Antworten hinzufügen.');
        }
        if (await ga.isRateLimited(pool, `guestpoll:${guest.id}`, 20, 600)) {
          return sendError(res, 429, 'Zu viele neue Antworten. Bitte warte ein paar Minuten.');
        }
        const label = cleanPollText(body.label, MAX_POLL_OPTION_LENGTH);
        if (!label || label.length > MAX_POLL_OPTION_LENGTH) {
          return sendError(res, 400, `Antwort muss 1–${MAX_POLL_OPTION_LENGTH} Zeichen lang sein`);
        }
        const { rows: cnt } = await pool.query(
          `SELECT COUNT(*)::int AS n FROM task_poll_options WHERE task_id = $1 AND occurrence_date IS NOT DISTINCT FROM $2::date`,
          [guest.task_id, occ]
        );
        if (cnt[0].n >= MAX_POLL_OPTIONS) return sendError(res, 409, `Maximal ${MAX_POLL_OPTIONS} Antworten pro Umfrage.`);
        await pool.query(
          `INSERT INTO task_poll_options (task_id, occurrence_date, label, created_by_guest_id) VALUES ($1, $2, $3, $4)`,
          [guest.task_id, occ, label, guest.id]
        );
        const view = await buildGuestView(pool, guest);
        return res.status(201).json({ poll: view?.poll || null });
      }

      // DELETE /me/poll/:optionId – eigene Antwort entfernen
      if (s1 === 'poll' && s2 && /^\d+$/.test(s2) && req.method === 'DELETE') {
        if (!perms.vote_poll) return sendError(res, 403, 'Du darfst an dieser Umfrage nicht teilnehmen.');
        if (guest.enable_event_poll !== true) return pollDisabled(res);
        const { rowCount } = await pool.query(
          `DELETE FROM task_poll_options
            WHERE id = $1 AND task_id = $2 AND occurrence_date IS NOT DISTINCT FROM $3::date
              AND created_by_guest_id = $4`,
          [toInt(s2), guest.task_id, occ, guest.id]
        );
        if (!rowCount) return sendError(res, 403, 'Nur wer die Antwort angelegt hat, kann sie löschen.');
        const view = await buildGuestView(pool, guest);
        return res.json({ poll: view?.poll || null });
      }

      if (s1 === 'poll' && s2 && /^\d+$/.test(s2) && req.method === 'POST') {
        if (!perms.vote_poll) return sendError(res, 403, 'Du darfst an dieser Umfrage nicht teilnehmen.');
        if (guest.enable_event_poll !== true) return pollDisabled(res);
        const { rows } = await pool.query(
          `SELECT id, task_id FROM task_poll_options
            WHERE id = $1 AND task_id = $2 AND occurrence_date IS NOT DISTINCT FROM $3::date`,
          [toInt(s2), guest.task_id, occ]
        );
        if (!rows[0]) return sendError(res, 404, 'Antwort nicht gefunden');
        await castPollVote(pool, rows[0], { guestId: guest.id }, body.vote === true, guest.event_poll_multi === true);
        const view = await buildGuestView(pool, guest);
        return res.json({ poll: view?.poll || null });
      }

      // POST /me/items { title } – Aufgabe ergaenzen, wenn der Organisator
      // "Teilnehmer duerfen Aufgaben ergaenzen" erlaubt (Recht: Aufgaben uebernehmen).
      if (s1 === 'items' && !s2 && req.method === 'POST') {
        if (!perms.claim_items) return sendError(res, 403, 'Du darfst keine Aufgaben hinzufügen.');
        if (guest.enable_event_items !== true) return itemsDisabled(res);
        if (guest.event_items_allow_add === false) {
          return sendError(res, 403, 'Nur der Organisator kann Aufgaben hinzufügen.');
        }
        if (await ga.isRateLimited(pool, `guestitem:${guest.id}`, 20, 600)) {
          return sendError(res, 429, 'Zu viele neue Aufgaben. Bitte warte ein paar Minuten.');
        }
        const title = String(body.title ?? '').replace(/\s+/g, ' ').trim();
        if (!title || title.length > 200) return sendError(res, 400, 'Titel muss 1–200 Zeichen lang sein');
        const { rows: cnt } = await pool.query(
          `SELECT COUNT(*)::int AS n FROM task_event_items WHERE task_id = $1 AND occurrence_date IS NOT DISTINCT FROM $2::date`,
          [guest.task_id, occ]
        );
        if (cnt[0].n >= MAX_ITEMS_PER_TASK) return sendError(res, 409, `Maximal ${MAX_ITEMS_PER_TASK} Aufgaben pro Termin.`);
        await pool.query(
          `INSERT INTO task_event_items (task_id, occurrence_date, title, created_by_guest_id) VALUES ($1, $2, $3, $4)`,
          [guest.task_id, occ, title, guest.id]
        );
        return res.status(201).json({ items: await loadItems(pool, guest.task_id, occ, { guestId: guest.id }) });
      }

      // DELETE /me/items/:id – eigene Aufgabe entfernen
      if (s1 === 'items' && s2 && req.method === 'DELETE') {
        if (!perms.claim_items) return sendError(res, 403, 'Keine Berechtigung');
        if (guest.enable_event_items !== true) return itemsDisabled(res);
        const { rowCount } = await pool.query(
          `DELETE FROM task_event_items
            WHERE id = $1 AND task_id = $2 AND occurrence_date IS NOT DISTINCT FROM $3::date
              AND created_by_guest_id = $4`,
          [toInt(s2), guest.task_id, occ, guest.id]
        );
        if (!rowCount) return sendError(res, 403, 'Nur wer die Aufgabe angelegt hat, kann sie löschen.');
        return res.json({ items: await loadItems(pool, guest.task_id, occ, { guestId: guest.id }) });
      }

      // PATCH /me/items/:id  { claim?: bool, done?: bool }
      if (s1 === 'items' && s2 && req.method === 'PATCH') {
        if (!perms.view_items) return sendError(res, 403, 'Keine Berechtigung');
        if (guest.enable_event_items !== true) return itemsDisabled(res);
        const itemId = toInt(s2);
        const { rows } = await pool.query(
          `SELECT id, assigned_user_id, assigned_guest_id, done FROM task_event_items
            WHERE id = $1 AND task_id = $2 AND occurrence_date IS NOT DISTINCT FROM $3::date`,
          [itemId, guest.task_id, occ]
        );
        const item = rows[0];
        if (!item) return sendError(res, 404, 'Aufgabe nicht gefunden');
        const isMine = Number(item.assigned_guest_id) === Number(guest.id);

        if (Object.prototype.hasOwnProperty.call(body, 'claim')) {
          if (!perms.claim_items) return sendError(res, 403, 'Du darfst keine Aufgaben übernehmen.');
          if (body.claim === true) {
            const { rowCount } = await pool.query(
              `UPDATE task_event_items SET assigned_guest_id = $2, assigned_user_id = NULL
                WHERE id = $1 AND assigned_user_id IS NULL AND (assigned_guest_id IS NULL OR assigned_guest_id = $2)`,
              [item.id, guest.id]
            );
            if (!rowCount) return sendError(res, 409, 'Diese Aufgabe hat schon jemand anderes übernommen.');
          } else {
            if (!isMine) return sendError(res, 403, 'Du kannst nur deine eigenen Aufgaben abgeben.');
            await pool.query(
              `UPDATE task_event_items SET assigned_guest_id = NULL, done = FALSE, done_at = NULL WHERE id = $1`,
              [item.id]
            );
          }
        }
        if (Object.prototype.hasOwnProperty.call(body, 'done')) {
          if (!perms.complete_own_items) return sendError(res, 403, 'Du darfst Aufgaben nicht als erledigt markieren.');
          const { rows: fresh } = await pool.query('SELECT assigned_guest_id FROM task_event_items WHERE id = $1', [item.id]);
          if (Number(fresh[0]?.assigned_guest_id) !== Number(guest.id)) {
            return sendError(res, 403, 'Du kannst nur deine eigenen Aufgaben als erledigt markieren.');
          }
          await pool.query(
            `UPDATE task_event_items SET done = $2, done_at = CASE WHEN $2 THEN NOW() ELSE NULL END WHERE id = $1`,
            [item.id, body.done === true]
          );
        }
        return res.json({ items: await loadItems(pool, guest.task_id, occ, { guestId: guest.id }) });
      }

      // PATCH /me/event – Termin bearbeiten
      if (s1 === 'event' && req.method === 'PATCH') {
        if (!perms.edit_event) return sendError(res, 403, 'Du darfst diesen Termin nicht bearbeiten.');
        if (occ) return sendError(res, 409, 'Termine einer Serie können von Gästen nicht bearbeitet werden.');
        const upd = buildEventUpdate(body);
        if (upd.error) return sendError(res, 400, upd.error);
        upd.values.push(guest.task_id);
        await pool.query(
          `UPDATE tasks SET ${upd.sets.join(', ')}, updated_at = NOW() WHERE id = $${upd.values.length}`,
          upd.values
        );
        await cacheManager.invalidateByEvent(String(guest.owner_id), 'task_updated').catch(() => {});
        return res.json(await buildGuestView(pool, guest));
      }

      // POST /me/invites – weitere Gaeste einladen
      if (s1 === 'invites' && req.method === 'POST') {
        if (!perms.invite_guests) return sendError(res, 403, 'Du darfst keine weiteren Gäste einladen.');
        // Das Kontingent gehoert dem Organisator: nur solange er Pro/Team hat.
        if (!(await ga.ownerHasGuestAccess(pool, guest.owner_id))) {
          return sendError(res, 403, 'Der Organisator kann gerade keine weiteren Gäste einladen.');
        }
        if (await ga.isRateLimited(pool, `guestinvite:${guest.id}`, 10, 3600)) {
          return sendError(res, 429, 'Zu viele Einladungen. Bitte später erneut versuchen.');
        }
        const exp = ga.resolveExpiry(body);
        if (exp.error) return sendError(res, 400, exp.error);
        // Nie laenger als der eigene Zugang, nie mehr Rechte als man selbst hat.
        const expiresAt = new Date(Math.min(exp.expiresAt.getTime(), new Date(guest.expires_at).getTime()));
        const permissions = ga.capPermissions(ga.sanitizePermissions(body.permissions), perms);
        const created = await createInvite(pool, {
          taskId: guest.task_id, occurrenceDate: occ, createdByUserId: guest.owner_id, createdByGuestId: guest.id,
          label: cleanLabel(body.label), permissions, maxGuests: clampMaxGuests(body.max_guests, 10), expiresAt,
        });
        if (created.error) return sendError(res, created.status, created.error);
        return res.status(201).json({ invite: created.invite, token: created.token, path: `/gast/${created.token}` });
      }

      return sendError(res, 404, 'Nicht gefunden');
    }

    // ════════════════ Registrierte Nutzer ═══════════════════════════════
    const user = verifyToken(req);
    if (!user) return sendError(res, 401, 'Nicht autorisiert');

    // GET /invites?taskId=
    if (s0 === 'invites' && !s1 && req.method === 'GET') {
      const owned = await requireOwnedTask(pool, req.query.taskId, user.id);
      if (owned.error) return sendError(res, owned.status, owned.error);
      const invites = await listInvitesForTask(pool, owned.ref.taskId, owned.ref.occurrenceDate);
      return res.json({
        invites,
        can_create: await ga.ownerHasGuestAccess(pool, user.id),
        defaults: ga.DEFAULT_PERMISSIONS,
      });
    }

    // POST /invites
    if (s0 === 'invites' && !s1 && req.method === 'POST') {
      const owned = await requireOwnedTask(pool, body.taskId, user.id);
      if (owned.error) return sendError(res, owned.status, owned.error);
      if (!(await ga.ownerHasGuestAccess(pool, user.id))) return guestUpgradeRequired(res);
      if (await ga.isRateLimited(pool, `ownerinvite:${user.id}`, 60, 3600)) {
        return sendError(res, 429, 'Zu viele Einladungen in kurzer Zeit. Bitte später erneut versuchen.');
      }
      const exp = ga.resolveExpiry(body);
      if (exp.error) return sendError(res, 400, exp.error);
      const created = await createInvite(pool, {
        taskId: owned.ref.taskId,
        occurrenceDate: owned.ref.occurrenceDate,
        createdByUserId: user.id,
        label: cleanLabel(body.label),
        permissions: ga.sanitizePermissions(body.permissions),
        maxGuests: clampMaxGuests(body.max_guests),
        expiresAt: exp.expiresAt,
      });
      if (created.error) return sendError(res, created.status, created.error);
      return res.status(201).json({
        invite: { ...created.invite, permissions: ga.sanitizePermissions(created.invite.permissions, {}), guests: [] },
        token: created.token,
        path: `/gast/${created.token}`,
      });
    }

    // PATCH /invites/:id
    if (s0 === 'invites' && s1 && !s2 && req.method === 'PATCH') {
      const invite = await requireOwnedInvite(pool, toInt(s1), user.id);
      if (!invite) return sendError(res, 404, 'Einladung nicht gefunden');
      if (!(await ga.ownerHasGuestAccess(pool, user.id))) return guestUpgradeRequired(res);
      const sets = [];
      const values = [invite.id];
      if (body.permissions) {
        values.push(JSON.stringify(ga.sanitizePermissions(body.permissions)));
        sets.push(`permissions = $${values.length}::jsonb`);
      }
      if (body.duration || body.expires_at) {
        const exp = ga.resolveExpiry(body);
        if (exp.error) return sendError(res, 400, exp.error);
        values.push(exp.expiresAt.toISOString());
        sets.push(`expires_at = $${values.length}`);
      }
      if (Object.prototype.hasOwnProperty.call(body, 'label')) {
        values.push(cleanLabel(body.label));
        sets.push(`label = $${values.length}`);
      }
      if (Object.prototype.hasOwnProperty.call(body, 'max_guests')) {
        values.push(clampMaxGuests(body.max_guests));
        sets.push(`max_guests = $${values.length}`);
      }
      if (!sets.length) return sendError(res, 400, 'Keine Änderungen');
      await pool.query(`UPDATE task_guest_invites SET ${sets.join(', ')} WHERE id = $1`, values);
      // Ablauf gilt fuer alle Gaeste dieser Einladung; neue Einladungs-Rechte
      // gelten auch fuer bereits beigetretene Gaeste dieser Einladung.
      if (body.duration || body.expires_at) {
        await pool.query(
          `UPDATE task_guests g SET expires_at = i.expires_at FROM task_guest_invites i WHERE i.id = g.invite_id AND i.id = $1`,
          [invite.id]
        );
      }
      if (body.permissions && body.apply_to_guests !== false) {
        await pool.query(
          `UPDATE task_guests g SET permissions = i.permissions FROM task_guest_invites i WHERE i.id = g.invite_id AND i.id = $1`,
          [invite.id]
        );
      }
      return res.json({ invites: await listInvitesForTask(pool, invite.task_id, ga.normalizeDate(invite.occurrence_date)) });
    }

    // POST /invites/:id/rotate – neuer Link, alter sofort ungueltig
    if (s0 === 'invites' && s1 && s2 === 'rotate' && req.method === 'POST') {
      const invite = await requireOwnedInvite(pool, toInt(s1), user.id);
      if (!invite) return sendError(res, 404, 'Einladung nicht gefunden');
      if (!(await ga.ownerHasGuestAccess(pool, user.id))) return guestUpgradeRequired(res);
      const token = ga.generateToken();
      await pool.query(`UPDATE task_guest_invites SET token_hash = $2 WHERE id = $1`, [invite.id, ga.hashToken(token)]);
      return res.json({ token, path: `/gast/${token}` });
    }

    // DELETE /invites/:id – Widerruf (immer erlaubt, auch ohne Pro)
    if (s0 === 'invites' && s1 && !s2 && req.method === 'DELETE') {
      const invite = await requireOwnedInvite(pool, toInt(s1), user.id);
      if (!invite) return sendError(res, 404, 'Einladung nicht gefunden');
      await pool.query(`DELETE FROM task_guests WHERE invite_id = $1`, [invite.id]);
      await pool.query(`DELETE FROM task_guest_invites WHERE id = $1`, [invite.id]);
      return res.json({ ok: true });
    }

    // PATCH /guests/:id – Einzelrechte
    if (s0 === 'guests' && s1 && req.method === 'PATCH') {
      const { rows } = await pool.query(
        `SELECT g.id, g.invite_id, t.user_id AS owner_id FROM task_guests g JOIN tasks t ON t.id = g.task_id WHERE g.id = $1`,
        [toInt(s1)]
      );
      if (!rows[0] || Number(rows[0].owner_id) !== Number(user.id)) return sendError(res, 404, 'Gast nicht gefunden');
      if (!(await ga.ownerHasGuestAccess(pool, user.id))) return guestUpgradeRequired(res);
      if (!body.permissions) return sendError(res, 400, 'Keine Änderungen');
      await pool.query(
        `UPDATE task_guests SET permissions = $2::jsonb WHERE id = $1`,
        [rows[0].id, JSON.stringify(ga.sanitizePermissions(body.permissions))]
      );
      return res.json({ ok: true });
    }

    // DELETE /guests/:id – Gast entfernen (immer erlaubt)
    if (s0 === 'guests' && s1 && req.method === 'DELETE') {
      const { rowCount } = await pool.query(
        `DELETE FROM task_guests g USING tasks t WHERE g.id = $1 AND t.id = g.task_id AND t.user_id = $2`,
        [toInt(s1), user.id]
      );
      if (!rowCount) return sendError(res, 404, 'Gast nicht gefunden');
      return res.json({ ok: true });
    }

    // GET /participants?taskId=
    if (s0 === 'participants' && req.method === 'GET') {
      const ref = await ga.resolveTaskRef(pool, req.query.taskId, user.id);
      if (!ref) return sendError(res, 404, 'Termin nicht gefunden');
      const participants = await loadParticipants(pool, ref.taskId, ref.occurrenceDate);
      return res.json({ guests: participants.filter((p) => p.is_guest) });
    }

    // ── Umfrage zum Termin (registrierte Nutzer) ──
    //   GET    /poll?taskId=            Umfrage laden
    //   PUT    /poll/settings           { taskId, enabled?, question?, multi?, allow_add? }
    //   POST   /poll/options            { taskId, label } Antwort hinzufuegen
    //   POST   /poll/:optionId          { vote: bool } abstimmen
    //   DELETE /poll/:optionId          Antwort loeschen
    // Einstellungen aendern darf, wer den Termin bearbeiten darf (wie Aufgaben).
    if (s0 === 'poll') {
      const pollResponse = async (ref, canManage) => {
        const { rows } = await pool.query(
          `SELECT enable_event_poll, event_poll_question, event_poll_multi, event_poll_allow_add
             FROM tasks WHERE id = $1`,
          [ref.taskId]
        );
        const task = rows[0] || ref.task;
        const poll = await loadPoll(pool, task, ref.taskId, ref.occurrenceDate, { userId: user.id, canManage });
        return { ...poll, can_manage: canManage, can_add: poll.enabled && (canManage || poll.allow_add) };
      };

      if (!s1 && req.method === 'GET') {
        const ref = await ga.resolveTaskRef(pool, req.query.taskId, user.id);
        if (!ref) return sendError(res, 404, 'Termin nicht gefunden');
        return res.json(await pollResponse(ref, await canManageEventItems(pool, ref, user.id)));
      }

      if (s1 === 'settings' && !s2 && req.method === 'PUT') {
        const ref = await ga.resolveTaskRef(pool, body.taskId, user.id);
        if (!ref) return sendError(res, 404, 'Termin nicht gefunden');
        const canManage = await canManageEventItems(pool, ref, user.id);
        if (!canManage) return sendError(res, 403, 'Die Umfrage verwalten ist für deine Rolle nicht freigegeben');
        const sets = [];
        const vals = [ref.taskId];
        const add = (sql, v) => { vals.push(v); sets.push(`${sql} = $${vals.length}`); };
        if (Object.prototype.hasOwnProperty.call(body, 'enabled')) add('enable_event_poll', body.enabled === true);
        if (Object.prototype.hasOwnProperty.call(body, 'question')) {
          const q = cleanPollText(body.question, MAX_POLL_QUESTION_LENGTH);
          if (q.length > MAX_POLL_QUESTION_LENGTH) return sendError(res, 400, `Die Frage darf höchstens ${MAX_POLL_QUESTION_LENGTH} Zeichen lang sein`);
          add('event_poll_question', q || null);
        }
        if (Object.prototype.hasOwnProperty.call(body, 'multi')) add('event_poll_multi', body.multi === true);
        if (Object.prototype.hasOwnProperty.call(body, 'allow_add')) add('event_poll_allow_add', body.allow_add !== false);
        if (sets.length) {
          await pool.query(`UPDATE tasks SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1`, vals);
          await cacheManager.invalidateByEvent(String(ref.task.user_id), 'task_updated').catch(() => {});
        }
        return res.json(await pollResponse(ref, canManage));
      }

      if (s1 === 'options' && !s2 && req.method === 'POST') {
        const ref = await ga.resolveTaskRef(pool, body.taskId, user.id);
        if (!ref) return sendError(res, 404, 'Termin nicht gefunden');
        if (ref.task.enable_event_poll !== true) return pollDisabled(res);
        const canManage = await canManageEventItems(pool, ref, user.id);
        if (!canManage && ref.task.event_poll_allow_add === false) {
          return sendError(res, 403, 'Nur der Organisator kann Antworten hinzufügen.');
        }
        const label = cleanPollText(body.label, MAX_POLL_OPTION_LENGTH);
        if (!label || label.length > MAX_POLL_OPTION_LENGTH) {
          return sendError(res, 400, `Antwort muss 1–${MAX_POLL_OPTION_LENGTH} Zeichen lang sein`);
        }
        const { rows: cnt } = await pool.query(
          `SELECT COUNT(*)::int AS n FROM task_poll_options WHERE task_id = $1 AND occurrence_date IS NOT DISTINCT FROM $2::date`,
          [ref.taskId, ref.occurrenceDate]
        );
        if (cnt[0].n >= MAX_POLL_OPTIONS) return sendError(res, 409, `Maximal ${MAX_POLL_OPTIONS} Antworten pro Umfrage.`);
        await pool.query(
          `INSERT INTO task_poll_options (task_id, occurrence_date, label, created_by_user_id) VALUES ($1, $2, $3, $4)`,
          [ref.taskId, ref.occurrenceDate, label, user.id]
        );
        return res.status(201).json(await pollResponse(ref, canManage));
      }

      if (s1 && /^\d+$/.test(s1) && !s2 && (req.method === 'POST' || req.method === 'DELETE')) {
        const { rows } = await pool.query(
          `SELECT id, task_id, occurrence_date, created_by_user_id FROM task_poll_options WHERE id = $1`,
          [toInt(s1)]
        );
        const option = rows[0];
        if (!option) return sendError(res, 404, 'Antwort nicht gefunden');
        const occ = ga.normalizeDate(option.occurrence_date);
        // Zugriff ueber den Termin pruefen (Serien: Vorlage + Datum)
        const refId = occ && option.task_id ? `v_${option.task_id}_${occ}` : String(option.task_id);
        const resolved = await ga.resolveTaskRef(pool, refId, user.id);
        if (!resolved) return sendError(res, 404, 'Antwort nicht gefunden');
        // Termin und Vorkommen gelten so, wie die Antwort gespeichert ist.
        const ref = { ...resolved, taskId: Number(option.task_id), occurrenceDate: occ };
        const canManage = await canManageEventItems(pool, ref, user.id);

        if (req.method === 'DELETE') {
          const isCreator = option.created_by_user_id != null && Number(option.created_by_user_id) === Number(user.id);
          if (!canManage && !isCreator) return sendError(res, 403, 'Nur wer die Antwort angelegt hat, kann sie löschen.');
          await pool.query('DELETE FROM task_poll_options WHERE id = $1', [option.id]);
          return res.json(await pollResponse(ref, canManage));
        }

        if (ref.task.enable_event_poll !== true) return pollDisabled(res);
        await castPollVote(pool, option, { userId: user.id }, body.vote === true, ref.task.event_poll_multi === true);
        return res.json(await pollResponse(ref, canManage));
      }
    }

    // ── Aufgaben zum Termin (registrierte Nutzer) ──
    // Verwalten (ein-/ausschalten, fremde Aufgaben loeschen/umbenennen,
    // Zuordnung loesen, abhaken) darf, wer den Termin bearbeiten darf:
    // Ersteller, Freigabe mit Bearbeiten-Recht oder – bei Gruppen-Terminen –
    // die Gruppenrolle (wie beim Bearbeiten des Termins selbst).
    if (s0 === 'items') {
      if (!s1 && req.method === 'GET') {
        const ref = await ga.resolveTaskRef(pool, req.query.taskId, user.id);
        if (!ref) return sendError(res, 404, 'Termin nicht gefunden');
        const canManage = await canManageEventItems(pool, ref, user.id);
        const enabled = ref.task.enable_event_items === true;
        const allowAdd = ref.task.event_items_allow_add !== false;
        return res.json({
          enabled,
          can_manage: canManage,
          allow_add: allowAdd,
          can_add: enabled && (canManage || allowAdd),
          items: enabled ? await loadItems(pool, ref.taskId, ref.occurrenceDate, { userId: user.id, isOwner: canManage }) : [],
        });
      }
      // PUT /items/settings { taskId, enabled } – Aufgaben fuer den Termin
      // ein-/ausschalten (wie die Abstimmung). Ausschalten blendet nur aus,
      // vorhandene Aufgaben bleiben fuer ein erneutes Einschalten erhalten.
      if (s1 === 'settings' && !s2 && req.method === 'PUT') {
        const ref = await ga.resolveTaskRef(pool, body.taskId, user.id);
        if (!ref) return sendError(res, 404, 'Termin nicht gefunden');
        const isOwner = await canManageEventItems(pool, ref, user.id);
        if (!isOwner) return sendError(res, 403, 'Aufgaben zum Termin verwalten ist für deine Rolle nicht freigegeben');
        // { enabled?, allow_add? } – nur gesendete Felder aendern
        const hasEnabled = Object.prototype.hasOwnProperty.call(body, 'enabled');
        const hasAllowAdd = Object.prototype.hasOwnProperty.call(body, 'allow_add');
        const enabled = hasEnabled ? body.enabled === true : ref.task.enable_event_items === true;
        const allowAdd = hasAllowAdd ? body.allow_add !== false : ref.task.event_items_allow_add !== false;
        await pool.query(
          'UPDATE tasks SET enable_event_items = $2, event_items_allow_add = $3, updated_at = NOW() WHERE id = $1',
          [ref.taskId, enabled, allowAdd]
        );
        await cacheManager.invalidateByEvent(String(ref.task.user_id), 'task_updated').catch(() => {});
        return res.json({
          enabled,
          can_manage: true,
          allow_add: allowAdd,
          can_add: enabled,
          items: enabled ? await loadItems(pool, ref.taskId, ref.occurrenceDate, { userId: user.id, isOwner }) : [],
        });
      }
      if (!s1 && req.method === 'POST') {
        const ref = await ga.resolveTaskRef(pool, body.taskId, user.id);
        if (!ref) return sendError(res, 404, 'Termin nicht gefunden');
        if (ref.task.enable_event_items !== true) return itemsDisabled(res);
        if (ref.task.event_items_allow_add === false && !(await canManageEventItems(pool, ref, user.id))) {
          return sendError(res, 403, 'Nur der Organisator kann Aufgaben hinzufügen.');
        }
        const title = String(body.title ?? '').replace(/\s+/g, ' ').trim();
        if (!title || title.length > 200) return sendError(res, 400, 'Titel muss 1–200 Zeichen lang sein');
        const { rows: cnt } = await pool.query(
          `SELECT COUNT(*)::int AS n FROM task_event_items WHERE task_id = $1 AND occurrence_date IS NOT DISTINCT FROM $2::date`,
          [ref.taskId, ref.occurrenceDate]
        );
        if (cnt[0].n >= MAX_ITEMS_PER_TASK) return sendError(res, 409, `Maximal ${MAX_ITEMS_PER_TASK} Aufgaben pro Termin.`);
        await pool.query(
          `INSERT INTO task_event_items (task_id, occurrence_date, title, created_by_user_id) VALUES ($1, $2, $3, $4)`,
          [ref.taskId, ref.occurrenceDate, title, user.id]
        );
        const isOwner = await canManageEventItems(pool, ref, user.id);
        return res.status(201).json({ items: await loadItems(pool, ref.taskId, ref.occurrenceDate, { userId: user.id, isOwner }) });
      }
      if (s1 && (req.method === 'PATCH' || req.method === 'DELETE')) {
        const { rows } = await pool.query(
          `SELECT id, task_id, occurrence_date, created_by_user_id, assigned_user_id, assigned_guest_id
             FROM task_event_items WHERE id = $1`,
          [toInt(s1)]
        );
        const item = rows[0];
        if (!item) return sendError(res, 404, 'Aufgabe nicht gefunden');
        const ref = await ga.resolveTaskRef(pool, String(item.task_id), user.id);
        if (!ref) return sendError(res, 404, 'Aufgabe nicht gefunden');
        const isOwner = await canManageEventItems(pool, ref, user.id);
        const occ = ga.normalizeDate(item.occurrence_date);

        if (req.method === 'DELETE') {
          if (!isOwner && Number(item.created_by_user_id) !== Number(user.id)) {
            return sendError(res, 403, 'Nur der Ersteller kann diese Aufgabe löschen.');
          }
          await pool.query('DELETE FROM task_event_items WHERE id = $1', [item.id]);
          return res.json({ items: await loadItems(pool, item.task_id, occ, { userId: user.id, isOwner }) });
        }
        if (ref.task.enable_event_items !== true) return itemsDisabled(res);

        if (Object.prototype.hasOwnProperty.call(body, 'title')) {
          if (!isOwner && Number(item.created_by_user_id) !== Number(user.id)) return sendError(res, 403, 'Keine Berechtigung');
          const title = String(body.title ?? '').replace(/\s+/g, ' ').trim();
          if (!title || title.length > 200) return sendError(res, 400, 'Titel muss 1–200 Zeichen lang sein');
          await pool.query('UPDATE task_event_items SET title = $2 WHERE id = $1', [item.id, title]);
        }
        if (Object.prototype.hasOwnProperty.call(body, 'claim')) {
          if (body.claim === true) {
            const { rowCount } = await pool.query(
              `UPDATE task_event_items SET assigned_user_id = $2, assigned_guest_id = NULL
                WHERE id = $1 AND assigned_guest_id IS NULL AND (assigned_user_id IS NULL OR assigned_user_id = $2)`,
              [item.id, user.id]
            );
            if (!rowCount) return sendError(res, 409, 'Diese Aufgabe hat schon jemand anderes übernommen.');
          } else {
            // Abgeben: eigene immer; der Organisator darf jede Zuordnung loesen.
            const mine = Number(item.assigned_user_id) === Number(user.id);
            if (!mine && !isOwner) return sendError(res, 403, 'Keine Berechtigung');
            await pool.query(
              `UPDATE task_event_items SET assigned_user_id = NULL, assigned_guest_id = NULL, done = FALSE, done_at = NULL WHERE id = $1`,
              [item.id]
            );
          }
        }
        if (Object.prototype.hasOwnProperty.call(body, 'done')) {
          const { rows: fresh } = await pool.query('SELECT assigned_user_id FROM task_event_items WHERE id = $1', [item.id]);
          const mine = Number(fresh[0]?.assigned_user_id) === Number(user.id);
          if (!mine && !isOwner) return sendError(res, 403, 'Nur die zuständige Person kann die Aufgabe abhaken.');
          await pool.query(
            `UPDATE task_event_items SET done = $2, done_at = CASE WHEN $2 THEN NOW() ELSE NULL END WHERE id = $1`,
            [item.id, body.done === true]
          );
        }
        return res.json({ items: await loadItems(pool, item.task_id, occ, { userId: user.id, isOwner }) });
      }
    }

    return sendError(res, 404, 'Nicht gefunden');
  } catch (err) {
    console.error('[guest-access] error:', err);
    return sendError(res, 500, 'Serverfehler');
  }
};

// Fuer Tests
module.exports._internal = { buildEventUpdate, loadParticipants, buildGuestView, loadItems, createInvite };
