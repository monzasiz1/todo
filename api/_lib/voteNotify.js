// Nach einer Stimme (Mitglied oder Gast): alle Stimmberechtigten eines Termins
// benachrichtigen, damit Dashboard/Kalender ueberall sofort die neuen
// Zusagen/Absagen/Offen-Zahlen zeigen – nicht nur beim Abstimmenden.
//   1) Server-Zwischenspeicher (bis 2 Min.) jedes Betroffenen leeren
//   2) Realtime-Ping auf dessen Kanal: der Client laedt die Liste frisch
// Best-effort: wirft nie, damit die Abstimmung selbst nie daran scheitert.
const { cacheManager } = require('./cache');
const { broadcast } = require('./realtimeBroadcast');

const VOTER_IDS_SQL = `
  SELECT gm.user_id
    FROM group_tasks gt
    JOIN group_members gm ON gm.group_id = gt.group_id
   WHERE gt.task_id = $1
  UNION
  SELECT t.user_id FROM tasks t WHERE t.id = $1
  UNION
  SELECT tp.user_id FROM task_permissions tp WHERE tp.task_id = $1 AND tp.can_view = true`;

async function notifyTaskVoters(pool, taskId) {
  try {
    const { rows } = await pool.query(VOTER_IDS_SQL, [taskId]);
    const ids = [...new Set(rows.map((r) => String(r.user_id)).filter(Boolean))];
    await Promise.all(ids.map(async (uid) => {
      await cacheManager.invalidateByEvent(uid, 'task_updated').catch(() => {});
      await broadcast(`rt-tasks-${uid}`, 'task_changed', { change: 'vote', task_id: String(taskId) })
        .catch(() => null);
    }));
  } catch (e) {
    console.warn('[votes] notifyTaskVoters failed:', e?.message);
  }
}

module.exports = { notifyTaskVoters };
