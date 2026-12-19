// Temporaere Gastzugaenge fuer Termine (tasks).
//
// Ein Organisator (Pro/Team) erzeugt fuer einen bestehenden Termin einen
// Einladungslink. Wer den Link oeffnet, gibt einen Namen ein und bekommt einen
// Gast-Datensatz + Sitzungstoken. Gaeste haben KEINEN users-Eintrag; sie sehen
// ausschliesslich den einen freigegebenen Termin, und jede Aktion wird hier
// serverseitig gegen ihre Einzel-Berechtigungen geprueft.
//
// Datenmodell (alles haengt per ON DELETE CASCADE am Termin bzw. an der
// Einladung, damit Ablauf/Widerruf den Gast restlos entfernt, den Termin aber
// nie anfasst):
//
//   task_guest_invites   – Einladungslink (nur SHA-256 des Tokens gespeichert)
//   task_guests          – Gastprofil (Name, Rechte, Ablauf)
//   task_guest_sessions  – Sitzungstoken eines Gasts (Hash)
//   task_event_items     – "Aufgaben zum Termin" (Mitbringliste/To-dos), von
//                          Mitgliedern und Gaesten uebernehmbar
//   task_poll_options / task_poll_votes
//                        – "Umfrage zum Termin" (Antworten + Stimmen von
//                          Mitgliedern und Gaesten)
//   task_comments.guest_id / task_votes.guest_id
//                        – Kommentare/Zusagen von Gaesten in den BESTEHENDEN
//                          Tabellen; werden mit dem Gast geloescht.
//   guest_rate_limits    – Zaehler fuer Rate Limiting (serverless-tauglich)

const crypto = require('crypto');
const { ensureSchemaOnce } = require('./schemaOnce');
const { getUserPlan, canUseFeature } = require('./plans');

// ── Berechtigungen ───────────────────────────────────────────────────
// Einheitlich je Bereich: "ansehen" und "mitmachen" (mitmachen schliesst
// ansehen ein). Was am Termin erstellt werden kann, ist so fuer Gaeste
// entweder aus, nur sichtbar oder auch bedienbar.
const PERMISSION_KEYS = [
  'view_event',          // Termin ansehen (immer an)
  'edit_event',          // Termin bearbeiten
  'view_participants',   // Teilnehmerliste ansehen
  'view_rsvp',           // Zu-/Absage ansehen
  'vote',                // Zu-/Absage abgeben
  'view_poll',           // Umfrage ansehen
  'vote_poll',           // In der Umfrage abstimmen
  'view_items',          // Aufgaben ansehen
  'claim_items',         // Aufgaben uebernehmen
  'complete_own_items',  // Eigene Aufgaben als erledigt markieren
  'view_comments',       // Kommentare lesen
  'comment',             // Kommentare schreiben
  'view_notes',          // Notizen ansehen
  'view_files',          // Dateien ansehen
  'invite_guests',       // Weitere Gaeste einladen
];

// Standard = "Teilnehmen": was ein Gast fuer eine Veranstaltung braucht,
// aber nichts, was Organisator-Rechte waeren.
const DEFAULT_PERMISSIONS = Object.freeze({
  view_event: true,
  edit_event: false,
  view_participants: true,
  view_rsvp: true,
  vote: true,
  view_poll: true,
  vote_poll: true,
  view_items: true,
  claim_items: true,
  complete_own_items: true,
  view_comments: true,
  comment: true,
  view_notes: false,
  view_files: false,
  invite_guests: false,
});

// "Mitmachen" -> "ansehen": [Recht, das das Ansehen voraussetzt, Ansehen-Recht]
const PERMISSION_REQUIRES = [
  ['vote', 'view_rsvp'],
  ['vote_poll', 'view_poll'],
  ['claim_items', 'view_items'],
  ['complete_own_items', 'view_items'],
  ['comment', 'view_comments'],
];

// Rechte, die es frueher nicht gab: bei gespeicherten Gaesten/Links ohne
// diese Schluessel aus dem frueheren Verhalten ableiten (nichts geht verloren).
// Abgeleitet wird nur, wenn die frueheren Quell-Rechte im Objekt stehen.
const LEGACY_DERIVED = {
  view_rsvp: { from: ['vote', 'view_participants'], fn: (src) => src.vote === true || src.view_participants === true },
  view_poll: { from: ['vote', 'view_participants'], fn: (src) => src.vote === true || src.view_participants === true },
  vote_poll: { from: ['vote'], fn: (src) => src.vote === true },
  view_comments: { from: ['comment'], fn: (src) => src.comment === true },
};

