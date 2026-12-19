// Handler-Tests mit simulierter Datenbank: pruefen die serverseitigen
// Berechtigungs-Gates (Pro-Pruefung, Eigentuemer, Einzelrechte, Rate Limit),
// ohne echte Postgres-Instanz.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { stubModule, invoke } = require('./helpers');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-guest-access-0123456789abcdef';

let currentPool = null;
stubModule('_lib/db.js', { getPool: () => currentPool });

const handler = require('../../api/guest-access');
const { generateToken: signUser } = require('../../api/_lib/auth');
const ga = require('../../api/_lib/guestAccess');

const SCHEMA_KEYS = [
  'guest_access.core.v1', 'guest_access.task_comments_guest.v1', 'guest_access.task_votes_guest.v1',
  'guest_access.unique_name.v1', 'guest_access.event_items_flag.v1',
  'plans.users_plan_cols.v1',
];
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const ALL_PERMS = Object.fromEntries(ga.PERMISSION_KEYS.map((k) => [k, true]));
const NO_PERMS = Object.fromEntries(ga.PERMISSION_KEYS.map((k) => [k, k === 'view_event']));

// routes: Array<[RegExp, (params, sql) => rows | {rows,rowCount}]>
function fakePool(routes = [], { rateHits = 1, plan = 'pro' } = {}) {
  const calls = [];
  const base = [
    [/SELECT key FROM app_schema_marks/, () => SCHEMA_KEYS.map((key) => ({ key }))],
    [/INSERT INTO guest_rate_limits/, () => [{ hits: rateHits }]],
    [/SELECT plan, plan_expires_at, plan_comp FROM users/, () => [{ plan, plan_expires_at: null, plan_comp: false }]],
  ];
  return {
    calls,
    ran: (re) => calls.some((c) => re.test(c.text)),
    async query(sql, params = []) {
      const text = String(sql);
      calls.push({ text, params });
      for (const [re, fn] of [...routes, ...base]) {
        if (re.test(text)) {
          const out = await fn(params, text);
          const rows = Array.isArray(out) ? out : (out?.rows || []);
          return { rows, rowCount: out?.rowCount ?? rows.length };
        }
      }
      return { rows: [], rowCount: 0 };
    },
  };
}

const ownerAuth = { authorization: `Bearer ${signUser({ id: 1, email: 'max@example.test', name: 'Max' })}` };
const otherAuth = { authorization: `Bearer ${signUser({ id: 2, email: 'tom@example.test', name: 'Tom' })}` };

function taskRoute(ownerId = 1) {
  return [/FROM tasks t\s+LEFT JOIN task_permissions tp/, ([id]) => (String(id) === '42'
    ? [{ id: 42, user_id: ownerId, date: '2026-05-01', type: 'event', title: 'Geburtstag', recurrence_rule: null, recurrence_parent_id: null }]
    : [])];
}

function guestSession(token, permissions, extra = {}) {
  return [/FROM task_guest_sessions s/, ([hash]) => (hash === sha(token) ? [{
    id: 7, task_id: 42, invite_id: 3, name: 'Sarah', avatar_color: '#FF9500', permissions,
    expires_at: new Date(Date.now() + 86400000), occurrence_date: null,
    invite_expires_at: new Date(Date.now() + 86400000), owner_id: 1, ...extra,
  }] : [])];
}

