// Moderation für nutzergenerierte Inhalte (App Store Guideline 1.2):
// Inhalte/Nutzer melden und Nutzer blockieren. Tabellen werden lazy angelegt,
// weil die Schema-Initialisierung in Produktion nicht automatisch läuft.
const { sendPlainMail } = require('./mailer');

const REPORT_REASONS = ['spam', 'harassment', 'hate', 'sexual', 'violence', 'other'];
const REASON_LABELS = {
  spam: 'Spam',
  harassment: 'Belästigung / Mobbing',
  hate: 'Hassrede',
  sexual: 'Sexuelle Inhalte',
  violence: 'Gewalt / Bedrohung',
  other: 'Sonstiges',
};
const TARGET_TYPES = ['message', 'group', 'user'];

let schemaReady = false;
async function ensureModerationSchema(pool) {
  if (schemaReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS content_reports (
      id SERIAL PRIMARY KEY,
      reporter_id INTEGER NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      group_id TEXT,
      reported_user_id INTEGER,
      reason TEXT NOT NULL,
      details TEXT,
      content_snapshot TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_blocks (
      blocker_id INTEGER NOT NULL,
      blocked_id INTEGER NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (blocker_id, blocked_id)
    )
  `);
  schemaReady = true;
}

// Liefert die IDs (als String) der Nutzer, die `userId` blockiert hat.
async function getBlockedIds(pool, userId) {
  await ensureModerationSchema(pool);
  const r = await pool.query('SELECT blocked_id FROM user_blocks WHERE blocker_id = $1', [userId]);
  return r.rows.map((row) => String(row.blocked_id));
}

async function createReport(pool, reporter, body) {
  await ensureModerationSchema(pool);
  const targetType = String(body.target_type || '');
  const targetId = String(body.target_id || '').slice(0, 100);
  const reason = String(body.reason || '');
  const details = body.details ? String(body.details).slice(0, 2000) : null;
  if (!TARGET_TYPES.includes(targetType) || !targetId) {
    return { error: 'Ungültiges Meldeziel', status: 400 };
  }
  if (!REPORT_REASONS.includes(reason)) {
    return { error: 'Bitte einen Grund auswählen', status: 400 };
  }

  let groupId = body.group_id ? String(body.group_id).slice(0, 100) : null;
  let reportedUserId = null;
  let snapshot = null;

  if (targetType === 'message') {
    const m = await pool.query(
      'SELECT id, group_id, user_id, content FROM group_messages WHERE id::text = $1',
      [targetId]
    );
    if (!m.rows[0]) return { error: 'Nachricht nicht gefunden', status: 404 };
    groupId = String(m.rows[0].group_id);
    reportedUserId = m.rows[0].user_id;
    snapshot = String(m.rows[0].content || '').slice(0, 4000);
  } else if (targetType === 'group') {
    const g = await pool.query(
      'SELECT id, name, description, created_by FROM groups WHERE id::text = $1',
      [targetId]
    );
    if (!g.rows[0]) return { error: 'Gruppe nicht gefunden', status: 404 };
    groupId = String(g.rows[0].id);
    reportedUserId = g.rows[0].created_by;
    snapshot = `${g.rows[0].name || ''}\n${g.rows[0].description || ''}`.slice(0, 4000);
  } else {
    const u = await pool.query('SELECT id, name FROM users WHERE id::text = $1', [targetId]);
    if (!u.rows[0]) return { error: 'Nutzer nicht gefunden', status: 404 };
    reportedUserId = u.rows[0].id;
    snapshot = String(u.rows[0].name || '');
  }

  const ins = await pool.query(
    `INSERT INTO content_reports
       (reporter_id, target_type, target_id, group_id, reported_user_id, reason, details, content_snapshot)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, created_at`,
    [reporter.id, targetType, targetId, groupId, reportedUserId, reason, details, snapshot]
  );
  const report = ins.rows[0];

  // Benachrichtigung an das Moderationsteam – best effort, darf die Meldung
  // selbst nie scheitern lassen.
  try {
    const to = process.env.MODERATION_EMAIL || 'support@beequ.de';
    await sendPlainMail({
      to,
      subject: `[BeeQu Meldung #${report.id}] ${REASON_LABELS[reason]} – ${targetType}`,
      text: [
        `Neue Inhaltsmeldung #${report.id} (${new Date(report.created_at).toISOString()})`,
        '',
        `Gemeldet von Nutzer-ID: ${reporter.id}`,
        `Ziel: ${targetType} ${targetId}`,
        `Gruppe: ${groupId || '-'}`,
        `Betroffener Nutzer-ID: ${reportedUserId || '-'}`,
        `Grund: ${REASON_LABELS[reason]}`,
        `Details: ${details || '-'}`,
        '',
        'Inhalt zum Zeitpunkt der Meldung:',
        snapshot || '-',
        '',
        'Bitte innerhalb von 24 Stunden prüfen und ggf. Inhalt entfernen bzw. Nutzer sperren.',
      ].join('\n'),
    });
  } catch (e) {
    console.error('Moderations-Mail fehlgeschlagen:', e?.message || e);
  }

  return { report };
}

async function listBlocks(pool, userId) {
  await ensureModerationSchema(pool);
  const r = await pool.query(
    `SELECT b.blocked_id AS id, u.name, u.avatar_color, u.avatar_url, b.created_at
       FROM user_blocks b
       JOIN users u ON u.id = b.blocked_id
      WHERE b.blocker_id = $1
      ORDER BY b.created_at DESC`,
    [userId]
  );
  return r.rows;
}

async function blockUser(pool, userId, targetId) {
  await ensureModerationSchema(pool);
  if (!targetId || String(targetId) === String(userId)) {
    return { error: 'Du kannst dich nicht selbst blockieren', status: 400 };
  }
  const u = await pool.query('SELECT id FROM users WHERE id::text = $1', [String(targetId)]);
  if (!u.rows[0]) return { error: 'Nutzer nicht gefunden', status: 404 };
  await pool.query(
    'INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
    [userId, u.rows[0].id]
  );
  return { ok: true };
}

async function unblockUser(pool, userId, targetId) {
  await ensureModerationSchema(pool);
  await pool.query(
    'DELETE FROM user_blocks WHERE blocker_id = $1 AND blocked_id::text = $2',
    [userId, String(targetId)]
  );
  return { ok: true };
}

module.exports = {
  REPORT_REASONS,
  ensureModerationSchema,
  getBlockedIds,
  createReport,
  listBlocks,
  blockUser,
  unblockUser,
};
