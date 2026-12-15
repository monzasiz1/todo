// Benachrichtigt alle Beteiligten einer geteilten Aufgabe/eines Termins über
// einen neuen Kommentar (Glocke + Push). Respektiert die vorhandene
// Einstellung "Gruppen-Benachrichtigungen" (Pref-Key team_task) und
// Blockierungen.
//
// Empfänger (ohne den Kommentierenden selbst):
//  - Ersteller/Besitzer des Eintrags
//  - alle Mitglieder der Gruppe(n), in denen der Eintrag geteilt ist
//  - explizit freigegebene Nutzer (visibility = selected_users)
//  - alle, die den Eintrag bereits kommentiert haben
// Bei "mit allen Freunden geteilt" werden bewusst NICHT alle Freunde
// angeschrieben, sondern nur Besitzer + bisherige Kommentierende.

const { sendPushToUser } = require('./pushService');
const { ensureModerationSchema } = require('./moderation');

const PREF_KEY = 'team_task';

function parsePrefs(raw) {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try { return JSON.parse(raw) || {}; } catch { return {}; }
  }
  return raw;
}

function truncate(text, max) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

async function notifyTaskComment(pool, { task, commentTaskId, actorId, actorName, text }) {
  if (!task || !commentTaskId) return;

  const recipients = new Set();
  if (task.user_id != null) recipients.add(String(task.user_id));

  // Gruppenmitglieder (Eintrag kann in einer Gruppe geteilt sein).
  let groupId = null;
  const groupRows = await pool.query(
    `SELECT DISTINCT gm.user_id, gt.group_id
       FROM group_tasks gt
       JOIN group_members gm ON gm.group_id = gt.group_id
      WHERE gt.task_id = $1`,
    [commentTaskId]
  ).catch(() => ({ rows: [] }));
  for (const r of groupRows.rows) {
    recipients.add(String(r.user_id));
    if (groupId == null) groupId = r.group_id;
  }

  // Explizit freigegebene Nutzer.
  if (task.visibility === 'selected_users') {
    const permRows = await pool.query(
      'SELECT user_id FROM task_permissions WHERE task_id = $1 AND can_view = true',
      [commentTaskId]
    ).catch(() => ({ rows: [] }));
    for (const r of permRows.rows) recipients.add(String(r.user_id));
  }

  // Bisherige Kommentierende (z. B. Freunde bei "mit allen Freunden geteilt").
  const prevRows = await pool.query(
    'SELECT DISTINCT user_id FROM task_comments WHERE task_id = $1',
    [commentTaskId]
  ).catch(() => ({ rows: [] }));
  for (const r of prevRows.rows) recipients.add(String(r.user_id));

  recipients.delete(String(actorId));
  if (recipients.size === 0) return;

  const ids = [...recipients].map((id) => parseInt(id, 10)).filter(Number.isFinite);
  if (ids.length === 0) return;

  // Einstellungen + Blockierungen in einem Rutsch laden.
  await ensureModerationSchema(pool).catch(() => null);
  const { rows: users } = await pool.query(
    `SELECT u.id, u.notification_prefs
       FROM users u
      WHERE u.id = ANY($1::int[])
        AND NOT EXISTS (
          SELECT 1 FROM user_blocks b WHERE b.blocker_id = u.id AND b.blocked_id = $2
        )`,
    [ids, actorId]
  );

  const title = `💬 ${actorName || 'Jemand'} hat kommentiert`;
  const body = `${truncate(task.title || (task.type === 'event' ? 'Termin' : 'Aufgabe'), 60)}: ${truncate(text, 120)}`;
  const url = `/app/calendar?task=${commentTaskId}`;

  await Promise.all(users.map((u) => {
    const prefs = parsePrefs(u.notification_prefs);
    if (prefs[PREF_KEY] === false) return null;
    return sendPushToUser(
      u.id,
      { title, body, tag: `comment-${commentTaskId}`, url },
      'task_comment',
      commentTaskId,
      groupId
    ).catch(() => null);
  }));
}

module.exports = { notifyTaskComment };