// Normalisiert beliebigen Input auf ein vollstaendiges, boolesches Objekt.
// Unbekannte Schluessel fallen weg; Abhaengigkeiten werden aufgeloest
// (wer mitmachen darf, darf den Bereich auch sehen).
function sanitizePermissions(input, base = DEFAULT_PERMISSIONS) {
  const src = input && typeof input === 'object' ? input : {};
  const has = (key) => Object.prototype.hasOwnProperty.call(src, key);
  const out = {};
  for (const key of PERMISSION_KEYS) {
    const legacy = LEGACY_DERIVED[key];
    if (has(key)) out[key] = src[key] === true;
    else if (legacy && legacy.from.some(has)) out[key] = legacy.fn(src);
    else out[key] = base[key] === true;
  }
  out.view_event = true;
  for (const [act, view] of PERMISSION_REQUIRES) {
    if (out[act]) out[view] = true;
  }
  return out;
}

// Rechte eines einladenden Gasts begrenzen die Rechte, die er weitergeben darf.
function capPermissions(perms, cap) {
  const out = {};
  for (const key of PERMISSION_KEYS) out[key] = perms[key] === true && cap[key] === true;
  out.view_event = true;
  return out;
}

function hasPermission(guest, key) {
  return !!(guest && guest.permissions && guest.permissions[key] === true);
}

// ── Gueltigkeitsdauer ────────────────────────────────────────────────
const DURATIONS_MS = {
  '24h': 24 * 3600 * 1000,
  '3d': 3 * 24 * 3600 * 1000,
  '7d': 7 * 24 * 3600 * 1000,
  '14d': 14 * 24 * 3600 * 1000,
  '30d': 30 * 24 * 3600 * 1000,
};
const MIN_CUSTOM_MS = 60 * 60 * 1000;          // mind. 1 Stunde
const MAX_CUSTOM_MS = 90 * 24 * 3600 * 1000;   // max. 90 Tage ("temporaer")

// Liefert { expiresAt } oder { error }.
function resolveExpiry({ duration, expires_at: expiresAtRaw }, now = Date.now()) {
  if (duration && duration !== 'custom') {
    const ms = DURATIONS_MS[duration];
    if (!ms) return { error: 'Ungültige Gültigkeitsdauer' };
    return { expiresAt: new Date(now + ms) };
  }
  const d = new Date(expiresAtRaw);
  if (!expiresAtRaw || Number.isNaN(d.getTime())) return { error: 'Bitte ein gültiges Ablaufdatum wählen' };
  if (d.getTime() < now + MIN_CUSTOM_MS) return { error: 'Das Ablaufdatum muss mindestens 1 Stunde in der Zukunft liegen' };
  if (d.getTime() > now + MAX_CUSTOM_MS) return { error: 'Gastzugänge können höchstens 90 Tage gültig sein' };
  return { expiresAt: d };
}

// ── Token ────────────────────────────────────────────────────────────
// 32 Byte aus dem CSPRNG = 256 Bit, base64url (43 Zeichen). In der DB liegt
// nur der SHA-256-Hash: ein DB-Leak liefert keine benutzbaren Links.
function generateToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
function isWellFormedToken(token) {
  return typeof token === 'string' && TOKEN_RE.test(token);
}

// "Authorization: Guest <token>" – kollidiert nicht mit dem Bearer-JWT.
function readGuestToken(req) {
  const header = String(req.headers?.authorization || '');
  if (!header.startsWith('Guest ')) return null;
  const token = header.slice(6).trim();
  return isWellFormedToken(token) ? token : null;
}