// ── 1/2: Pro-Pruefung beim Erstellen ──
test('Pro-Nutzer erstellt Gastlink: zufaelliger Token, nur Hash gespeichert', async () => {
  currentPool = fakePool([
    taskRoute(1),
    [/SELECT COUNT\(\*\)::int AS n FROM task_guest_invites/, () => [{ n: 0 }]],
    [/INSERT INTO task_guest_invites/, (p) => [{ id: 3, task_id: p[0], occurrence_date: p[1], label: p[5], permissions: JSON.parse(p[6]), max_guests: p[7], expires_at: p[8], created_at: new Date() }]],
  ], { plan: 'pro' });
  const res = await invoke(handler, { method: 'POST', path: 'invites', headers: ownerAuth, body: { taskId: 42, duration: '7d' } });
  assert.equal(res.statusCode, 201);
  assert.match(res.body.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(res.body.path, `/gast/${res.body.token}`);
  const insert = currentPool.calls.find((c) => /INSERT INTO task_guest_invites/.test(c.text));
  assert.equal(insert.params[2], sha(res.body.token), 'nur SHA-256 in der DB');
  assert.ok(!insert.params.includes(res.body.token), 'Klartext-Token wird nicht gespeichert');
  const exp = new Date(insert.params[8]).getTime();
  assert.ok(Math.abs(exp - (Date.now() + 7 * 86400000)) < 60000, 'Ablauf 7 Tage');
});

test('Team-Nutzer darf ebenfalls Gastlinks erstellen', async () => {
  currentPool = fakePool([
    taskRoute(1),
    [/SELECT COUNT\(\*\)::int AS n FROM task_guest_invites/, () => [{ n: 0 }]],
    [/INSERT INTO task_guest_invites/, () => [{ id: 3, permissions: {} }]],
  ], { plan: 'team' });
  const res = await invoke(handler, { method: 'POST', path: 'invites', headers: ownerAuth, body: { taskId: 42, duration: '24h' } });
  assert.equal(res.statusCode, 201);
});

test('Nicht-Pro-Nutzer kann keinen Gastlink erstellen (402)', async () => {
  currentPool = fakePool([taskRoute(1)], { plan: 'free' });
  const res = await invoke(handler, { method: 'POST', path: 'invites', headers: ownerAuth, body: { taskId: 42, duration: '7d' } });
  assert.equal(res.statusCode, 402);
  assert.equal(res.body.upgrade_required, true);
  assert.equal(res.body.feature, 'guestAccess');
  assert.equal(currentPool.ran(/INSERT INTO task_guest_invites/), false);
});

test('Nur der Ersteller des Termins kann Gaeste einladen (403)', async () => {
  currentPool = fakePool([taskRoute(1)], { plan: 'pro' });
  const res = await invoke(handler, { method: 'POST', path: 'invites', headers: otherAuth, body: { taskId: 42, duration: '7d' } });
  assert.equal(res.statusCode, 403);
  assert.equal(currentPool.ran(/INSERT INTO task_guest_invites/), false);
});

test('Ohne Anmeldung keine Verwaltung (401)', async () => {
  currentPool = fakePool();
  const res = await invoke(handler, { method: 'POST', path: 'invites', body: { taskId: 42 } });
  assert.equal(res.statusCode, 401);
});

test('Widerruf ist auch ohne Pro moeglich und loescht Gaeste', async () => {
  currentPool = fakePool([
    [/FROM task_guest_invites i JOIN tasks t/, () => [{ id: 3, task_id: 42, owner_id: 1 }]],
  ], { plan: 'free' });
  const res = await invoke(handler, { method: 'DELETE', path: 'invites/3', headers: ownerAuth });
  assert.equal(res.statusCode, 200);
  assert.ok(currentPool.ran(/DELETE FROM task_guests WHERE invite_id/));
  assert.ok(currentPool.ran(/DELETE FROM task_guest_invites WHERE id/));
  assert.equal(currentPool.ran(/DELETE FROM tasks|UPDATE tasks/), false, 'Termin bleibt unberuehrt');
});

test('Fremde Einladung kann nicht widerrufen werden', async () => {
  currentPool = fakePool([[/FROM task_guest_invites i JOIN tasks t/, () => [{ id: 3, task_id: 42, owner_id: 1 }]]]);
  const res = await invoke(handler, { method: 'DELETE', path: 'invites/3', headers: otherAuth });
  assert.equal(res.statusCode, 404);
  assert.equal(currentPool.ran(/DELETE FROM task_guest_invites/), false);
});

// ── Link oeffnen ──
test('Ungueltig geformter Link wird ohne DB-Suche abgelehnt', async () => {
  currentPool = fakePool();
  const res = await invoke(handler, { path: 'open/1' });
  assert.equal(res.statusCode, 404);
  assert.equal(currentPool.ran(/FROM task_guest_invites i/), false);
});

test('Unbekannter / abgelaufener Link -> 404, Abfrage prueft Ablauf', async () => {
  currentPool = fakePool();
  const res = await invoke(handler, { path: `open/${ga.generateToken()}` });
  assert.equal(res.statusCode, 404);
  const q = currentPool.calls.find((c) => /FROM task_guest_invites i/.test(c.text));
  assert.match(q.text, /i\.expires_at > NOW\(\)/);
});

test('Rate Limit gegen automatisierte Zugriffsversuche (429)', async () => {
  currentPool = fakePool([], { rateHits: 61 });
  const res = await invoke(handler, { path: `open/${ga.generateToken()}` });
  assert.equal(res.statusCode, 429);
  const res2 = await invoke(handler, { method: 'POST', path: 'join', body: { token: ga.generateToken(), name: 'Bot' } });
  assert.equal(res2.statusCode, 429);
});

// ── Link-Vorschau (WhatsApp & Co.) ──
test('Link-Vorschau: Einladungstext mit Termin, ohne Gastnamen, HTML escaped', async () => {
  const token = ga.generateToken();
  currentPool = fakePool([[/FROM task_guest_invites i/, () => [{
    id: 3, task_id: 42, label: 'Sarah', task_title: 'Grillen <script>', task_date: '2026-06-20', task_time: '18:00:00',
    organizer_name: 'Max Muster', occurrence_date: null, max_guests: 1, guest_count: 0, expires_at: new Date(Date.now() + 1e7),
    task_poll_question: 'Was <essen> wir?',
  }]]]);
  const res = await invoke(handler, { path: `preview/${token}` });
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /<meta property="og:title" content="Max lädt dich ein: Grillen &lt;script&gt;">/);
  assert.match(res.body, /18:00 Uhr/);
  assert.match(res.body, /Umfrage: „Was &lt;essen&gt; wir\?“/);
  assert.match(res.body, /Als Gast dabei/);
  // Grosses Vorschaubild fuer WhatsApp & Co.
  assert.match(res.body, /og:image" content="[^"]+\/og\/guest-invite\.jpg(\?v=\d+)?"/);
  assert.match(res.body, /twitter:card" content="summary_large_image"/);
  assert.ok(!res.body.includes('<script>'));
  assert.ok(!res.body.includes('Sarah'), 'Label des Links bleibt privat');
  assert.ok(!res.body.includes('Muster'), 'nur Vorname');
});

test('Gastseite (page): liefert HTML mit Einladungs-Vorschau statt App-Beschreibung', async () => {
  currentPool = fakePool();
  const res = await invoke(handler, { path: `page/${ga.generateToken()}` });
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /og:title" content="Du bist eingeladen/);
  assert.ok(!res.body.includes('smarte Produktivit'));
});

test('Link-Vorschau: ungueltiger Link zeigt allgemeine Einladung', async () => {
  currentPool = fakePool();
  const res = await invoke(handler, { path: 'preview/kaputt' });
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /og:title" content="Du bist eingeladen/);
});

