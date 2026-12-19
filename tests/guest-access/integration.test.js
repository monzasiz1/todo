// End-to-End-Test der Abnahmekriterien gegen eine ECHTE Postgres-Datenbank.
//
//   TEST_DATABASE_URL=postgres://... node --test tests/guest-access
//
// Laeuft in einem eigenen, temporaeren Schema (search_path) und loescht es am
// Ende wieder. Ohne TEST_DATABASE_URL wird der Test uebersprungen. Er weigert
// sich, gegen DATABASE_URL (Produktion) zu laufen.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const TEST_URL = process.env.TEST_DATABASE_URL;
const skip = !TEST_URL
  ? 'TEST_DATABASE_URL nicht gesetzt'
  : (process.env.DATABASE_URL && process.env.DATABASE_URL === TEST_URL ? 'TEST_DATABASE_URL darf nicht DATABASE_URL sein' : false);

test('Gastzugaenge: Abnahmeszenarien 1–13 (echte DB)', { skip }, async (t) => {
  const { Client } = require('pg');
  const schema = `guest_access_test_${crypto.randomBytes(4).toString('hex')}`;
  const withPath = (url) => `${url}${url.includes('?') ? '&' : '?'}options=${encodeURIComponent(`-c search_path=${schema}`)}`;

  const isLocal = /@(localhost|127\.0\.0\.1)[:/]/.test(TEST_URL);
  if (isLocal) process.env.DB_SSL = 'disable';
  const admin = new Client({ connectionString: TEST_URL, ssl: isLocal ? false : { rejectUnauthorized: false } });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  t.after(async () => {
    await admin.query(`DROP SCHEMA ${schema} CASCADE`).catch(() => {});
    await admin.end();
  });

  // Minimales Bestands-Schema (wie in Produktion: user_id NOT NULL auf Kommentaren/Stimmen)
  await admin.query(`SET search_path TO ${schema}`);
  await admin.query(`
    CREATE TABLE users (id SERIAL PRIMARY KEY, name TEXT, email TEXT, avatar_color TEXT DEFAULT '#007AFF', avatar_url TEXT, profile_visibility TEXT DEFAULT 'everyone',
      plan TEXT DEFAULT 'free', plan_expires_at TIMESTAMPTZ, plan_comp BOOLEAN NOT NULL DEFAULT FALSE,
      plan_cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE);
    CREATE TABLE tasks (id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL, description TEXT, date DATE, date_end DATE, time TIME, time_end TIME, location TEXT,
      type TEXT DEFAULT 'event', visibility TEXT DEFAULT 'private', recurrence_rule TEXT, recurrence_parent_id INTEGER,
      enable_group_rsvp BOOLEAN DEFAULT TRUE, updated_at TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE task_permissions (task_id INTEGER, user_id INTEGER, can_view BOOLEAN, can_edit BOOLEAN);
    CREATE TABLE friends (user_id INTEGER, friend_id INTEGER, status TEXT);
    CREATE TABLE groups (id SERIAL PRIMARY KEY, name TEXT);
    CREATE TABLE group_members (group_id INTEGER, user_id INTEGER, role TEXT DEFAULT 'member');
    CREATE TABLE group_tasks (group_id INTEGER, task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE, subgroup_id INTEGER);
    CREATE TABLE group_subgroup_members (subgroup_id INTEGER, user_id INTEGER);
    CREATE TABLE task_comments (id SERIAL PRIMARY KEY, task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, emoji TEXT, text TEXT, occurrence_date DATE,
      created_at TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE task_votes (id SERIAL PRIMARY KEY, task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, status TEXT, occurrence_date DATE,
      created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE task_attachments (id SERIAL PRIMARY KEY, task_id INTEGER, user_id INTEGER, file_name TEXT,
      file_type TEXT, file_size INTEGER, file_data TEXT, created_at TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE notes (id SERIAL PRIMARY KEY, user_id INTEGER, title TEXT, content TEXT, linked_task_id TEXT,
      updated_at TIMESTAMPTZ DEFAULT NOW());
  `);

  const ins = async (sql, params) => (await admin.query(sql, params)).rows[0];
  const max = await ins(`INSERT INTO users (name, email, plan) VALUES ('Max Muster', 'max@x.test', 'pro') RETURNING id`);
  const lisa = await ins(`INSERT INTO users (name, email) VALUES ('Lisa', 'lisa@x.test') RETURNING id`);
  const tom = await ins(`INSERT INTO users (name, email) VALUES ('Tom', 'tom@x.test') RETURNING id`);
  const group = await ins(`INSERT INTO groups (name) VALUES ('Familie') RETURNING id`);
  const party = await ins(`INSERT INTO tasks (user_id, title, description, date, time, location)
    VALUES ($1, 'Geburtstagsvorbereitung', 'Wir planen die Party', '2026-06-01', '18:00', 'Park') RETURNING id`, [max.id]);
  const secret = await ins(`INSERT INTO tasks (user_id, title, date) VALUES ($1, 'Privater Arzttermin', '2026-06-02') RETURNING id`, [max.id]);
  const tomsTask = await ins(`INSERT INTO tasks (user_id, title, date) VALUES ($1, 'Toms Termin', '2026-06-03') RETURNING id`, [tom.id]);
  for (const u of [max, lisa, tom]) await admin.query('INSERT INTO group_members (group_id, user_id) VALUES ($1, $2)', [group.id, u.id]);
  await admin.query('INSERT INTO group_tasks (group_id, task_id) VALUES ($1, $2)', [group.id, party.id]);
  await admin.query(`INSERT INTO notes (user_id, title, content, linked_task_id) VALUES ($1, 'Einkauf', '<p>Ballons</p>', $2)`, [max.id, String(party.id)]);
  await admin.query(`INSERT INTO task_comments (task_id, user_id, text, emoji) VALUES ($1, $2, 'Ich bringe Musik mit', '💬')`, [party.id, lisa.id]);

  // App-Module erst jetzt laden – mit dem Test-Schema als DATABASE_URL.
  process.env.DATABASE_URL = withPath(TEST_URL);
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-guest-access-0123456789abcdef';
  process.env.DB_AUTO_MIGRATIONS = '0';
  process.env.DB_SCHEMA_INIT_ON_START = '0';
  const handler = require('../../api/guest-access');
  const votesHandler = require('../../api/task-votes');
  const ga = require('../../api/_lib/guestAccess');
  const { getPool } = require('../../api/_lib/db');
  const { generateToken: sign } = require('../../api/_lib/auth');
  const { invoke } = require('./helpers');
  t.after(async () => { await getPool().end().catch(() => {}); });

  const bearer = (u, name) => ({ authorization: `Bearer ${sign({ id: u.id, email: `${name}@x.test`, name })}` });
  const asMax = bearer(max, 'Max');
  const asTom = bearer(tom, 'Tom');
  const asLisa = bearer(lisa, 'Lisa');
  const guest = (token) => ({ authorization: `Guest ${token}` });
  let ipCounter = 0;
  const call = (opts) => invoke(handler, { ip: `198.51.100.${(ipCounter++ % 200) + 1}`, ...opts });

  // 1. Pro-Nutzer erstellt einen Gastlink
  const created = await call({ method: 'POST', path: 'invites', headers: asMax,
    body: { taskId: party.id, duration: '7d', label: 'Sarah' } });
  assert.equal(created.statusCode, 201, JSON.stringify(created.body));
  const token1 = created.body.token;

  // 2. Nicht-Pro-Nutzer kann keinen Gastlink erstellen
  const denied = await call({ method: 'POST', path: 'invites', headers: asTom, body: { taskId: tomsTask.id, duration: '7d' } });
  assert.equal(denied.statusCode, 402);
  // ... und auch nicht fuer fremde Termine
  assert.equal((await call({ method: 'POST', path: 'invites', headers: asLisa, body: { taskId: party.id, duration: '7d' } })).statusCode, 403);

  // 3. Gast oeffnet den Link und hinterlegt seinen Namen
  const opened = await call({ path: `open/${token1}` });
  assert.equal(opened.statusCode, 200);
  assert.equal(opened.body.invite.title, 'Geburtstagsvorbereitung');
  assert.equal(opened.body.invite.organizer_name, 'Max');
  const joined = await call({ method: 'POST', path: 'join', body: { token: token1, name: 'Sarah' } });
  assert.equal(joined.statusCode, 201, JSON.stringify(joined.body));
  const sarah = joined.body.guest_token;

  // 4. Gast sieht nur den freigegebenen Termin
  const view = await call({ path: 'me', headers: guest(sarah) });
  assert.equal(view.statusCode, 200);
  assert.equal(view.body.event.title, 'Geburtstagsvorbereitung');
  const raw = JSON.stringify(view.body);
  assert.ok(!raw.includes('Privater Arzttermin'));
  assert.ok(!raw.includes('@x.test'), 'keine E-Mail-Adressen');
  assert.equal('notes' in view.body, false, 'Notizen nicht freigegeben');
  assert.equal('files' in view.body, false, 'Dateien nicht freigegeben');

  // Beigetretene Gaeste stehen in der Abstimmung unter "Offen", bis sie abstimmen
  const beforeVote = await invoke(votesHandler, { headers: asLisa, query: { taskId: String(party.id) } });
  assert.ok(beforeVote.body.unanswered_users.some((u) => u.name === 'Sarah' && u.is_guest === true));

  // 5. Gast beantwortet die Umfrage (Zusage)
  const voted = await call({ method: 'POST', path: 'me/vote', headers: guest(sarah), body: { status: 'yes' } });
  assert.equal(voted.statusCode, 200);
  assert.equal(voted.body.rsvp.my_vote, 'yes');
  // Migration hat user_id auf task_votes nullable gemacht; Gaeste stehen in der bestehenden Tabelle
  const v = await admin.query('SELECT user_id, guest_id FROM task_votes WHERE task_id = $1', [party.id]);
  assert.equal(v.rows.length, 1);
  assert.equal(v.rows[0].user_id, null);

  // registrierte Mitglieder sehen die Gast-Zusage in der bestehenden Abstimmung
  await invoke(votesHandler, { method: 'POST', headers: asLisa, body: { taskId: String(party.id), status: 'no' } });
  const memberVotes = await invoke(votesHandler, { headers: asLisa, query: { taskId: String(party.id) } });
  assert.equal(memberVotes.statusCode, 200);
  assert.ok(memberVotes.body.yes_users.some((u) => u.name === 'Sarah' && u.is_guest === true));
  assert.ok(memberVotes.body.no_users.some((u) => u.name === 'Lisa' && !u.is_guest));
  assert.ok(!memberVotes.body.unanswered_users.some((u) => u.name === 'Sarah'), 'nach der Zusage nicht mehr offen');

  // 6. Aufgaben sind optional wie die Abstimmung: erst nach Aktivierung nutzbar
  assert.equal((await call({ method: 'POST', path: 'items', headers: asMax, body: { taskId: party.id, title: 'Vorab' } })).statusCode, 409);
  assert.equal('items' in (await call({ path: 'me', headers: guest(sarah) })).body, false, 'ohne Aktivierung keine Aufgaben');
  assert.equal((await call({ method: 'PUT', path: 'items/settings', headers: asLisa, body: { taskId: party.id, enabled: true } })).statusCode, 403);
  const enabled = await call({ method: 'PUT', path: 'items/settings', headers: asMax, body: { taskId: party.id, enabled: true } });
  assert.equal(enabled.statusCode, 200, JSON.stringify(enabled.body));
  assert.equal((await call({ path: 'items', headers: asLisa, query: { taskId: party.id } })).body.enabled, true);

  //    Gast uebernimmt eine erlaubte Aufgabe
  await call({ method: 'POST', path: 'items', headers: asMax, body: { taskId: party.id, title: 'Kuchen backen' } });
  const itemsRes = await call({ method: 'POST', path: 'items', headers: asMax, body: { taskId: party.id, title: 'Girlanden' } });
  const [cake, garland] = itemsRes.body.items;
  const claimed = await call({ method: 'PATCH', path: `me/items/${cake.id}`, headers: guest(sarah), body: { claim: true } });
  assert.equal(claimed.statusCode, 200, JSON.stringify(claimed.body));
  assert.equal(claimed.body.items.find((i) => i.id === cake.id).is_mine, true);
  const done = await call({ method: 'PATCH', path: `me/items/${cake.id}`, headers: guest(sarah), body: { done: true } });
  assert.equal(done.body.items.find((i) => i.id === cake.id).done, true);
  await call({ method: 'POST', path: 'me/comments', headers: guest(sarah), body: { text: 'Ich backe den Kuchen!' } });

  // 7. Gast kann keine verbotenen Aktionen ausfuehren
  assert.equal((await call({ method: 'PATCH', path: 'me/event', headers: guest(sarah), body: { title: 'X' } })).statusCode, 403);
  assert.equal((await call({ method: 'POST', path: 'me/invites', headers: guest(sarah), body: { duration: '7d' } })).statusCode, 403);
  assert.equal((await call({ method: 'GET', path: 'invites', headers: guest(sarah), query: { taskId: party.id } })).statusCode, 401);
  assert.equal((await call({ method: 'DELETE', path: 'invites/1', headers: guest(sarah) })).statusCode, 401);
  assert.equal((await admin.query('SELECT title FROM tasks WHERE id = $1', [party.id])).rows[0].title, 'Geburtstagsvorbereitung');

  // 8. Zwei Gaeste nehmen unabhaengig teil
  const created2 = await call({ method: 'POST', path: 'invites', headers: asMax,
    body: { taskId: party.id, duration: '3d', label: 'Daniel', permissions: { ...ga.DEFAULT_PERMISSIONS, view_notes: true } } });
  const token2 = created2.body.token;
  const daniel = (await call({ method: 'POST', path: 'join', body: { token: token2, name: 'Daniel' } })).body.guest_token;
  assert.ok(daniel);
  // fremde Aufgabe von Sarah darf Daniel nicht abhaken / uebernehmen
  assert.equal((await call({ method: 'PATCH', path: `me/items/${cake.id}`, headers: guest(daniel), body: { done: false } })).statusCode, 403);
  assert.equal((await call({ method: 'PATCH', path: `me/items/${cake.id}`, headers: guest(daniel), body: { claim: true } })).statusCode, 409);
  assert.equal((await call({ method: 'PATCH', path: `me/items/${garland.id}`, headers: guest(daniel), body: { claim: true } })).statusCode, 200);

  // 8b. Umfrage zum Termin (wie bei WhatsApp): optional, Einzel-/Mehrfachauswahl
  assert.equal((await call({ method: 'POST', path: 'poll/options', headers: asMax, body: { taskId: party.id, label: 'Pizza' } })).statusCode, 409);
  assert.equal('poll' in (await call({ path: 'me', headers: guest(sarah) })).body, false, 'ohne Aktivierung keine Umfrage');
  assert.equal((await call({ method: 'PUT', path: 'poll/settings', headers: asLisa, body: { taskId: party.id, enabled: true } })).statusCode, 403);
  const pollOn = await call({ method: 'PUT', path: 'poll/settings', headers: asMax,
    body: { taskId: party.id, enabled: true, question: 'Was essen wir?', allow_add: false } });
  assert.equal(pollOn.statusCode, 200, JSON.stringify(pollOn.body));
  assert.equal(pollOn.body.question, 'Was essen wir?');
  await call({ method: 'POST', path: 'poll/options', headers: asMax, body: { taskId: party.id, label: 'Pizza' } });
  const [pizza, grill] = (await call({ method: 'POST', path: 'poll/options', headers: asMax, body: { taskId: party.id, label: 'Grillen' } })).body.options;
  //    ohne Freigabe duerfen Mitglieder keine Antworten ergaenzen
  assert.equal((await call({ method: 'POST', path: 'poll/options', headers: asLisa, body: { taskId: party.id, label: 'Sushi' } })).statusCode, 403);
  //    Einzelauswahl: eine neue Stimme ersetzt die bisherige
  await call({ method: 'POST', path: `poll/${pizza.id}`, headers: asLisa, body: { vote: true } });
  const switched = await call({ method: 'POST', path: `poll/${grill.id}`, headers: asLisa, body: { vote: true } });
  assert.equal(switched.statusCode, 200, JSON.stringify(switched.body));
  assert.deepEqual(switched.body.options.map((o) => [o.label, o.count, o.mine]), [['Pizza', 0, false], ['Grillen', 1, true]]);
  //    Gast stimmt ab
  const guestPoll = await call({ method: 'POST', path: `me/poll/${pizza.id}`, headers: guest(sarah), body: { vote: true } });
  assert.equal(guestPoll.statusCode, 200, JSON.stringify(guestPoll.body));
  assert.equal(guestPoll.body.poll.options.find((o) => o.id === pizza.id).mine, true);
  //    Mehrfachauswahl: beide Stimmen bleiben
  await call({ method: 'PUT', path: 'poll/settings', headers: asMax, body: { taskId: party.id, multi: true } });
  const both = await call({ method: 'POST', path: `poll/${pizza.id}`, headers: asLisa, body: { vote: true } });
  assert.deepEqual(both.body.options.map((o) => o.mine), [true, true]);
  assert.equal(both.body.voter_count, 2);
  assert.ok(both.body.options[0].voters.some((p) => p.name === 'Sarah' && p.is_guest));
  //    Stimme zuruecknehmen
  const undone = await call({ method: 'POST', path: `poll/${pizza.id}`, headers: asLisa, body: { vote: false } });
  assert.equal(undone.body.options.find((o) => o.id === pizza.id).mine, false);
  // persoenlicher Link: dritte Person kommt nicht rein
  const stranger = await call({ method: 'POST', path: 'join', body: { token: token2, name: 'Fremder' } });
  assert.equal(stranger.statusCode, 409);
  assert.equal(stranger.body.code, 'invite_full');
  // ein voller Link verraet nicht, ob ein Name vergeben ist
  assert.equal((await call({ method: 'POST', path: 'join', body: { token: token2, name: 'daniel' } })).body.code, 'invite_full');
  // Namen sind pro Termin eindeutig und werden nie uebernommen – weder als
  // anderer Gast (egal ueber welchen Link) noch als Name eines Mitglieds.
  const created3 = await call({ method: 'POST', path: 'invites', headers: asMax,
    body: { taskId: party.id, duration: '3d', label: 'Gruppe', max_guests: 5 } });
  for (const name of ['daniel', 'SARAH', 'Max Muster']) {
    const taken = await call({ method: 'POST', path: 'join', body: { token: created3.body.token, name } });
    assert.equal(taken.statusCode, 409, name);
    assert.equal(taken.body.code, 'name_taken', name);
    assert.equal(taken.body.guest_token, undefined, name);
  }
  assert.equal((await call({ method: 'DELETE', path: `invites/${created3.body.invite.id}`, headers: asMax })).statusCode, 200);
  const danielSessions = await admin.query(
    `SELECT COUNT(*) AS n FROM task_guest_sessions s JOIN task_guests g ON g.id = s.guest_id WHERE LOWER(g.name) = 'daniel'`
  );
  assert.equal(Number(danielSessions.rows[0].n), 1, 'keine zweite Sitzung fuer Daniel');
  // Daniel darf Notizen sehen (HTML entfernt), Sarah nicht
  const danielView = await call({ path: 'me', headers: guest(daniel) });
  assert.equal(danielView.body.notes[0].text, 'Ballons');

  // 9. Registrierte Nutzer und Gaeste in derselben Teilnehmeruebersicht
  const people = danielView.body.participants;
  const names = people.map((p) => `${p.name}:${p.kind}`).sort();
  assert.deepEqual(names, ['Daniel:guest', 'Lisa:member', 'Max Muster:organizer', 'Sarah:guest', 'Tom:member'].sort());
  const forMembers = await call({ path: 'participants', headers: asLisa, query: { taskId: party.id } });
  assert.deepEqual(forMembers.body.guests.map((g) => g.name).sort(), ['Daniel', 'Sarah']);
  // Gaeste haben keinen Zugriff auf andere Termine derselben Gruppe/des Erstellers
  assert.equal((await call({ path: 'participants', headers: asLisa, query: { taskId: secret.id } })).statusCode, 404);

  // 10. Abgelaufene Links funktionieren nicht mehr
  await admin.query(`UPDATE task_guest_invites SET expires_at = NOW() - INTERVAL '1 second' WHERE id = $1`, [created.body.invite.id]);
  assert.equal((await call({ path: 'me', headers: guest(sarah) })).statusCode, 401, 'Sitzung nach Ablauf ungueltig');
  assert.equal((await call({ path: `open/${token1}` })).statusCode, 404, 'Link nach Ablauf ungueltig');
  assert.equal((await call({ method: 'POST', path: 'join', body: { token: token1, name: 'Sarah' } })).statusCode, 404);

  // 11. Manuell widerrufene Links funktionieren nicht mehr
  const revoke = await call({ method: 'DELETE', path: `invites/${created2.body.invite.id}`, headers: asMax });
  assert.equal(revoke.statusCode, 200);
  assert.equal((await call({ path: 'me', headers: guest(daniel) })).statusCode, 401);
  assert.equal((await call({ path: `open/${token2}` })).statusCode, 404);

  // 12. Gastdaten werden nach Ablauf geloescht (Name, Sitzungen, Kommentare, Zusagen)
  await ga.purgeExpiredGuests(getPool());
  const count = async (sql) => Number((await admin.query(sql)).rows[0].n);
  assert.equal(await count('SELECT COUNT(*) AS n FROM task_guests'), 0);
  assert.equal(await count('SELECT COUNT(*) AS n FROM task_guest_invites'), 0);
  assert.equal(await count('SELECT COUNT(*) AS n FROM task_guest_sessions'), 0);
  assert.equal(await count('SELECT COUNT(*) AS n FROM task_comments WHERE guest_id IS NOT NULL'), 0);
  assert.equal(await count('SELECT COUNT(*) AS n FROM task_votes WHERE guest_id IS NOT NULL'), 0);
  assert.equal(await count(`SELECT COUNT(*) AS n FROM task_comments WHERE text LIKE '%Kuchen%'`), 0);
  // uebernommene Aufgaben werden wieder frei, die Aufgabe selbst bleibt
  const cakeRow = (await admin.query('SELECT assigned_guest_id, title FROM task_event_items WHERE id = $1', [cake.id])).rows[0];
  assert.equal(cakeRow.assigned_guest_id, null);
  assert.equal(cakeRow.title, 'Kuchen backen');

  // 13. Registrierte Nutzer und urspruengliche Termine bleiben vollstaendig erhalten
  assert.equal(await count('SELECT COUNT(*) AS n FROM users'), 3);
  assert.equal(await count('SELECT COUNT(*) AS n FROM tasks'), 3);
  assert.equal(await count('SELECT COUNT(*) AS n FROM group_members'), 3);
  assert.equal((await admin.query('SELECT title, description, location FROM tasks WHERE id = $1', [party.id])).rows[0].description, 'Wir planen die Party');
  assert.equal(await count(`SELECT COUNT(*) AS n FROM task_comments WHERE text = 'Ich bringe Musik mit'`), 1);
  assert.equal(await count(`SELECT COUNT(*) AS n FROM task_votes WHERE user_id IS NOT NULL`), 1, 'Lisas Stimme bleibt');
});