// ── Namen ────────────────────────────────────────────────────────────
function sanitizeGuestName(raw) {
  const name = String(raw ?? '')
    .normalize('NFC')
    // Steuerzeichen und unsichtbare Formatzeichen entfernen
    .replace(/[\u0000-\u001F\u007F-\u009F​-‏‪-‮⁠-⁯﻿]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (name.length < 2) return { error: 'Bitte gib deinen Namen ein (mind. 2 Zeichen)' };
  if (name.length > 40) return { error: 'Der Name darf höchstens 40 Zeichen lang sein' };
  return { name };
}

const GUEST_COLORS = ['#FF9500', '#34C759', '#5856D6', '#FF2D55', '#00C7BE', '#AF52DE', '#FF6B35', '#30B0C7'];
function pickGuestColor(seed) {
  const h = crypto.createHash('sha256').update(String(seed)).digest();
  return GUEST_COLORS[h[0] % GUEST_COLORS.length];
}

// ── Schema / Migration ───────────────────────────────────────────────
let schemaReady = false;

async function ensureGuestSchema(pool) {
  if (schemaReady) return;
  await ensureSchemaOnce(pool, 'guest_access.core.v1', async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS task_guest_invites (
      id SERIAL PRIMARY KEY,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      occurrence_date DATE,
      token_hash CHAR(64) NOT NULL UNIQUE,
      created_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_by_guest_id INTEGER,
      label VARCHAR(60),
      permissions JSONB NOT NULL,
      max_guests SMALLINT NOT NULL DEFAULT 1 CHECK (max_guests BETWEEN 1 AND 50),
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_guest_invites_task ON task_guest_invites(task_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_guest_invites_expires ON task_guest_invites(expires_at)`);

    await pool.query(`CREATE TABLE IF NOT EXISTS task_guests (
      id SERIAL PRIMARY KEY,
      invite_id INTEGER NOT NULL REFERENCES task_guest_invites(id) ON DELETE CASCADE,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      name VARCHAR(40) NOT NULL,
      avatar_color VARCHAR(7) NOT NULL DEFAULT '#8E8E93',
      permissions JSONB NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_task_guests_task ON task_guests(task_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_task_guests_invite ON task_guests(invite_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_task_guests_expires ON task_guests(expires_at)`);
    // Eindeutigkeit des Namens: siehe guest_access.unique_name.v1 unten.

    await pool.query(`DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'task_guest_invites_created_by_guest_fk') THEN
          ALTER TABLE task_guest_invites
            ADD CONSTRAINT task_guest_invites_created_by_guest_fk
            FOREIGN KEY (created_by_guest_id) REFERENCES task_guests(id) ON DELETE SET NULL;
        END IF;
      END $$`);

    await pool.query(`CREATE TABLE IF NOT EXISTS task_guest_sessions (
      id SERIAL PRIMARY KEY,
      guest_id INTEGER NOT NULL REFERENCES task_guests(id) ON DELETE CASCADE,
      token_hash CHAR(64) NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_guest_sessions_guest ON task_guest_sessions(guest_id)`);

    await pool.query(`CREATE TABLE IF NOT EXISTS task_event_items (
      id SERIAL PRIMARY KEY,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      occurrence_date DATE,
      title VARCHAR(200) NOT NULL,
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_by_guest_id INTEGER REFERENCES task_guests(id) ON DELETE SET NULL,
      assigned_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      assigned_guest_id INTEGER REFERENCES task_guests(id) ON DELETE SET NULL,
      done BOOLEAN NOT NULL DEFAULT FALSE,
      done_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_task_event_items_task ON task_event_items(task_id, occurrence_date)`);

    await pool.query(`CREATE TABLE IF NOT EXISTS guest_rate_limits (
      bucket CHAR(64) PRIMARY KEY,
      window_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      hits INTEGER NOT NULL DEFAULT 0
    )`);
  });

  // Bestehende Tabellen erweitern: Gaeste schreiben Kommentare/Zusagen in
  // dieselben Tabellen wie registrierte Nutzer. user_id wird nullable, guest_id
  // haengt mit ON DELETE CASCADE am Gast (=> Loeschung bei Ablauf/Widerruf).
  // Bestehende Zeilen bleiben unveraendert gueltig (user_id gesetzt).
  for (const table of ['task_comments', 'task_votes']) {
    await ensureSchemaOnce(pool, `guest_access.${table}_guest.v1`, async () => {
      await pool.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS guest_id INTEGER REFERENCES task_guests(id) ON DELETE CASCADE`);
      await pool.query(`ALTER TABLE ${table} ALTER COLUMN user_id DROP NOT NULL`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_${table}_guest ON ${table}(guest_id) WHERE guest_id IS NOT NULL`);
      await pool.query(`DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${table}_author_present') THEN
            ALTER TABLE ${table} ADD CONSTRAINT ${table}_author_present
              CHECK (user_id IS NOT NULL OR guest_id IS NOT NULL);
          END IF;
        END $$`);
    });
  }

  // Ein Gastname darf pro Termin nur einmal vorkommen (ueber alle Links,
  // case-insensitiv). Ein Name wird NICHT wiedererkannt/uebernommen: wer den
  // Link mit einem vergebenen Namen oeffnet, muss einen anderen waehlen.
  // Ersetzt den frueheren Index pro Einladung.
  await ensureSchemaOnce(pool, 'guest_access.unique_name.v1', async () => {
    await pool.query(`DROP INDEX IF EXISTS uq_task_guests_invite_name`);
    // Evtl. vorhandene Doppelungen (nur aus Vorabversionen moeglich): die
    // aelteste Zeile behalten, sonst schlaegt der Unique-Index fehl.
    await pool.query(`DELETE FROM task_guests g USING task_guests o
                       WHERE g.task_id = o.task_id AND LOWER(g.name) = LOWER(o.name) AND g.id > o.id`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_task_guests_task_name ON task_guests(task_id, LOWER(name))`);
  });

  // "Aufgaben zum Termin" sind wie die Abstimmung optional (Standard: aus).
  // Konstanter Default => reine Katalogaenderung, kein Table-Rewrite.
  await ensureSchemaOnce(pool, 'guest_access.event_items_flag.v1', () =>
    pool.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS enable_event_items BOOLEAN NOT NULL DEFAULT FALSE`)
  );

  // "Teilnehmer duerfen Aufgaben ergaenzen" (wie bei der Umfrage). Standard an,
  // damit Mitglieder wie bisher Aufgaben anlegen koennen.
  await ensureSchemaOnce(pool, 'guest_access.event_items_allow_add.v1', () =>
    pool.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS event_items_allow_add BOOLEAN NOT NULL DEFAULT TRUE`)
  );

  // "Umfrage zum Termin" (wie eine WhatsApp-Umfrage): Frage + beliebige
  // Antworten, Mitglieder und Gaeste stimmen ab. Optional wie die Aufgaben.
  // Einstellungen am Termin, Antworten/Stimmen je Vorkommen (Serien).
  await ensureSchemaOnce(pool, 'guest_access.event_poll.v1', async () => {
    await pool.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS enable_event_poll BOOLEAN NOT NULL DEFAULT FALSE`);
    await pool.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS event_poll_question VARCHAR(200)`);
    await pool.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS event_poll_multi BOOLEAN NOT NULL DEFAULT FALSE`);
    await pool.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS event_poll_allow_add BOOLEAN NOT NULL DEFAULT TRUE`);
    await pool.query(`CREATE TABLE IF NOT EXISTS task_poll_options (
      id SERIAL PRIMARY KEY,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      occurrence_date DATE,
      label VARCHAR(120) NOT NULL,
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_by_guest_id INTEGER REFERENCES task_guests(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_task_poll_options_task ON task_poll_options(task_id, occurrence_date)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS task_poll_votes (
      id SERIAL PRIMARY KEY,
      option_id INTEGER NOT NULL REFERENCES task_poll_options(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      guest_id INTEGER REFERENCES task_guests(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT task_poll_votes_author_present CHECK (user_id IS NOT NULL OR guest_id IS NOT NULL)
    )`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_task_poll_votes_user ON task_poll_votes(option_id, user_id) WHERE user_id IS NOT NULL`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_task_poll_votes_guest ON task_poll_votes(option_id, guest_id) WHERE guest_id IS NOT NULL`);
  });
  schemaReady = true;
}

// Ob die Gast-Spalten schon existieren (fuer comments.js / task-votes.js, die
// auch ohne Gast-Feature weiterlaufen muessen).
async function guestColumnsReady(pool) {
  try {
    await ensureGuestSchema(pool);
    return true;
  } catch (err) {
    console.warn('[guestAccess] schema not ready:', err.message);
    return false;
  }
}

// ── Ablauf & Loeschung ───────────────────────────────────────────────
// Loescht abgelaufene Einladungen und Gaeste. Durch die CASCADEs verschwinden
// damit auch Sitzungen, Gast-Kommentare und Gast-Zusagen; uebernommene
// Aufgaben werden wieder frei (SET NULL). Termin und registrierte Teilnehmer
// bleiben unberuehrt.
async function purgeExpiredGuests(pool) {
  await ensureGuestSchema(pool);
  const g = await pool.query(`DELETE FROM task_guests WHERE expires_at <= NOW()`);
  const i = await pool.query(`DELETE FROM task_guest_invites WHERE expires_at <= NOW()`);
  await pool.query(`DELETE FROM guest_rate_limits WHERE window_start < NOW() - INTERVAL '1 day'`);
  return { guests: g.rowCount || 0, invites: i.rowCount || 0 };
}

// Opportunistisch aus normalen Requests (gedrosselt pro Instanz), zusaetzlich
// zum Cron. Abgelaufene Daten sind durch die expires_at-Pruefung in jeder
// Abfrage ohnehin unerreichbar; das hier raeumt nur physisch auf.
let lastPurgeAt = 0;
function maybePurge(pool) {
  const now = Date.now();
  if (now - lastPurgeAt < 5 * 60 * 1000) return;
  lastPurgeAt = now;
  purgeExpiredGuests(pool).catch((err) => console.warn('[guestAccess] purge failed:', err.message));
}

// ── Rate Limiting ────────────────────────────────────────────────────
function clientIp(req) {
  const fwd = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || String(req.headers?.['x-real-ip'] || '') || req.socket?.remoteAddress || 'unknown';
}

// Fixed-Window-Zaehler in Postgres (funktioniert ueber alle Serverless-
// Instanzen). Liefert true, wenn das Limit UEBERSCHRITTEN ist.
async function isRateLimited(pool, key, limit, windowSeconds) {
  const bucket = hashToken(`rl:${key}`);
  const { rows } = await pool.query(
    `INSERT INTO guest_rate_limits (bucket, window_start, hits)
     VALUES ($1, NOW(), 1)
     ON CONFLICT (bucket) DO UPDATE SET
       hits = CASE WHEN guest_rate_limits.window_start < NOW() - ($2::int * INTERVAL '1 second')
                   THEN 1 ELSE guest_rate_limits.hits + 1 END,
       window_start = CASE WHEN guest_rate_limits.window_start < NOW() - ($2::int * INTERVAL '1 second')
                   THEN NOW() ELSE guest_rate_limits.window_start END
     RETURNING hits`,
    [bucket, windowSeconds]
  );
  return Number(rows[0]?.hits || 0) > limit;
}

// ── Plan ─────────────────────────────────────────────────────────────
async function ownerHasGuestAccess(pool, ownerId) {
  const planId = await getUserPlan(pool, ownerId);
  return canUseFeature(planId, 'guestAccess');
}

// ── Termin-Zugriff registrierter Nutzer (wie comments.js) ────────────
function parseVirtualId(id) {
  if (typeof id !== 'string' || !id.startsWith('v_')) return null;
  const parts = id.split('_');
  if (parts.length < 3) return null;
  const date = parts[parts.length - 1];
  const parentId = parts.slice(1, -1).join('_');
  if (!parentId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return { parentId, date };
}

function normalizeDate(value) {
  if (!value) return null;
  if (value instanceof Date) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(value).substring(0, 10);
}

async function findAccessibleTask(pool, taskId, userId) {
  if (!/^\d+$/.test(String(taskId))) return null;
  const { rows } = await pool.query(
    `SELECT t.id, t.user_id, t.date, t.type, t.title, t.recurrence_rule, t.recurrence_parent_id,
            t.enable_event_items, t.enable_event_poll, t.event_poll_question, t.event_poll_multi,
            t.event_poll_allow_add, t.event_items_allow_add, COALESCE(tp.can_edit, false) AS perm_can_edit
       FROM tasks t
       LEFT JOIN task_permissions tp ON tp.task_id = t.id AND tp.user_id = $2
      WHERE t.id = $1
        AND (
          t.user_id = $2
          OR (t.visibility = 'shared' AND EXISTS (
            SELECT 1 FROM friends f
             WHERE f.status = 'accepted'
               AND ((f.user_id = t.user_id AND f.friend_id = $2) OR (f.user_id = $2 AND f.friend_id = t.user_id))
          ))
          OR (t.visibility = 'selected_users' AND tp.can_view = true)
          OR EXISTS (
            SELECT 1 FROM group_tasks gt
              JOIN group_members gm ON gm.group_id = gt.group_id
             WHERE gt.task_id = t.id AND gm.user_id = $2
          )
        )
      LIMIT 1`,
    [taskId, userId]
  );
  return rows[0] || null;
}

// Loest eine (ggf. virtuelle) Termin-ID auf dieselbe Weise auf wie
// Kommentare/Abstimmungen: Serien-Vorkommen => (Vorlage, Datum).
async function resolveTaskRef(pool, rawTaskId, userId) {
  const virtual = parseVirtualId(String(rawTaskId));
  if (virtual) {
    const template = await findAccessibleTask(pool, virtual.parentId, userId);
    if (!template) return null;
    return { task: template, taskId: Number(template.id), occurrenceDate: virtual.date };
  }
  const task = await findAccessibleTask(pool, rawTaskId, userId);
  if (!task) return null;
  if (task.recurrence_parent_id) {
    const parent = await findAccessibleTask(pool, task.recurrence_parent_id, userId);
    return {
      task: parent || task,
      taskId: Number(task.recurrence_parent_id),
      occurrenceDate: normalizeDate(task.date),
    };
  }
  if (task.recurrence_rule) {
    return { task, taskId: Number(task.id), occurrenceDate: normalizeDate(task.date) };
  }
  return { task, taskId: Number(task.id), occurrenceDate: null };
}

// ── Gast-Sitzung aufloesen ───────────────────────────────────────────
// Prueft bei JEDEM Zugriff: Token existiert, Gast und Einladung nicht
// abgelaufen. Widerruf = Zeilen geloescht => kein Treffer mehr.
async function loadGuestBySession(pool, token) {
  if (!isWellFormedToken(token)) return null;
  await ensureGuestSchema(pool);
  const { rows } = await pool.query(
    `SELECT g.id, g.task_id, g.invite_id, g.name, g.avatar_color, g.permissions, g.expires_at,
            i.occurrence_date, i.expires_at AS invite_expires_at, t.user_id AS owner_id,
            t.enable_event_items, t.enable_group_rsvp, t.enable_event_poll, t.event_poll_multi, t.event_poll_allow_add, t.event_items_allow_add
       FROM task_guest_sessions s
       JOIN task_guests g ON g.id = s.guest_id
       JOIN task_guest_invites i ON i.id = g.invite_id
       JOIN tasks t ON t.id = g.task_id
      WHERE s.token_hash = $1
        AND g.expires_at > NOW()
        AND i.expires_at > NOW()
      LIMIT 1`,
    [hashToken(token)]
  );
  const guest = rows[0];
  if (!guest) return null;
  guest.permissions = sanitizePermissions(guest.permissions, {});
  guest.occurrence_date = normalizeDate(guest.occurrence_date);
  // last_seen nur grob aktualisieren (keine Schreiblast pro Request)
  pool.query(
    `UPDATE task_guests SET last_seen_at = NOW() WHERE id = $1 AND last_seen_at < NOW() - INTERVAL '5 minutes'`,
    [guest.id]
  ).catch(() => {});
  return guest;
}

async function loadInviteByToken(pool, token) {
  if (!isWellFormedToken(token)) return null;
  await ensureGuestSchema(pool);
  const { rows } = await pool.query(
    `SELECT i.*, t.title AS task_title, t.type AS task_type, t.date AS task_date,
            t.time AS task_time, t.location AS task_location, u.name AS organizer_name,
            CASE WHEN t.enable_event_poll THEN t.event_poll_question END AS task_poll_question,
            (SELECT COUNT(*)::int FROM task_guests g WHERE g.invite_id = i.id AND g.expires_at > NOW()) AS guest_count
       FROM task_guest_invites i
       JOIN tasks t ON t.id = i.task_id
       LEFT JOIN users u ON u.id = t.user_id
      WHERE i.token_hash = $1
        AND i.expires_at > NOW()
      LIMIT 1`,
    [hashToken(token)]
  );
  const invite = rows[0];
  if (!invite) return null;
  invite.permissions = sanitizePermissions(invite.permissions, {});
  invite.occurrence_date = normalizeDate(invite.occurrence_date);
  return invite;
}

// Nur der Vorname des Organisators geht an Gaeste raus (keine privaten Daten).
function firstName(name) {
  const s = String(name || '').trim();
  return s ? s.split(/\s+/)[0] : 'Organisator';
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<\s*(br|\/p|\/div|\/li|\/h[1-6])\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

module.exports = {
  PERMISSION_KEYS,
  DEFAULT_PERMISSIONS,
  DURATIONS_MS,
  sanitizePermissions,
  capPermissions,
  hasPermission,
  resolveExpiry,
  generateToken,
  hashToken,
  isWellFormedToken,
  readGuestToken,
  sanitizeGuestName,
  pickGuestColor,
  ensureGuestSchema,
  guestColumnsReady,
  purgeExpiredGuests,
  maybePurge,
  clientIp,
  isRateLimited,
  ownerHasGuestAccess,
  parseVirtualId,
  normalizeDate,
  resolveTaskRef,
  loadGuestBySession,
  loadInviteByToken,
  firstName,
  stripHtml,
};