test('Beitritt: Name ist Pflicht', async () => {
  const token = ga.generateToken();
  currentPool = fakePool([[/FROM task_guest_invites i/, () => [{ id: 3, task_id: 42, permissions: {}, max_guests: 1, guest_count: 0, expires_at: new Date(Date.now() + 1e7) }]]]);
  const res = await invoke(handler, { method: 'POST', path: 'join', body: { token, name: ' ' } });
  assert.equal(res.statusCode, 400);
  assert.equal(currentPool.ran(/INSERT INTO task_guests/), false);
});

// ── Gast-Sitzung ──
test('Gast-Endpunkte ohne / mit unbekanntem Token -> 401; Ablauf wird bei jedem Zugriff geprueft', async () => {
  currentPool = fakePool();
  assert.equal((await invoke(handler, { path: 'me' })).statusCode, 401);
  const res = await invoke(handler, { path: 'me', headers: { authorization: `Guest ${ga.generateToken()}` } });
  assert.equal(res.statusCode, 401);
  const q = currentPool.calls.find((c) => /FROM task_guest_sessions s/.test(c.text));
  assert.match(q.text, /g\.expires_at > NOW\(\)/);
  assert.match(q.text, /i\.expires_at > NOW\(\)/);
});

test('Bearer-Token eines Nutzers oeffnet keine Gastsitzung', async () => {
  currentPool = fakePool();
  const res = await invoke(handler, { path: 'me', headers: ownerAuth });
  assert.equal(res.statusCode, 401);
});

