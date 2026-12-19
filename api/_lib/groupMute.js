// Gruppen einzeln stummschalten: group_members.notifications_muted.
// Ist eine Gruppe stumm, bekommt das Mitglied von ihr keine Push-Mitteilungen
// mehr (Chat, neue Termine/Aufgaben, Erledigt, Kommentare). Eigene
// Erinnerungen laufen ohne Gruppenbezug und kommen weiterhin an.
// Die Glocke in der App zeigt die Eintraege weiterhin an.
const { ensureSchemaOnce } = require('./schemaOnce');

const SCHEMA_KEY = 'group_members.notifications_muted.v1';

// Diese Mitteilungen betreffen die Mitgliedschaft selbst und kommen immer an.
const ALWAYS_DELIVER_TYPES = new Set([
  'group_removed',
  'group_invite',
  'group_join_request',
  'group_join_accepted',
  'group_join_rejected',
  'content_report',
]);

async function ensureGroupMuteSchema(pool) {
  await ensureSchemaOnce(pool, SCHEMA_KEY, () =>
    pool.query(
      'ALTER TABLE group_members ADD COLUMN IF NOT EXISTS notifications_muted BOOLEAN NOT NULL DEFAULT false'
    )
  );
}

async function isGroupMutedForUser(pool, groupId, userId, type) {
  if (groupId == null || userId == null) return false;
  if (ALWAYS_DELIVER_TYPES.has(type)) return false;
  try {
    await ensureGroupMuteSchema(pool);
    const { rows } = await pool.query(
      'SELECT notifications_muted FROM group_members WHERE group_id = $1 AND user_id = $2',
      [groupId, userId]
    );
    return rows[0]?.notifications_muted === true;
  } catch (err) {
    console.error('[groupMute] lookup failed:', err.message);
    return false;
  }
}

async function getGroupMuted(pool, groupId, userId) {
  await ensureGroupMuteSchema(pool);
  const { rows } = await pool.query(
    'SELECT notifications_muted FROM group_members WHERE group_id = $1 AND user_id = $2',
    [groupId, userId]
  );
  return rows[0]?.notifications_muted === true;
}

async function setGroupMuted(pool, groupId, userId, muted) {
  await ensureGroupMuteSchema(pool);
  const { rowCount } = await pool.query(
    'UPDATE group_members SET notifications_muted = $3 WHERE group_id = $1 AND user_id = $2',
    [groupId, userId, muted === true]
  );
  return rowCount > 0;
}

module.exports = { ensureGroupMuteSchema, isGroupMutedForUser, getGroupMuted, setGroupMuted };
