// node --test tests/guest-access
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-guest-access-0123456789abcdef';
const ga = require('../../api/_lib/guestAccess');
const { _internal } = require('../../api/guest-access');

test('Token: 256 Bit, base64url, nicht erratbar, nur Hash gespeichert', () => {
  const a = ga.generateToken();
  const b = ga.generateToken();
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a, b);
  assert.equal(ga.hashToken(a), crypto.createHash('sha256').update(a).digest('hex'));
  assert.notEqual(ga.hashToken(a), a);
  assert.equal(ga.isWellFormedToken(a), true);
  assert.equal(ga.isWellFormedToken('123'), false);
  assert.equal(ga.isWellFormedToken(`${a}x`), false);
  assert.equal(ga.isWellFormedToken("abc' OR 1=1 --".padEnd(43, 'a')), false);
});

test('Gast-Token wird nur aus "Authorization: Guest" gelesen', () => {
  const t = ga.generateToken();
  assert.equal(ga.readGuestToken({ headers: { authorization: `Guest ${t}` } }), t);
  assert.equal(ga.readGuestToken({ headers: { authorization: `Bearer ${t}` } }), null);
  assert.equal(ga.readGuestToken({ headers: {} }), null);
});

test('Berechtigungen: Standard = Teilnehmen, unbekannte Schluessel fallen weg', () => {
  const p = ga.sanitizePermissions({ edit_event: true, hack: true, view_event: false });
  assert.equal(p.view_event, true, 'Ansehen ist immer an');
  assert.equal(p.edit_event, true);
  assert.equal(p.vote, true);
  assert.equal(p.invite_guests, false);
  assert.equal('hack' in p, false);
  const strict = ga.sanitizePermissions({ claim_items: true }, {});
  assert.equal(strict.view_items, true, 'Uebernehmen setzt Ansehen voraus');
  assert.equal(strict.comment, false);
  // nur echte Booleans zaehlen
  assert.equal(ga.sanitizePermissions({ comment: 'true' }, {}).comment, false);
});

test('Berechtigungen: je Bereich ansehen/mitmachen, mitmachen schliesst ansehen ein', () => {
  const p = ga.sanitizePermissions({ vote: true, vote_poll: true, comment: true }, {});
  assert.equal(p.view_rsvp, true);
  assert.equal(p.view_poll, true);
  assert.equal(p.view_comments, true);
  // nur ansehen: sichtbar, aber nicht bedienbar
  const viewOnly = ga.sanitizePermissions({ view_rsvp: true, view_poll: true, view_comments: true }, {});
  assert.equal(viewOnly.vote, false);
  assert.equal(viewOnly.vote_poll, false);
  assert.equal(viewOnly.comment, false);
});

test('Berechtigungen: bestehende Gast-Links behalten ihr Verhalten (alte Schluessel)', () => {
  // gespeichert vor Einfuehrung der Ansehen-Rechte
  const old = ga.sanitizePermissions({ view_event: true, view_participants: true, vote: true, comment: true }, {});
  assert.equal(old.view_rsvp, true);
  assert.equal(old.view_poll, true);
  assert.equal(old.vote_poll, true, 'wer zusagen durfte, darf auch in der Umfrage abstimmen');
  assert.equal(old.view_comments, true);
  const viewer = ga.sanitizePermissions({ view_event: true, view_participants: true, vote: false, comment: false }, {});
  assert.equal(viewer.view_rsvp, true, 'Nur-Ansehen sieht die Zu-/Absagen');
  assert.equal(viewer.vote_poll, false);
  assert.equal(viewer.view_comments, false);
  // Teilangaben fuer neue Links nutzen die Standardwerte
  const partial = ga.sanitizePermissions({ edit_event: true });
  assert.equal(partial.view_poll, true);
  assert.equal(partial.vote_poll, true);
});

test('Berechtigungen: eingeladene Gaeste erhalten nie mehr Rechte als der Einladende', () => {
  const cap = ga.sanitizePermissions({ invite_guests: true }, {});
  const wanted = ga.sanitizePermissions(Object.fromEntries(ga.PERMISSION_KEYS.map((k) => [k, true])), {});
  const capped = ga.capPermissions(wanted, cap);
  assert.equal(capped.edit_event, false);
  assert.equal(capped.view_files, false);
  assert.equal(capped.invite_guests, true);
  assert.equal(capped.view_event, true);
});