test('Gast kann keine verbotenen Aktionen ausfuehren (403, keine Schreibzugriffe)', async () => {
  const token = ga.generateToken();
  const auth = { authorization: `Guest ${token}` };
  currentPool = fakePool([guestSession(token, NO_PERMS)]);
  const cases = [
    { method: 'POST', path: 'me/vote', body: { status: 'yes' } },
    { method: 'POST', path: 'me/comments', body: { text: 'Hallo' } },
    { method: 'PATCH', path: 'me/items/5', body: { claim: true } },
    { method: 'PATCH', path: 'me/event', body: { title: 'Gehackt' } },
    { method: 'POST', path: 'me/invites', body: { duration: '7d' } },
  ];
  for (const c of cases) {
    const res = await invoke(handler, { ...c, headers: auth });
    assert.equal(res.statusCode, 403, `${c.method} ${c.path}`);
  }
  assert.equal(currentPool.ran(/INSERT INTO task_votes|INSERT INTO task_comments|UPDATE task_event_items|UPDATE tasks|INSERT INTO task_guest_invites/), false);
});

test('Gastansicht enthaelt nur freigegebene Bereiche', async () => {
  const token = ga.generateToken();
  currentPool = fakePool([
    guestSession(token, NO_PERMS),
    [/FROM tasks t LEFT JOIN users u ON u.id = t.user_id\s+WHERE t.id = \$1/, ([id]) => (id === 42
      ? [{ id: 42, title: 'Geburtstag', description: 'Party', date: '2026-05-01', time: '18:00:00', organizer_name: 'Max Mustermann', type: 'event' }]
      : [])],
  ]);
  const res = await invoke(handler, { path: 'me', headers: { authorization: `Guest ${token}` } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.event.title, 'Geburtstag');
  assert.equal(res.body.event.organizer_name, 'Max', 'nur Vorname');
  for (const key of ['participants', 'comments', 'items', 'notes', 'files', 'rsvp']) {
    assert.equal(key in res.body, false, `${key} darf ohne Recht nicht enthalten sein`);
  }
  // Die Termin-Abfrage ist an die Termin-ID des Gasts gebunden – keine anderen Termine.
  const q = currentPool.calls.filter((c) => /FROM tasks t/.test(c.text));
  assert.ok(q.every((c) => c.params[0] === 42));
});

test('Gast darf erlaubte Aufgabe uebernehmen', async () => {
  const token = ga.generateToken();
  currentPool = fakePool([
    guestSession(token, ga.DEFAULT_PERMISSIONS, { enable_event_items: true }),
    [/SELECT id, assigned_user_id, assigned_guest_id, done FROM task_event_items/, () => [{ id: 5, assigned_user_id: null, assigned_guest_id: null, done: false }]],
    [/UPDATE task_event_items SET assigned_guest_id = \$2/, () => ({ rows: [], rowCount: 1 })],
  ]);
  const res = await invoke(handler, { method: 'PATCH', path: 'me/items/5', body: { claim: true }, headers: { authorization: `Guest ${token}` } });
  assert.equal(res.statusCode, 200);
  const upd = currentPool.calls.find((c) => /UPDATE task_event_items SET assigned_guest_id = \$2/.test(c.text));
  assert.deepEqual(upd.params, [5, 7]);
  assert.match(upd.text, /assigned_user_id IS NULL/, 'bereits vergebene Aufgaben werden nicht uebernommen');
});

test('Bereits vergebene Aufgabe kann nicht uebernommen werden (409)', async () => {
  const token = ga.generateToken();
  currentPool = fakePool([
    guestSession(token, ga.DEFAULT_PERMISSIONS, { enable_event_items: true }),
    [/SELECT id, assigned_user_id, assigned_guest_id, done FROM task_event_items/, () => [{ id: 5, assigned_user_id: 9, assigned_guest_id: null }]],
    [/UPDATE task_event_items SET assigned_guest_id = \$2/, () => ({ rows: [], rowCount: 0 })],
  ]);
  const res = await invoke(handler, { method: 'PATCH', path: 'me/items/5', body: { claim: true }, headers: { authorization: `Guest ${token}` } });
  assert.equal(res.statusCode, 409);
});

test('Gast kann nur EIGENE Aufgaben abhaken', async () => {
  const token = ga.generateToken();
  currentPool = fakePool([
    guestSession(token, ga.DEFAULT_PERMISSIONS, { enable_event_items: true }),
    [/SELECT id, assigned_user_id, assigned_guest_id, done FROM task_event_items/, () => [{ id: 5, assigned_guest_id: 99 }]],
    [/SELECT assigned_guest_id FROM task_event_items/, () => [{ assigned_guest_id: 99 }]],
  ]);
  const res = await invoke(handler, { method: 'PATCH', path: 'me/items/5', body: { done: true }, headers: { authorization: `Guest ${token}` } });
  assert.equal(res.statusCode, 403);
  assert.equal(currentPool.ran(/UPDATE task_event_items SET done/), false);
});

test('Gast beantwortet Umfrage nur mit erlaubtem Wert', async () => {
  const token = ga.generateToken();
  currentPool = fakePool([guestSession(token, ga.DEFAULT_PERMISSIONS, { enable_group_rsvp: true })]);
  const bad = await invoke(handler, { method: 'POST', path: 'me/vote', body: { status: 'maybe; DROP TABLE' }, headers: { authorization: `Guest ${token}` } });
  assert.equal(bad.statusCode, 400);
  await invoke(handler, { method: 'POST', path: 'me/vote', body: { status: 'yes' }, headers: { authorization: `Guest ${token}` } });
  const ins = currentPool.calls.find((c) => /INSERT INTO task_votes/.test(c.text));
  assert.deepEqual(ins.params, [42, 7, 'yes', null]);
});

test('Gast kann nicht abstimmen, wenn die Abstimmung am Termin aus ist', async () => {
  const token = ga.generateToken();
  currentPool = fakePool([guestSession(token, ga.DEFAULT_PERMISSIONS, { enable_group_rsvp: false })]);
  const res = await invoke(handler, { method: 'POST', path: 'me/vote', body: { status: 'yes' }, headers: { authorization: `Guest ${token}` } });
  assert.equal(res.statusCode, 409);
  assert.equal(currentPool.ran(/INSERT INTO task_votes/), false);
});

test('Weitere Gaeste: Rechte und Ablauf werden auf den Einladenden begrenzt', async () => {
  const token = ga.generateToken();
  const perms = { ...ga.DEFAULT_PERMISSIONS, invite_guests: true };
  const guestExpires = new Date(Date.now() + 86400000);
  currentPool = fakePool([
    guestSession(token, perms, { expires_at: guestExpires }),
    [/SELECT COUNT\(\*\)::int AS n FROM task_guest_invites/, () => [{ n: 0 }]],
    [/INSERT INTO task_guest_invites/, () => [{ id: 4 }]],
  ], { plan: 'pro' });
  const res = await invoke(handler, {
    method: 'POST', path: 'me/invites', headers: { authorization: `Guest ${token}` },
    body: { duration: '30d', permissions: ALL_PERMS, max_guests: 999 },
  });
  assert.equal(res.statusCode, 201);
  const ins = currentPool.calls.find((c) => /INSERT INTO task_guest_invites/.test(c.text));
  const stored = JSON.parse(ins.params[6]);
  assert.equal(stored.edit_event, false);
  assert.equal(stored.view_files, false);
  assert.equal(stored.view_notes, false);
  assert.ok(new Date(ins.params[8]).getTime() <= guestExpires.getTime(), 'nicht laenger als eigener Zugang');
  assert.equal(ins.params[4], 7, 'created_by_guest_id');
  assert.equal(ins.params[7], 10, 'max_guests gedeckelt');
});

test('Gast kann keine Gaeste einladen, wenn der Organisator kein Pro mehr hat', async () => {
  const token = ga.generateToken();
  currentPool = fakePool([guestSession(token, { ...ga.DEFAULT_PERMISSIONS, invite_guests: true })], { plan: 'free' });
  const res = await invoke(handler, { method: 'POST', path: 'me/invites', body: { duration: '7d' }, headers: { authorization: `Guest ${token}` } });
  assert.equal(res.statusCode, 403);
});

test('Serientermine koennen von Gaesten nicht bearbeitet werden', async () => {
  const token = ga.generateToken();
  currentPool = fakePool([guestSession(token, ALL_PERMS, { occurrence_date: '2026-05-01' })]);
  const res = await invoke(handler, { method: 'PATCH', path: 'me/event', body: { title: 'X' }, headers: { authorization: `Guest ${token}` } });
  assert.equal(res.statusCode, 409);
});

test('Termin bearbeiten mit Recht: nur Termin des Gasts wird geaendert', async () => {
  const token = ga.generateToken();
  currentPool = fakePool([guestSession(token, ALL_PERMS)]);
  await invoke(handler, { method: 'PATCH', path: 'me/event', body: { title: 'Neu', user_id: 99 }, headers: { authorization: `Guest ${token}` } });
  const upd = currentPool.calls.find((c) => /UPDATE tasks SET/.test(c.text));
  assert.ok(upd);
  assert.doesNotMatch(upd.text, /user_id/);
  assert.equal(upd.params[upd.params.length - 1], 42);
});

// ── Eindeutige Gastnamen: ein Name wird nie "uebernommen" ──
function inviteRoute() {
  return [/FROM task_guest_invites i/, () => [{
    id: 3, task_id: 42, occurrence_date: null, permissions: ga.DEFAULT_PERMISSIONS,
    max_guests: 10, guest_count: 1, expires_at: new Date(Date.now() + 1e7),
  }]];
}

test('Beitritt mit bereits vergebenem Gastnamen -> 409, kein Zugriff auf den bestehenden Gast', async () => {
  const token = ga.generateToken();
  currentPool = fakePool([
    inviteRoute(),
    [/SELECT 1 FROM task_guests WHERE task_id = \$1 AND LOWER\(name\) = LOWER\(\$2\)/, () => [{ '?column?': 1 }]],
  ]);
  const res = await invoke(handler, { method: 'POST', path: 'join', body: { token, name: 'sarah' } });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'name_taken');
  assert.equal(res.body.guest_token, undefined);
  assert.equal(currentPool.ran(/INSERT INTO task_guests/), false);
  assert.equal(currentPool.ran(/INSERT INTO task_guest_sessions/), false, 'keine Sitzung fuer fremden Gast');
});

test('Gastname darf nicht dem Namen eines registrierten Teilnehmers entsprechen', async () => {
  const token = ga.generateToken();
  currentPool = fakePool([
    inviteRoute(),
    [/SELECT t\.user_id, u\.name, u\.avatar_color FROM tasks t/, () => [{ user_id: 1, name: 'Max Mustermann', avatar_color: '#007AFF' }]],
  ]);
  const res = await invoke(handler, { method: 'POST', path: 'join', body: { token, name: '  max   MUSTERMANN ' } });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'name_taken');
  assert.equal(currentPool.ran(/INSERT INTO task_guests/), false);
});

test('Paralleler Beitritt mit gleichem Namen: Unique-Index greift -> 409 name_taken', async () => {
  const token = ga.generateToken();
  currentPool = fakePool([
    inviteRoute(),
    [/SELECT COUNT\(\*\)::int AS n FROM task_guests/, () => [{ n: 1 }]],
    [/INSERT INTO task_guests/, () => { const e = new Error('duplicate'); e.code = '23505'; throw e; }],
  ]);
  const res = await invoke(handler, { method: 'POST', path: 'join', body: { token, name: 'Lena' } });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'name_taken');
  assert.equal(currentPool.ran(/INSERT INTO task_guest_sessions/), false);
});