test('Gueltigkeit: feste Optionen und individuelles Datum', () => {
  const now = Date.UTC(2026, 0, 1);
  const day = 24 * 3600 * 1000;
  assert.equal(ga.resolveExpiry({ duration: '24h' }, now).expiresAt.getTime(), now + day);
  assert.equal(ga.resolveExpiry({ duration: '3d' }, now).expiresAt.getTime(), now + 3 * day);
  assert.equal(ga.resolveExpiry({ duration: '7d' }, now).expiresAt.getTime(), now + 7 * day);
  assert.equal(ga.resolveExpiry({ duration: '14d' }, now).expiresAt.getTime(), now + 14 * day);
  assert.equal(ga.resolveExpiry({ duration: '30d' }, now).expiresAt.getTime(), now + 30 * day);
  assert.ok(ga.resolveExpiry({ duration: '1y' }, now).error);
  const custom = new Date(now + 10 * day).toISOString();
  assert.equal(ga.resolveExpiry({ duration: 'custom', expires_at: custom }, now).expiresAt.toISOString(), custom);
  assert.ok(ga.resolveExpiry({ duration: 'custom', expires_at: new Date(now - 1000).toISOString() }, now).error, 'Vergangenheit');
  assert.ok(ga.resolveExpiry({ duration: 'custom', expires_at: new Date(now + 91 * day).toISOString() }, now).error, '> 90 Tage');
  assert.ok(ga.resolveExpiry({ duration: 'custom', expires_at: 'kaputt' }, now).error);
});

test('Gastname: getrimmt, Steuerzeichen entfernt, Laenge begrenzt', () => {
  assert.equal(ga.sanitizeGuestName('  Sarah  ').name, 'Sarah');
  assert.equal(ga.sanitizeGuestName('Sa​rah\u0007').name, 'Sarah');
  assert.equal(ga.sanitizeGuestName('Anna   Maria').name, 'Anna Maria');
  assert.ok(ga.sanitizeGuestName('A').error);
  assert.ok(ga.sanitizeGuestName('x'.repeat(41)).error);
  assert.ok(ga.sanitizeGuestName(null).error);
});

test('Organisator: nur Vorname wird an Gaeste gegeben', () => {
  assert.equal(ga.firstName('Max Mustermann'), 'Max');
  assert.equal(ga.firstName(''), 'Organisator');
});

test('Notizen: HTML wird fuer Gaeste in Text umgewandelt (kein Markup)', () => {
  const text = ga.stripHtml('<p>Hallo <b>Welt</b><script>alert(1)</script></p><ul><li>Kuchen</li></ul>');
  assert.equal(text.includes('<'), false);
  assert.match(text, /Hallo Welt/);
  assert.match(text, /• Kuchen/);
});

test('Termin bearbeiten: nur erlaubte Felder, validiert', () => {
  const ok = _internal.buildEventUpdate({ title: ' Party ', date: '2026-05-01', time: '18:30', location: 'Park' });
  assert.deepEqual(ok.values, ['Party', 'Park', '2026-05-01', '18:30']);
  assert.ok(ok.sets.every((s) => /^(title|description|location|date|date_end|time|time_end) = \$\d+$/.test(s)));
  assert.ok(_internal.buildEventUpdate({ user_id: 5 }).error, 'fremde Felder werden ignoriert');
  assert.ok(_internal.buildEventUpdate({ title: '' }).error);
  assert.ok(_internal.buildEventUpdate({ date: '01.05.2026' }).error);
  assert.ok(_internal.buildEventUpdate({ time: '25:00' }).error);
  assert.ok(_internal.buildEventUpdate({ date: null }).error);
});

test('Virtuelle Serien-IDs werden erkannt', () => {
  assert.deepEqual(ga.parseVirtualId('v_12_2026-03-01'), { parentId: '12', date: '2026-03-01' });
  assert.equal(ga.parseVirtualId('12'), null);
});