test('Beitritt mit freiem Namen legt neuen Gast an; abgelaufene Gaeste geben Namen frei', async () => {
  const token = ga.generateToken();
  currentPool = fakePool([
    inviteRoute(),
    [/SELECT COUNT\(\*\)::int AS n FROM task_guests/, () => [{ n: 1 }]],
    [/INSERT INTO task_guests/, (p) => [{ id: 8, name: p[2], avatar_color: p[3], permissions: JSON.parse(p[4]), expires_at: p[5] }]],
  ]);
  const res = await invoke(handler, { method: 'POST', path: 'join', body: { token, name: 'Lena' } });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.guest.name, 'Lena');
  assert.ok(currentPool.ran(/DELETE FROM task_guests g USING task_guest_invites i[\s\S]*expires_at <= NOW\(\)/));
  assert.equal(currentPool.ran(/SELECT id, name, avatar_color, permissions, expires_at FROM task_guests/), false,
    'kein Wiedererkennen ueber den Namen');
});

test('Voller Link verraet nicht, ob ein Name vergeben ist (invite_full vor Namenspruefung)', async () => {
  const token = ga.generateToken();
  currentPool = fakePool([
    [/FROM task_guest_invites i/, () => [{ id: 3, task_id: 42, permissions: {}, max_guests: 1, guest_count: 1, expires_at: new Date(Date.now() + 1e7) }]],
    [/SELECT 1 FROM task_guests WHERE task_id = \$1 AND LOWER\(name\)/, () => [{ '?column?': 1 }]],
  ]);
  const res = await invoke(handler, { method: 'POST', path: 'join', body: { token, name: 'Sarah' } });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'invite_full');
  assert.equal(currentPool.ran(/SELECT 1 FROM task_guests WHERE task_id/), false);
});

// ── Aufgaben zum Termin: optional wie die Abstimmung ──
test('Gastansicht ohne aktivierte Aufgaben enthaelt keine Aufgaben', async () => {
  const token = ga.generateToken();
  currentPool = fakePool([
    guestSession(token, { ...NO_PERMS, view_items: true }),
    [/FROM tasks t LEFT JOIN users u ON u.id = t.user_id\s+WHERE t.id = \$1/, () => [{ id: 42, title: 'Grillen', enable_event_items: false }]],
  ]);
  const res = await invoke(handler, { path: 'me', headers: { authorization: `Guest ${token}` } });
  assert.equal(res.statusCode, 200);
  assert.equal('items' in res.body, false);
  assert.equal(currentPool.ran(/FROM task_event_items it/), false);
});

test('Gast kann Aufgaben nicht aendern, wenn sie fuer den Termin deaktiviert sind', async () => {
  const token = ga.generateToken();
  currentPool = fakePool([guestSession(token, ga.DEFAULT_PERMISSIONS, { enable_event_items: false })]);
  const res = await invoke(handler, { method: 'PATCH', path: 'me/items/5', body: { claim: true }, headers: { authorization: `Guest ${token}` } });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'items_disabled');
  assert.equal(currentPool.ran(/UPDATE task_event_items/), false);
});

test('Mitglied kann ohne Aktivierung keine Aufgabe anlegen; GET meldet enabled=false', async () => {
  currentPool = fakePool([taskRoute(1)]);
  const add = await invoke(handler, { method: 'POST', path: 'items', headers: ownerAuth, body: { taskId: 42, title: 'Kuchen' } });
  assert.equal(add.statusCode, 409);
  assert.equal(currentPool.ran(/INSERT INTO task_event_items/), false);
  const get = await invoke(handler, { path: 'items', query: { taskId: '42' }, headers: ownerAuth });
  assert.equal(get.statusCode, 200);
  assert.equal(get.body.enabled, false);
  assert.deepEqual(get.body.items, []);
});

test('Aufgaben ein-/ausschalten: nur Ersteller oder Bearbeiter', async () => {
  currentPool = fakePool([taskRoute(1)]);
  const denied = await invoke(handler, { method: 'PUT', path: 'items/settings', headers: otherAuth, body: { taskId: 42, enabled: true } });
  assert.equal(denied.statusCode, 403);
  assert.equal(currentPool.ran(/UPDATE tasks SET enable_event_items/), false);

  const ok = await invoke(handler, { method: 'PUT', path: 'items/settings', headers: ownerAuth, body: { taskId: 42, enabled: true } });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.enabled, true);
  const upd = currentPool.calls.find((c) => /UPDATE tasks SET enable_event_items/.test(c.text));
  // Ergaenzen-Erlaubnis bleibt unveraendert (Standard: an)
  assert.deepEqual(upd.params, [42, true, true]);

  const off = await invoke(handler, { method: 'PUT', path: 'items/settings', headers: ownerAuth, body: { taskId: 42, allow_add: false } });
  assert.equal(off.statusCode, 200);
  assert.equal(off.body.allow_add, false);
  const upd2 = currentPool.calls.filter((c) => /UPDATE tasks SET enable_event_items/.test(c.text)).pop();
  assert.equal(upd2.params[2], false);
});

test('Ablauf-Loeschung entfernt nur Gastdaten, nie Termine oder Nutzer', async () => {
  currentPool = fakePool();
  await ga.purgeExpiredGuests(currentPool);
  assert.ok(currentPool.ran(/DELETE FROM task_guests WHERE expires_at <= NOW\(\)/));
  assert.ok(currentPool.ran(/DELETE FROM task_guest_invites WHERE expires_at <= NOW\(\)/));
  assert.equal(currentPool.ran(/DELETE FROM (tasks|users|group_members|task_comments|task_votes)\b/), false);
});
