const { getPool } = require('./_lib/db');
const { verifyToken, cors } = require('./_lib/auth');
const storage = require('./_lib/storage');
const { sendPushToUser } = require('./_lib/pushService');
const { broadcast: rtBroadcast } = require('./_lib/realtimeBroadcast');
const { hasTable, hasColumn } = require('./_lib/schemaOnce');
const { getGroupMuted, setGroupMuted } = require('./_lib/groupMute');

// Leichter Trigger an alle, die den Chat dieser Gruppe gerade offen haben
// (Topic 'rt-group-<id>', siehe frontend/src/lib/groupRealtime.js).
// Broadcast umgeht RLS, daher nur die group_id - Inhalte laden die Clients
// ueber die normale REST-API.
function chatPing(groupId) {
  rtBroadcast(`rt-group-${groupId}`, 'new_message', { group_id: Number(groupId) || groupId })
    .catch((err) => console.error('chatPing failed:', err.message));
}
const { invalidateCacheOnEvent } = require('./_lib/cache-invalidation-handler');
const { ensureModerationSchema, createReport, listBlocks, blockUser, unblockUser, resolveReportsForMessage } = require('./_lib/moderation');

// Hilfsfunktion: Cache aller Mitglieder einer Gruppe invalidieren, wenn
// Berechtigungen oder Rollen geaendert wurden. Best-effort, nie throwen.
// Base64-Gruppenbild in den Storage legen und nur die URL speichern. Sonst
// wird das Bild bei jeder Aufgaben-Abfrage pro Gruppen-Aufgabe aus der DB
// uebertragen (Supabase-Egress). Klappt der Upload nicht, bleibt der
// Data-URI wie bisher erhalten, damit das Bild nicht verloren geht.
async function storeGroupImage(groupId, imageUrl) {
  if (typeof imageUrl !== 'string' || !imageUrl.startsWith('data:image/')) return imageUrl;
  if (!storage.isConfigured()) return imageUrl;
  try {
    return await storage.uploadGroupImageFromDataUri(groupId, imageUrl);
  } catch (e) {
    console.error(`[groups] Gruppenbild ${groupId} konnte nicht in den Storage:`, e?.message || e);
    return imageUrl;
  }
}

async function invalidateGroupMembersCache(pool, groupId) {
  try {
    const r = await pool.query(
      'SELECT user_id FROM group_members WHERE group_id = $1',
      [groupId]
    );
    for (const row of r.rows) {
      try {
        await invalidateCacheOnEvent(String(row.user_id), 'group_change', { groupId: String(groupId) });
      } catch { /* ignore single user failures */ }
    }
  } catch (e) {
    if (process.env.DEBUG_CACHE) console.warn('[groups] invalidateGroupMembersCache failed:', e?.message);
  }
}

// Nach einem Beitritt (Code, Einladung, angenommene Anfrage): Dashboard-Cache
// des neuen Mitglieds leeren (sonst bis zu 120 s alte Liste ohne die
// Gruppeneintraege) und sein Geraet per Realtime anstossen, damit Home und
// Kalender sofort neu laden - auch wenn ein Admin auf einem anderen Geraet
// die Anfrage annimmt. Best-effort, nie throwen.
async function onUserJoinedGroup(userId, groupId) {
  try {
    await invalidateCacheOnEvent(String(userId), 'group_change', { groupId: String(groupId) });
  } catch { /* ignore */ }
  // awaiten: auf Vercel kann die Funktion nach res.json eingefroren werden.
  await rtBroadcast(`rt-tasks-${userId}`, 'task_changed', { change: 'group_joined', group_id: String(groupId) })
    .catch((e) => console.error('[groups] group_joined broadcast failed:', e?.message));
}

// Gegenstueck nach Entfernen/Verlassen/Aufloesen: Server-Cache des Nutzers
// leeren und sein Geraet sofort anstossen. Der Client wirft dann alle
// Eintraege dieser Gruppe aus Liste + Kalender-Cache, bevor er neu laedt –
// so sind Termine der Gruppe sofort weg und nicht erst nach dem Nachladen.
async function onUserLeftGroup(userId, groupId) {
  try {
    await invalidateCacheOnEvent(String(userId), 'group_change', { groupId: String(groupId) });
  } catch { /* ignore */ }
  const payload = { change: 'group_left', group_id: String(groupId) };
  await Promise.all([
    rtBroadcast(`rt-tasks-${userId}`, 'task_changed', payload),
    rtBroadcast(`rt-groups-${userId}`, 'groups_changed', { ...payload, membership: true }),
  ]).catch((e) => console.error('[groups] group_left broadcast failed:', e?.message));
}

// Verbleibende Mitglieder anstossen (Abstimmungszahlen, Teilnehmer aendern sich).
async function pingGroupMembers(pool, groupId) {
  try {
    const r = await pool.query('SELECT user_id FROM group_members WHERE group_id = $1', [groupId]);
    await Promise.all(r.rows.map(async (row) => {
      try { await invalidateCacheOnEvent(String(row.user_id), 'group_change', { groupId: String(groupId) }); } catch { /* ignore */ }
      await rtBroadcast(`rt-tasks-${row.user_id}`, 'task_changed', { change: 'group_members', group_id: String(groupId) })
        .catch(() => null);
    }));
  } catch (e) {
    console.warn('[groups] pingGroupMembers failed:', e?.message);
  }
}

// Server-side spiegel der Plan-Limits (muss mit frontend/src/lib/plans.js sync sein)
const PLAN_LIMITS = {
  free: { groups: 1, groupMembers: 3 },
  pro:  { groups: 2, groupMembers: 5 },
  team: { groups: Infinity, groupMembers: Infinity },
};

function sanitizePersonalCategoryForViewer(tasks, userId) {
  return (Array.isArray(tasks) ? tasks : []).map((row) => {
    const isOwner = Number(row.user_id) === Number(userId);
    if (isOwner) return { ...row, is_owner: true };
    return {
      ...row,
      is_owner: false,
      category_id: null,
      category_name: null,
      category_color: null,
      category_icon: null,
    };
  });
}

async function getUserPlan(pool, userId) {
  try {
    const r = await pool.query('SELECT plan FROM users WHERE id = $1', [userId]);
    const raw = r.rows[0]?.plan;
    const plan = typeof raw === 'string' ? raw.trim().toLowerCase() : raw;
    return PLAN_LIMITS[plan] ? plan : 'free';
  } catch {
    return 'free';
  }
}

// Team-Chat ist exklusiv fuer Gruppen, deren Owner einen Team-Plan hat.
// Liefert { ok, ownerPlan } oder antwortet selbst mit 403 wenn nicht erlaubt.
async function assertChatAvailable(pool, res, groupId) {
  try {
    const r = await pool.query('SELECT created_by FROM groups WHERE id = $1', [groupId]);
    const ownerId = r.rows[0]?.created_by;
    if (!ownerId) {
      res.status(404).json({ error: 'Gruppe nicht gefunden' });
      return false;
    }
    const ownerPlan = await getUserPlan(pool, ownerId);
    if (ownerPlan !== 'team') {
      res.status(403).json({
        error: 'plan_limit_team_chat',
        message: 'Team-Chat ist exklusiv für Team-Gruppen. Der Gruppen-Owner braucht ein Team-Abo, damit der Chat für alle Mitglieder freigeschaltet ist.',
        plan: ownerPlan,
      });
      return false;
    }
    return true;
  } catch (err) {
    console.error('assertChatAvailable error:', err);
    res.status(500).json({ error: 'Chat-Prüfung fehlgeschlagen' });
    return false;
  }
}

function parseVirtualId(id) {
  if (typeof id !== 'string' || !id.startsWith('v_')) return null;
  const parts = id.split('_');
  if (parts.length < 3) return null;
  const date = parts[parts.length - 1];
  const parentId = parts.slice(1, -1).join('_');
  if (!parentId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return { parentId, date };
}

function toIsoDateStr(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().substring(0, 10);
  return String(value).substring(0, 10);
}

function toDateOnly(value) {
  if (!value) return null;
  if (value instanceof Date) {
    const iso = value.toISOString().split('T')[0];
    return new Date(`${iso}T00:00:00`);
  }
  const str = String(value).substring(0, 10);
  const d = new Date(`${str}T00:00:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function shiftDate(dateValue, days) {
  const d = toDateOnly(dateValue);
  if (!d) return null;
  d.setDate(d.getDate() + days);
  return d.toISOString().split('T')[0];
}
const crypto = require('crypto');

// ============================================================
// Member-Permissions: pro Gruppe definiert der Owner/Admin, was
// normale Mitglieder duerfen. Owner/Admin haben immer alle Rechte.
// Persistiert als JSONB-Spalte `groups.member_permissions`.
// ============================================================
const DEFAULT_MEMBER_PERMS = {
  create_tasks: true,         // Tasks/Events in Gruppe erstellen
  edit_own_tasks: true,       // Eigene Gruppen-Tasks bearbeiten/loeschen
  edit_others_tasks: false,   // Fremde Gruppen-Tasks bearbeiten / erledigen
  attach_files: true,         // Dateien an Gruppen-Eintraege anhaengen
  manage_notes: true,         // Notizen erstellen/bearbeiten (Gruppen-Kontext)
  chat: true,                 // Gruppen-Chat Nachrichten senden
  invite: false,              // Neue Mitglieder einladen
  create_categories: false,   // Gruppen-Kategorien anlegen
  create_subgroups: false,    // Untergruppen anlegen
};

// Schema-Hinweis: Die Spalte `groups.member_permissions` (JSONB) wird per
// Migration angelegt: backend/models/add_group_member_permissions.sql
// In Supabase einmal im SQL-Editor ausfuehren.
async function getGroupMemberPerms(pool, groupId) {
  try {
    const r = await pool.query('SELECT member_permissions FROM groups WHERE id = $1', [groupId]);
    let raw = r.rows[0]?.member_permissions;
    if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { raw = {}; } }
    return { ...DEFAULT_MEMBER_PERMS, ...(raw || {}) };
  } catch (err) {
    // Fallback wenn Spalte (noch) nicht existiert: Defaults zurueckgeben,
    // damit die App nicht crasht. Migration sollte gelaufen sein.
    if (err && err.code === '42703') {
      console.warn('[groups] member_permissions column missing - run backend/models/add_group_member_permissions.sql');
    }
    return { ...DEFAULT_MEMBER_PERMS };
  }
}

// Custom-Rollen pro Gruppe (siehe backend/models/add_group_custom_roles.sql)
function sanitizeRolePerms(input) {
  const out = {};
  for (const key of Object.keys(DEFAULT_MEMBER_PERMS)) {
    if (typeof input?.[key] === 'boolean') out[key] = input[key];
    else out[key] = DEFAULT_MEMBER_PERMS[key];
  }
  return out;
}
function sanitizeRole(input) {
  const name = String(input?.name || '').trim().slice(0, 40);
  if (!name) return null;
  const color = /^#[0-9a-f]{6}$/i.test(input?.color || '') ? input.color : '#8E8E93';
  return {
    id: input?.id && typeof input.id === 'string' ? input.id : null,
    name,
    color,
    permissions: sanitizeRolePerms(input?.permissions || {}),
  };
}
async function getGroupCustomRoles(pool, groupId) {
  try {
    const r = await pool.query('SELECT custom_roles FROM groups WHERE id = $1', [groupId]);
    let raw = r.rows[0]?.custom_roles;
    if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { raw = []; } }
    if (!Array.isArray(raw)) return [];
    return raw.map((r2) => sanitizeRole(r2)).filter(Boolean);
  } catch (err) {
    if (err && err.code === '42703') {
      console.warn('[groups] custom_roles column missing - run backend/models/add_group_custom_roles.sql');
    }
    return [];
  }
}
// Liefert effektive Permissions fuer einen User in einer Gruppe.
// Owner/Admin = alle true. Member mit custom_role_id = deren Perms.
// Sonst groups.member_permissions.
async function getEffectivePerms(pool, groupId, userId) {
  try {
    const r = await pool.query(
      `SELECT gm.role, gm.custom_role_id
       FROM group_members gm
       WHERE gm.group_id = $1 AND gm.user_id = $2`,
      [groupId, userId]
    );
    const row = r.rows[0];
    if (!row) return null;
    if (row.role === 'owner' || row.role === 'admin') {
      const all = {};
      for (const k of Object.keys(DEFAULT_MEMBER_PERMS)) all[k] = true;
      return { role: row.role, perms: all, source: 'admin' };
    }
    if (row.custom_role_id) {
      const roles = await getGroupCustomRoles(pool, groupId);
      const found = roles.find((rr) => rr.id === row.custom_role_id);
      if (found) {
        return { role: row.role, perms: { ...DEFAULT_MEMBER_PERMS, ...found.permissions }, source: 'custom_role', roleId: found.id, roleName: found.name };
      }
    }
    const perms = await getGroupMemberPerms(pool, groupId);
    return { role: row.role, perms, source: 'default' };
  } catch (err) {
    console.error('getEffectivePerms error:', err.message);
    return null;
  }
}
// Einladungscode sehen: Owner/Admin oder Rolle mit "Mitglieder einladen".
function canSeeInviteCode(eff) {
  if (!eff) return false;
  if (eff.role === 'owner' || eff.role === 'admin') return true;
  return eff.perms?.invite === true;
}

// Exportiert fuer andere API-Module (tasks.js, notes.js etc.) - werden NACH
// der module.exports = handler Zeile am Datei-Ende erneut attached (siehe
// unten), damit sie nicht durch die Handler-Zuweisung ueberschrieben werden.

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();

  const user = verifyToken(req);
  if (!user) return res.status(401).json({ error: 'Nicht autorisiert' });

  const subPath = req.query.__path || '';
  const segments = subPath.split('/').filter(Boolean);
  const pool = getPool();

  // Helper: check if user is member of a group
  async function getMembership(groupId) {
    const r = await pool.query(
      'SELECT role FROM group_members WHERE group_id = $1 AND user_id = $2',
      [groupId, user.id]
    );
    return r.rows[0] || null;
  }

  // Helper: prueft Member-Berechtigung. Owner/Admin haben immer alle Rechte.
  // Bei "member" wird die effektive Permission (Custom-Rolle oder Default)
  // geprueft. Sendet 403 und returnt null bei Verweigerung; sonst membership.
  async function assertMemberCan(groupId, permKey, errorMsg) {
    const eff = await getEffectivePerms(pool, groupId, user.id);
    if (!eff) {
      res.status(403).json({ error: 'Kein Zugriff' });
      return null;
    }
    if (eff.role === 'owner' || eff.role === 'admin') return { role: eff.role };
    if (!eff.perms[permKey]) {
      res.status(403).json({ error: errorMsg || 'Diese Aktion ist für Mitglieder in dieser Gruppe gesperrt' });
      return null;
    }
    return { role: eff.role };
  }

  async function isGroupNotificationEnabled(userId, type) {
    try {
      const { rows } = await pool.query('SELECT notification_prefs FROM users WHERE id = $1', [userId]);
      let prefs = rows[0]?.notification_prefs || {};
      if (typeof prefs === 'string') {
        try {
          prefs = JSON.parse(prefs);
        } catch {
          prefs = {};
        }
      }
      return prefs[type] !== false;
    } catch {
      return true;
    }
  }

  async function notifyGroupMembers(groupId, actorUserId, payloadBuilder) {
    // Mitglieder, die den Auslöser blockiert haben, bekommen keine Pushes von ihm.
    await ensureModerationSchema(pool);
    const membersResult = await pool.query(
      `SELECT gm.user_id
       FROM group_members gm
       WHERE gm.group_id = $1 AND gm.user_id != $2
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b WHERE b.blocker_id = gm.user_id AND b.blocked_id = $2
         )`,
      [groupId, actorUserId]
    );

    for (const member of membersResult.rows) {
      const payload = payloadBuilder(member.user_id);
      if (!payload) continue;
      const enabled = await isGroupNotificationEnabled(member.user_id, payload.prefKey || payload.type);
      if (!enabled) continue;

      await sendPushToUser(
        member.user_id,
        {
          title: payload.title,
          body: payload.body,
          tag: payload.tag,
          url: payload.url || '/groups',
        },
        payload.type,
        payload.taskId || null,
        groupId
      ).catch(() => null);
    }
  }

  // Helper: generate unique invite code
  function generateInviteCode() {
    return crypto.randomBytes(4).toString('hex').toUpperCase();
  }

  async function loadMessageWithMeta(groupId, messageId) {
    const result = await pool.query(
      `SELECT m.id, m.group_id, m.user_id, m.content, m.is_pinned, m.pinned_at, m.created_at,
              m.edited_at, m.is_poll, m.poll_options, m.message_type, m.linked_task_id,
              m.responsible_user_id, m.responsible_role,
              u.name as sender_name, u.avatar_color as sender_color, u.avatar_url as sender_avatar,
              ru.name as responsible_name,
              t.title as linked_task_title, t.date as linked_task_date, t.time as linked_task_time,
              t.time_end as linked_task_time_end, t.description as linked_task_description, t.type as linked_task_type,
              (t.date + COALESCE(t.time_end, t.time, TIME '23:59')) as linked_task_ends_at,
              (COALESCE(t.date + COALESCE(t.time_end, t.time, TIME '23:59'), NOW() + INTERVAL '100 years') < NOW()) as linked_task_ended,
              (SELECT COUNT(*)::int FROM group_event_rsvps r WHERE r.message_id = m.id AND r.status = 'yes') as rsvp_yes_count,
              (SELECT COUNT(*)::int FROM group_event_rsvps r WHERE r.message_id = m.id AND r.status = 'maybe') as rsvp_maybe_count,
              (SELECT COUNT(*)::int FROM group_event_rsvps r WHERE r.message_id = m.id AND r.status = 'no') as rsvp_no_count,
              (SELECT status FROM group_event_rsvps r WHERE r.message_id = m.id AND r.user_id = $3 LIMIT 1) as my_rsvp,
              (SELECT COALESCE(json_agg(json_build_object('name', u2.name, 'avatar_color', u2.avatar_color, 'avatar_url', u2.avatar_url) ORDER BY r2.updated_at ASC), '[]'::json)
               FROM group_event_rsvps r2 JOIN users u2 ON u2.id = r2.user_id
               WHERE r2.message_id = m.id AND r2.status = 'yes') as rsvp_yes_users,
              (SELECT COALESCE(json_agg(json_build_object('name', u2.name, 'avatar_color', u2.avatar_color, 'avatar_url', u2.avatar_url) ORDER BY r2.updated_at ASC), '[]'::json)
               FROM group_event_rsvps r2 JOIN users u2 ON u2.id = r2.user_id
               WHERE r2.message_id = m.id AND r2.status = 'no') as rsvp_no_users
       FROM group_messages m
       JOIN users u ON u.id = m.user_id
       LEFT JOIN users ru ON ru.id = m.responsible_user_id
       LEFT JOIN tasks t ON t.id = m.linked_task_id
       WHERE m.group_id = $1 AND m.id = $2
       LIMIT 1`,
      [groupId, messageId, user.id]
    );
    return result.rows[0] || null;
  }

  async function inheritTaskRelations(parentId, concreteTaskId) {
    await pool.query(
      `INSERT INTO task_permissions (task_id, user_id, can_view, can_edit)
       SELECT $2, tp.user_id, tp.can_view, tp.can_edit
       FROM task_permissions tp
       WHERE tp.task_id = $1
       ON CONFLICT (task_id, user_id)
       DO UPDATE SET can_view = EXCLUDED.can_view, can_edit = EXCLUDED.can_edit`,
      [parentId, concreteTaskId]
    );

    await pool.query(
      `INSERT INTO group_tasks (group_id, task_id, created_by)
       SELECT gt.group_id, $2, gt.created_by
       FROM group_tasks gt
       WHERE gt.task_id = $1
       ON CONFLICT DO NOTHING`,
      [parentId, concreteTaskId]
    );
  }

  async function materializeOccurrence(parentId, date) {
    const existing = await pool.query(
      `SELECT * FROM tasks WHERE recurrence_parent_id = $1 AND date::text LIKE $2 AND user_id = $3 LIMIT 1`,
      [parentId, `${date}%`, user.id]
    );
    if (existing.rows.length > 0) {
      await inheritTaskRelations(parentId, existing.rows[0].id);
      return existing.rows[0];
    }

    const parent = await pool.query(
      `SELECT * FROM tasks WHERE id = $1 AND user_id = $2 LIMIT 1`,
      [parentId, user.id]
    );
    if (parent.rows.length === 0) return null;

    const template = parent.rows[0];
    const templateDate = template.date instanceof Date
      ? template.date.toISOString().split('T')[0]
      : String(template.date).substring(0, 10);

    const spanDays = template.date_end
      ? Math.max(0, Math.round(
          (new Date(toIsoDateStr(template.date_end) + 'T00:00:00') -
           new Date(templateDate + 'T00:00:00')) / 86400000
        ))
      : 0;
    const dateEnd = spanDays > 0 ? shiftDate(date, spanDays) : null;

    const maxOrder = await pool.query(
      'SELECT COALESCE(MAX(sort_order), 0) + 1 as next_order FROM tasks WHERE user_id = $1',
      [user.id]
    );

    const inserted = await pool.query(
      `INSERT INTO tasks
         (user_id, title, description, date, date_end, time, time_end, priority,
          category_id, reminder_at, sort_order, visibility, type,
          recurrence_rule, recurrence_interval, recurrence_end, recurrence_parent_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
       RETURNING *`,
      [template.user_id, template.title, template.description, date, dateEnd, template.time, template.time_end,
       template.priority, template.category_id, null, maxOrder.rows[0].next_order,
       template.visibility || 'private', template.type || 'task', template.recurrence_rule,
       template.recurrence_interval || 1, template.recurrence_end, parentId]
    );

    if (inserted.rows[0]?.id) {
      await inheritTaskRelations(parentId, inserted.rows[0].id);
    }
    return inserted.rows[0] || null;
  }

  // ============================================
  // POST /api/groups — Create group
  // ============================================
  if (segments.length === 0 && req.method === 'POST') {
    try {
      const { name, description, color, icon, image_url } = req.body;
      if (!name || !name.trim()) return res.status(400).json({ error: 'Gruppenname erforderlich' });

      // Plan-Limit: maximale Anzahl selbst erstellter Gruppen
      const planId = await getUserPlan(pool, user.id);
      const maxGroups = PLAN_LIMITS[planId].groups;
      if (Number.isFinite(maxGroups)) {
        const cnt = await pool.query(
          'SELECT COUNT(*)::int AS n FROM groups WHERE created_by = $1',
          [user.id]
        );
        const owned = cnt.rows[0]?.n ?? 0;
        if (owned >= maxGroups) {
          return res.status(403).json({
            error: 'plan_limit_groups',
            message: `Dein ${planId === 'free' ? 'Free' : 'Pro'}-Plan erlaubt maximal ${maxGroups} ${maxGroups === 1 ? 'Gruppe' : 'Gruppen'}. Upgrade auf ${planId === 'free' ? 'Pro oder Team' : 'Team'} für mehr.`,
            limit: maxGroups,
            current: owned,
            plan: planId,
          });
        }
      }

      const inviteCode = generateInviteCode();
      const { is_public } = req.body;
      const result = await pool.query(
        `INSERT INTO groups (name, description, color, icon, image_url, invite_code, created_by, is_public)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [name.trim(), description || '', color || '#007AFF', icon || 'users', image_url || null, inviteCode, user.id, is_public === true]
      );
      const group = result.rows[0];
      // Die Gruppen-ID gibt es erst nach dem INSERT, daher Bild danach verlagern.
      const storedImageUrl = await storeGroupImage(group.id, group.image_url);
      if (storedImageUrl !== group.image_url) {
        await pool.query('UPDATE groups SET image_url = $2 WHERE id = $1', [group.id, storedImageUrl]);
        group.image_url = storedImageUrl;
      }

      // Add creator as owner
      await pool.query(
        'INSERT INTO group_members (group_id, user_id, role) VALUES ($1, $2, $3)',
        [group.id, user.id, 'owner']
      );

      return res.status(201).json({ group: { ...group, role: 'owner', member_count: 1 } });
    } catch (err) {
      console.error('Create group error:', err);
      return res.status(500).json({ error: 'Fehler beim Erstellen der Gruppe' });
    }
  }

  // ============================================
  // GET /api/groups — List my groups
  // ============================================
  if (segments.length === 0 && req.method === 'GET') {
    try {
      const [hasGroupTasks, hasUpdatedAt] = await Promise.all([
        hasTable(pool, 'group_tasks'),
        hasColumn(pool, 'groups', 'updated_at'),
      ]);

      const taskCountExpr = hasGroupTasks
        ? `(SELECT COUNT(*) FROM group_tasks WHERE group_id = g.id) as task_count`
        : `0::bigint as task_count`;
      const orderExpr = hasUpdatedAt ? 'g.updated_at DESC' : 'g.id DESC';

      const result = await pool.query(
        `SELECT g.*, gm.role,
          (SELECT COUNT(*) FROM group_members WHERE group_id = g.id) as member_count,
          (SELECT plan FROM users WHERE id = g.created_by) as owner_plan,
          ${taskCountExpr}
         FROM groups g
         JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = $1
         ORDER BY ${orderExpr}`,
        [user.id]
      );
      const enriched = await Promise.all(result.rows.map(async (row) => {
        // Effektive Chat-Schreibberechtigung des aktuellen Users (Owner/Admin
        // immer true; Member je nach Custom-Rolle/Default-Perms). Damit kann das
        // Frontend den Composer proaktiv sperren statt erst beim 403 zu reagieren.
        const eff = await getEffectivePerms(pool, row.id, user.id);
        return {
          ...row,
          // Einladungscode nur fuer Mitglieder mit Recht "Mitglieder einladen".
          invite_code: canSeeInviteCode(eff) ? row.invite_code : null,
          chat_available: String(row.owner_plan || '').trim().toLowerCase() === 'team',
          can_write: eff ? eff.perms.chat !== false : true,
          // Eigene effektive Rechte: die App blendet aus, was die Rolle nicht darf.
          my_perms: eff ? eff.perms : null,
        };
      }));
      return res.json({ groups: enriched });
    } catch (err) {
      console.error('List groups error:', err);
      // Fail-open for partial/missing schema in production:
      // if essential relation is missing, return empty list instead of 500.
      if (err?.code === '42P01' || err?.code === '42703') {
        return res.status(200).json({
          groups: [],
          warning: 'Gruppen-Schema unvollständig in DB. Bitte Migration ausführen.',
          db_code: err.code,
        });
      }
      return res.status(500).json({ error: 'Fehler beim Laden der Gruppen' });
    }
  }

  // ============================================
  // Moderation (App Store Guideline 1.2): melden & blockieren
  // POST   /api/groups/report          — Nachricht/Gruppe/Nutzer melden
  // GET    /api/groups/blocks          — eigene Blockliste
  // POST   /api/groups/blocks          — Nutzer blockieren { user_id }
  // DELETE /api/groups/blocks/:userId  — Blockierung aufheben
  // ============================================
  if (segments[0] === 'report' && segments.length === 1 && req.method === 'POST') {
    try {
      const result = await createReport(pool, user, req.body || {});
      if (result.error) return res.status(result.status || 400).json({ error: result.error });
      return res.status(201).json({ ok: true, id: result.report.id });
    } catch (err) {
      console.error('Report error:', err);
      return res.status(500).json({ error: 'Meldung konnte nicht gesendet werden' });
    }
  }

  if (segments[0] === 'blocks') {
    try {
      if (segments.length === 1 && req.method === 'GET') {
        return res.json({ blocks: await listBlocks(pool, user.id) });
      }
      if (segments.length === 1 && req.method === 'POST') {
        const result = await blockUser(pool, user.id, (req.body || {}).user_id);
        if (result.error) return res.status(result.status || 400).json({ error: result.error });
        return res.json({ ok: true });
      }
      if (segments.length === 2 && req.method === 'DELETE') {
        await unblockUser(pool, user.id, segments[1]);
        return res.json({ ok: true });
      }
      return res.status(405).json({ error: 'Methode nicht erlaubt' });
    } catch (err) {
      console.error('Blocks error:', err);
      return res.status(500).json({ error: 'Aktion fehlgeschlagen' });
    }
  }

  // ============================================
  // POST /api/groups/join — Join via invite code
  // ============================================
  if (segments[0] === 'join' && req.method === 'POST') {
    try {
      const { code } = req.body;
      if (!code) return res.status(400).json({ error: 'Einladungscode erforderlich' });

      const groupResult = await pool.query(
        'SELECT * FROM groups WHERE invite_code = $1',
        [code.trim().toUpperCase()]
      );
      if (groupResult.rows.length === 0) {
        return res.status(404).json({ error: 'Ungültiger Einladungscode' });
      }
      const group = groupResult.rows[0];

      // Check if already member
      const existing = await pool.query(
        'SELECT id FROM group_members WHERE group_id = $1 AND user_id = $2',
        [group.id, user.id]
      );
      if (existing.rows.length > 0) {
        return res.status(400).json({ error: 'Du bist bereits Mitglied dieser Gruppe' });
      }

      // Plan-Limit: Mitgliederzahl ist durch den Plan des Gruppen-Owners begrenzt
      const ownerPlan = await getUserPlan(pool, group.created_by);
      const maxMembers = PLAN_LIMITS[ownerPlan].groupMembers;
      if (Number.isFinite(maxMembers)) {
        const cnt = await pool.query(
          'SELECT COUNT(*)::int AS n FROM group_members WHERE group_id = $1',
          [group.id]
        );
        const current = cnt.rows[0]?.n ?? 0;
        if (current >= maxMembers) {
          return res.status(403).json({
            error: 'plan_limit_members',
            message: `Diese Gruppe hat das Mitglieder-Limit erreicht (${maxMembers}). Der Gruppen-Owner braucht ein Upgrade.`,
            limit: maxMembers,
            current,
            plan: ownerPlan,
          });
        }
      }

      await pool.query(
        'INSERT INTO group_members (group_id, user_id, role) VALUES ($1, $2, $3)',
        [group.id, user.id, 'member']
      );

      await pool.query('UPDATE groups SET updated_at = NOW() WHERE id = $1', [group.id]);
      await onUserJoinedGroup(user.id, group.id);

      const joinEff = await getEffectivePerms(pool, group.id, user.id);
      return res.json({
        group: { ...group, role: 'member', invite_code: canSeeInviteCode(joinEff) ? group.invite_code : null },
        message: `Du bist "${group.name}" beigetreten!`,
      });
    } catch (err) {
      console.error('Join group error:', err);
      return res.status(500).json({ error: 'Fehler beim Beitreten' });
    }
  }

  // ============================================
  // GET /api/groups/search?q=... — Search public groups
  // ============================================
  if (segments[0] === 'search' && segments.length === 1 && req.method === 'GET') {
    try {
      const q = String(req.query?.q || '').trim();
      if (!q) return res.json({ groups: [] });
      const normalizedQ = q
        .toLowerCase()
        .replace(/ä/g, 'ae')
        .replace(/ö/g, 'oe')
        .replace(/ü/g, 'ue')
        .replace(/ß/g, 'ss');

      const result = await pool.query(
        `SELECT g.id, g.name, g.description, g.color, g.image_url,
                (SELECT COUNT(*) FROM group_members WHERE group_id = g.id) as member_count,
                (SELECT status FROM group_join_requests WHERE group_id = g.id AND user_id = $2 LIMIT 1) as my_request_status,
                EXISTS(SELECT 1 FROM group_members WHERE group_id = g.id AND user_id = $2) as already_member
         FROM groups g
         WHERE g.is_public = true
           AND (
             g.name ILIKE $1
             OR COALESCE(g.description, '') ILIKE $1
             OR replace(replace(replace(replace(lower(g.name), 'ä', 'ae'), 'ö', 'oe'), 'ü', 'ue'), 'ß', 'ss') LIKE $3
             OR replace(replace(replace(replace(lower(COALESCE(g.description, '')), 'ä', 'ae'), 'ö', 'oe'), 'ü', 'ue'), 'ß', 'ss') LIKE $3
           )
         ORDER BY g.name
         LIMIT 20`,
        [`%${q}%`, user.id, `%${normalizedQ}%`]
      );
      return res.json({ groups: result.rows });
    } catch (err) {
      console.error('Search groups error:', err);
      return res.status(500).json({ error: 'Fehler bei der Gruppensuche' });
    }
  }

  // ============================================
  // GET /api/groups/my-requests — User's own join requests
  // ============================================
  if (segments[0] === 'my-requests' && segments.length === 1 && req.method === 'GET') {
    try {
      const result = await pool.query(
        `SELECT gjr.id, gjr.group_id, gjr.status, gjr.created_at, gjr.invited_by,
                g.name as group_name, g.color as group_color, g.image_url as group_image_url,
                iu.name as invited_by_name
         FROM group_join_requests gjr
         JOIN groups g ON g.id = gjr.group_id
         LEFT JOIN users iu ON iu.id = gjr.invited_by
         WHERE gjr.user_id = $1
         ORDER BY gjr.created_at DESC`,
        [user.id]
      );
      return res.json({ requests: result.rows });
    } catch (err) {
      console.error('My requests error:', err);
      return res.status(500).json({ error: 'Fehler beim Laden der Anfragen' });
    }
  }

  // ============================================
  // GET /api/groups/:id — Group detail
  // ============================================
  if (segments.length === 1 && req.method === 'GET') {
    try {
      const groupId = segments[0];
      const membership = await getMembership(groupId);
      if (!membership) return res.status(403).json({ error: 'Kein Zugriff auf diese Gruppe' });

      const groupResult = await pool.query('SELECT * FROM groups WHERE id = $1', [groupId]);
      if (groupResult.rows.length === 0) return res.status(404).json({ error: 'Gruppe nicht gefunden' });

      const membersResult = await pool.query(
        `SELECT gm.role, gm.joined_at, gm.custom_role_id, u.id as user_id, u.name, u.email, u.avatar_color, u.avatar_url
         FROM group_members gm JOIN users u ON u.id = gm.user_id
         WHERE gm.group_id = $1
         ORDER BY CASE gm.role WHEN 'owner' THEN 1 WHEN 'admin' THEN 2 ELSE 3 END, gm.joined_at`,
        [groupId]
      ).catch(async (err) => {
        // Fallback wenn custom_role_id Spalte fehlt
        if (err && err.code === '42703') {
          console.warn('[groups] custom_role_id missing - run backend/models/add_group_custom_roles.sql');
          return pool.query(
            `SELECT gm.role, gm.joined_at, NULL::text as custom_role_id, u.id as user_id, u.name, u.email, u.avatar_color, u.avatar_url
             FROM group_members gm JOIN users u ON u.id = gm.user_id
             WHERE gm.group_id = $1
             ORDER BY CASE gm.role WHEN 'owner' THEN 1 WHEN 'admin' THEN 2 ELSE 3 END, gm.joined_at`,
            [groupId]
          );
        }
        throw err;
      });

      const tasksResult = await pool.query(
        `SELECT t.*, c.name as category_name, c.color as category_color,
           gt.group_category_id, gc.name as group_category_name, gc.color as group_category_color,
           u.name as creator_name, u.avatar_color as creator_color, u.avatar_url as creator_avatar_url,
           gt.created_at as added_to_group_at,
           gt.subgroup_id,
           gs.name as subgroup_name, gs.color as subgroup_color,
           COALESCE((
             SELECT json_agg(json_build_object('user_id', u2.id, 'name', u2.name, 'avatar_color', u2.avatar_color, 'avatar_url', u2.avatar_url))
             FROM group_subgroup_members gsm2
             JOIN users u2 ON u2.id = gsm2.user_id
             WHERE gsm2.subgroup_id = gt.subgroup_id
           ), '[]'::json) as subgroup_members,
           CASE
             WHEN t.visibility = 'selected_users' AND (t.user_id = $3 OR EXISTS (
               SELECT 1 FROM task_permissions tp_self
               WHERE tp_self.task_id = t.id AND tp_self.user_id = $3 AND tp_self.can_view = true
             )) THEN COALESCE((
               SELECT json_agg(json_build_object('user_id', u3.id, 'name', u3.name, 'avatar_color', u3.avatar_color, 'avatar_url', u3.avatar_url))
               FROM task_permissions tp
               JOIN users u3 ON u3.id = tp.user_id
               WHERE tp.task_id = t.id AND tp.can_view = true
             ), '[]'::json)
             WHEN t.visibility = 'selected_users' THEN '[]'::json
             ELSE COALESCE((
               SELECT json_agg(json_build_object('user_id', u3.id, 'name', u3.name, 'avatar_color', u3.avatar_color, 'avatar_url', u3.avatar_url))
               FROM task_permissions tp
               JOIN users u3 ON u3.id = tp.user_id
               WHERE tp.task_id = t.id AND tp.can_view = true
             ), '[]'::json)
           END as shared_with_users,
           CASE
             WHEN t.visibility = 'selected_users'
               THEN (t.user_id = $3 OR EXISTS (
                 SELECT 1 FROM task_permissions tp_self
                 WHERE tp_self.task_id = t.id AND tp_self.user_id = $3 AND tp_self.can_view = true
               ))
             ELSE true
           END as can_see_private_share_info,
           $2::text as my_group_role
         FROM group_tasks gt
         JOIN tasks t ON t.id = gt.task_id
         LEFT JOIN categories c ON t.category_id = c.id
         LEFT JOIN group_categories gc ON gc.id = gt.group_category_id
         LEFT JOIN users u ON gt.created_by = u.id
         LEFT JOIN group_subgroups gs ON gs.id = gt.subgroup_id
         WHERE gt.group_id = $1
           AND (
             gt.subgroup_id IS NULL
             OR $2 IN ('owner','admin')
             OR EXISTS (
               SELECT 1 FROM group_subgroup_members gsm
               WHERE gsm.subgroup_id = gt.subgroup_id AND gsm.user_id = $3
             )
           )
         ORDER BY gt.created_at DESC`,
        [groupId, membership.role, user.id]
      );

      // Load subgroups with members
      let subgroupsResult = { rows: [] };
      try {
        subgroupsResult = await pool.query(
          `SELECT gs.*, COALESCE((
             SELECT json_agg(json_build_object('user_id', u.id, 'name', u.name, 'avatar_color', u.avatar_color, 'avatar_url', u.avatar_url))
             FROM group_subgroup_members gsm JOIN users u ON u.id = gsm.user_id
             WHERE gsm.subgroup_id = gs.id
           ), '[]'::json) as members
           FROM group_subgroups gs
           WHERE gs.group_id = $1
           ORDER BY gs.created_at ASC`,
          [groupId]
        );
      } catch { /* table may not exist yet */ }

      const memberPerms = await getGroupMemberPerms(pool, groupId);
      const customRoles = await getGroupCustomRoles(pool, groupId);

      // Eigener Stumm-Schalter fuer Push-Mitteilungen dieser Gruppe.
      let notificationsMuted = false;
      try {
        notificationsMuted = await getGroupMuted(pool, groupId, user.id);
      } catch (muteErr) {
        console.warn('[groups] mute lookup failed:', muteErr.message);
      }

      // Abstimmungszahlen (Zusagen/Absagen/Offen) wie im Dashboard mitliefern,
      // sonst zeigt die Gruppenliste bei Terminen mit Abstimmung ueberall 0.
      let groupTasks = sanitizePersonalCategoryForViewer(tasksResult.rows, user.id);
      try {
        const { enrichTaskVoteStats } = require('./tasks');
        if (typeof enrichTaskVoteStats === 'function') {
          groupTasks = await enrichTaskVoteStats(pool, groupTasks, user.id);
        }
      } catch (voteErr) {
        console.warn('[groups] vote stats failed:', voteErr.message);
      }

      const myEff = await getEffectivePerms(pool, groupId, user.id);

      return res.json({
        group: {
          ...groupResult.rows[0],
          // Einladungscode nur fuer Mitglieder mit Recht "Mitglieder einladen".
          invite_code: canSeeInviteCode(myEff) ? groupResult.rows[0].invite_code : null,
          chat_available: (await getUserPlan(pool, groupResult.rows[0].created_by)) === 'team',
          member_permissions: memberPerms,
          custom_roles: customRoles,
          notifications_muted: notificationsMuted,
        },
        members: membersResult.rows,
        tasks: groupTasks,
        myRole: membership.role,
        notificationsMuted,
        subgroups: subgroupsResult.rows,
        memberPermissions: memberPerms,
        customRoles: customRoles,
      });
    } catch (err) {
      console.error('Group detail error:', err);
      return res.status(500).json({ error: 'Fehler beim Laden der Gruppe' });
    }
  }

  // ============================================
  // PUT /api/groups/:id/notifications — Push dieser Gruppe an/aus (eigenes Mitglied)
  // ============================================
  if (segments.length === 2 && segments[1] === 'notifications' && req.method === 'PUT') {
    try {
      const groupId = segments[0];
      const membership = await getMembership(groupId);
      if (!membership) return res.status(403).json({ error: 'Kein Mitglied dieser Gruppe' });
      const muted = req.body?.muted === true;
      await setGroupMuted(pool, groupId, user.id, muted);
      return res.json({ success: true, notificationsMuted: muted });
    } catch (err) {
      console.error('Group notifications toggle error:', err);
      return res.status(500).json({ error: 'Einstellung konnte nicht gespeichert werden' });
    }
  }

  // ============================================
  // PUT /api/groups/:id — Update group (admin/owner)
  // ============================================
  if (segments.length === 1 && req.method === 'PUT') {
    try {
      const groupId = segments[0];
      const membership = await getMembership(groupId);
      if (!membership || membership.role === 'member') {
        return res.status(403).json({ error: 'Nur Admins können die Gruppe bearbeiten' });
      }
      const { name, description, color, icon, image_url, is_public } = req.body;
      const storedImageUrl = await storeGroupImage(groupId, image_url);
      const result = await pool.query(
        `UPDATE groups SET name = COALESCE($1, name), description = COALESCE($2, description),
         color = COALESCE($3, color), icon = COALESCE($4, icon), image_url = $5,
         is_public = COALESCE($7, is_public), updated_at = NOW()
         WHERE id = $6 RETURNING *`,
        [name, description, color, icon, storedImageUrl || null, groupId, is_public !== undefined ? is_public : null]
      );
      return res.json({ group: result.rows[0] });
    } catch (err) {
      console.error('Update group error:', err);
      return res.status(500).json({ error: 'Fehler beim Aktualisieren' });
    }
  }

  // ============================================
  // PUT /api/groups/:id/permissions — Member-Permissions setzen (admin/owner)
  // Body: { permissions: { create_tasks: true, ... } }
  // ============================================
  if (segments.length === 2 && segments[1] === 'permissions' && req.method === 'PUT') {
    try {
      const groupId = segments[0];
      const membership = await getMembership(groupId);
      if (!membership || membership.role === 'member') {
        return res.status(403).json({ error: 'Nur Admins koennen Berechtigungen aendern' });
      }
      const incoming = req.body?.permissions || req.body || {};
      const sanitized = {};
      for (const key of Object.keys(DEFAULT_MEMBER_PERMS)) {
        if (typeof incoming[key] === 'boolean') sanitized[key] = incoming[key];
      }
      // Merge mit bestehenden Werten
      const current = await getGroupMemberPerms(pool, groupId);
      const merged = { ...current, ...sanitized };
      // Nur die nicht-default Keys speichern hält JSON klein; aber wir speichern alles für Klarheit.
      await pool.query(
        `UPDATE groups SET member_permissions = $1::jsonb, updated_at = NOW() WHERE id = $2`,
        [JSON.stringify(merged), groupId]
      );
      await invalidateGroupMembersCache(pool, groupId);
      return res.json({ permissions: merged });
    } catch (err) {
      console.error('Update group permissions error:', err);
      return res.status(500).json({ error: 'Fehler beim Aktualisieren der Berechtigungen' });
    }
  }

  // ============================================
  // POST /api/groups/:id/roles — Custom-Rolle anlegen (admin/owner)
  // Body: { name, color, permissions }
  // ============================================
  if (segments.length === 2 && segments[1] === 'roles' && req.method === 'POST') {
    try {
      const groupId = segments[0];
      const membership = await getMembership(groupId);
      if (!membership || membership.role === 'member') {
        return res.status(403).json({ error: 'Nur Admins koennen Rollen verwalten' });
      }
      const role = sanitizeRole(req.body || {});
      if (!role) return res.status(400).json({ error: 'Rollenname erforderlich' });
      role.id = crypto.randomBytes(8).toString('hex');
      const current = await getGroupCustomRoles(pool, groupId);
      if (current.length >= 20) return res.status(400).json({ error: 'Maximal 20 Rollen pro Gruppe' });
      // Eindeutigkeit Rollenname (case-insensitive)
      const nameKey = String(role.name || '').trim().toLowerCase();
      if (current.some((r) => String(r.name || '').trim().toLowerCase() === nameKey)) {
        return res.status(400).json({ error: 'Eine Rolle mit diesem Namen existiert bereits' });
      }
      const next = [...current, role];
      await pool.query(
        `UPDATE groups SET custom_roles = $1::jsonb, updated_at = NOW() WHERE id = $2`,
        [JSON.stringify(next), groupId]
      );
      await invalidateGroupMembersCache(pool, groupId);
      return res.json({ role, roles: next });
    } catch (err) {
      console.error('Create role error:', err);
      return res.status(500).json({ error: 'Fehler beim Anlegen der Rolle' });
    }
  }

  // ============================================
  // PUT /api/groups/:id/roles/:roleId — Custom-Rolle aktualisieren
  // ============================================
  if (segments.length === 3 && segments[1] === 'roles' && req.method === 'PUT') {
    try {
      const groupId = segments[0];
      const roleId = segments[2];
      const membership = await getMembership(groupId);
      if (!membership || membership.role === 'member') {
        return res.status(403).json({ error: 'Nur Admins koennen Rollen verwalten' });
      }
      const incoming = sanitizeRole({ ...(req.body || {}), id: roleId });
      if (!incoming) return res.status(400).json({ error: 'Rollenname erforderlich' });
      const current = await getGroupCustomRoles(pool, groupId);
      const idx = current.findIndex((r) => r.id === roleId);
      if (idx === -1) return res.status(404).json({ error: 'Rolle nicht gefunden' });
      // Eindeutigkeit Rollenname (case-insensitive, ausser sich selbst)
      const nameKey = String(incoming.name || '').trim().toLowerCase();
      if (current.some((r) => r.id !== roleId && String(r.name || '').trim().toLowerCase() === nameKey)) {
        return res.status(400).json({ error: 'Eine Rolle mit diesem Namen existiert bereits' });
      }
      const next = current.slice();
      next[idx] = { ...incoming, id: roleId };
      await pool.query(
        `UPDATE groups SET custom_roles = $1::jsonb, updated_at = NOW() WHERE id = $2`,
        [JSON.stringify(next), groupId]
      );
      await invalidateGroupMembersCache(pool, groupId);
      return res.json({ role: next[idx], roles: next });
    } catch (err) {
      console.error('Update role error:', err);
      return res.status(500).json({ error: 'Fehler beim Aktualisieren der Rolle' });
    }
  }

  // ============================================
  // DELETE /api/groups/:id/roles/:roleId — Custom-Rolle löschen
  // (alle Member mit dieser Rolle werden auf Default zurückgesetzt)
  // ============================================
  if (segments.length === 3 && segments[1] === 'roles' && req.method === 'DELETE') {
    try {
      const groupId = segments[0];
      const roleId = segments[2];
      const membership = await getMembership(groupId);
      if (!membership || membership.role === 'member') {
        return res.status(403).json({ error: 'Nur Admins koennen Rollen verwalten' });
      }
      const current = await getGroupCustomRoles(pool, groupId);
      const next = current.filter((r) => r.id !== roleId);
      await pool.query(
        `UPDATE groups SET custom_roles = $1::jsonb, updated_at = NOW() WHERE id = $2`,
        [JSON.stringify(next), groupId]
      );
      try {
        await pool.query(
          `UPDATE group_members SET custom_role_id = NULL WHERE group_id = $1 AND custom_role_id = $2`,
          [groupId, roleId]
        );
      } catch (e) {
        if (e && e.code !== '42703') console.error('Reset custom_role_id error:', e.message);
      }
      await invalidateGroupMembersCache(pool, groupId);
      return res.json({ success: true, roles: next });
    } catch (err) {
      console.error('Delete role error:', err);
      return res.status(500).json({ error: 'Fehler beim Loeschen der Rolle' });
    }
  }

  // ============================================
  // PATCH /api/groups/:id/members/:userId/custom-role — Custom-Rolle zuweisen
  // Body: { custom_role_id: 'xxx' | null }
  // ============================================
  if (segments.length === 4 && segments[1] === 'members' && segments[3] === 'custom-role' && req.method === 'PATCH') {
    try {
      const groupId = segments[0];
      const targetUserId = segments[2];
      const membership = await getMembership(groupId);
      if (!membership || membership.role === 'member') {
        return res.status(403).json({ error: 'Nur Admins koennen Rollen zuweisen' });
      }
      const { custom_role_id: incomingRoleId } = req.body || {};
      let nextRoleId = null;
      if (incomingRoleId) {
        const roles = await getGroupCustomRoles(pool, groupId);
        if (!roles.find((r) => r.id === incomingRoleId)) {
          return res.status(400).json({ error: 'Unbekannte Rolle' });
        }
        nextRoleId = incomingRoleId;
      }
      try {
        await pool.query(
          `UPDATE group_members SET custom_role_id = $1 WHERE group_id = $2 AND user_id = $3`,
          [nextRoleId, groupId, targetUserId]
        );
      } catch (e) {
        if (e && e.code === '42703') {
          return res.status(500).json({ error: 'Schema fehlt: backend/models/add_group_custom_roles.sql ausfuehren' });
        }
        throw e;
      }
      try { await invalidateCacheOnEvent(String(targetUserId), 'group_change', { groupId: String(groupId) }); } catch { /* ignore */ }
      return res.json({ success: true, custom_role_id: nextRoleId });
    } catch (err) {
      console.error('Assign custom role error:', err);
      return res.status(500).json({ error: 'Fehler beim Zuweisen der Rolle' });
    }
  }

  // ============================================
  // DELETE /api/groups/:id — Delete group (owner only)
  // ============================================
  if (segments.length === 1 && req.method === 'DELETE') {
    try {
      const groupId = segments[0];
      const membership = await getMembership(groupId);
      if (!membership || membership.role !== 'owner') {
        return res.status(403).json({ error: 'Nur der Ersteller kann die Gruppe löschen' });
      }
      // Mitglieder vorher merken: alle Geraete entfernen die Gruppeneintraege sofort.
      const formerMembers = await pool.query('SELECT user_id FROM group_members WHERE group_id = $1', [groupId]);
      await pool.query('DELETE FROM groups WHERE id = $1', [groupId]);
      await Promise.all(formerMembers.rows.map((row) => onUserLeftGroup(row.user_id, groupId)));
      return res.json({ success: true });
    } catch (err) {
      console.error('Delete group error:', err);
      return res.status(500).json({ error: 'Fehler beim Löschen' });
    }
  }

  // ============================================
  // GET /api/groups/:id/dismissed-tasks — Eigene aus dem Kalender entfernte Tasks dieser Gruppe
  // ============================================
  if (segments.length === 2 && segments[1] === 'dismissed-tasks' && req.method === 'GET') {
    try {
      const groupId = segments[0];
      const membership = await getMembership(groupId);
      if (!membership) return res.status(403).json({ error: 'Kein Zugriff auf diese Gruppe' });

      // Existiert task_dismissals?
      if (!(await hasTable(pool, 'task_dismissals'))) {
        return res.json({ tasks: [] });
      }

      const result = await pool.query(
        `SELECT t.*, c.name as category_name, c.color as category_color,
           gt.group_category_id, gc.name as group_category_name, gc.color as group_category_color,
           u.name as creator_name, u.avatar_color as creator_color, u.avatar_url as creator_avatar_url,
           gt.created_at as added_to_group_at,
           gt.subgroup_id,
           gs.name as subgroup_name, gs.color as subgroup_color,
           td.dismissed_at,
           $2::text as my_group_role
         FROM task_dismissals td
         JOIN tasks t ON t.id = td.task_id
         JOIN group_tasks gt ON gt.task_id = t.id AND gt.group_id = $1
         LEFT JOIN categories c ON t.category_id = c.id
         LEFT JOIN group_categories gc ON gc.id = gt.group_category_id
         LEFT JOIN users u ON gt.created_by = u.id
         LEFT JOIN group_subgroups gs ON gs.id = gt.subgroup_id
         WHERE td.user_id = $3
           AND (
             gt.subgroup_id IS NULL
             OR $2 IN ('owner','admin')
             OR EXISTS (
               SELECT 1 FROM group_subgroup_members gsm
               WHERE gsm.subgroup_id = gt.subgroup_id AND gsm.user_id = $3
             )
           )
         ORDER BY td.dismissed_at DESC`,
        [groupId, membership.role, user.id]
      );

      return res.json({ tasks: sanitizePersonalCategoryForViewer(result.rows, user.id) });
    } catch (err) {
      console.error('List dismissed tasks error:', err);
      return res.status(500).json({ error: 'Fehler beim Laden entfernter Aufgaben' });
    }
  }

  // ============================================
  // GET /api/groups/:id/categories — Shared categories for this group
  // ============================================
  if (segments.length === 2 && segments[1] === 'categories' && req.method === 'GET') {
    try {
      const groupId = segments[0];
      const membership = await getMembership(groupId);
      if (!membership) return res.status(403).json({ error: 'Kein Zugriff auf diese Gruppe' });

      const result = await pool.query(
        `SELECT id, group_id, name, color, created_by, created_at
         FROM group_categories
         WHERE group_id = $1
         ORDER BY name ASC`,
        [groupId]
      );

      return res.json({ categories: result.rows });
    } catch (err) {
      console.error('List group categories error:', err);
      if (err?.code === '42P01' || err?.code === '42703') {
        return res.status(200).json({ categories: [], warning: 'group_categories table fehlt in DB' });
      }
      return res.status(500).json({ error: 'Fehler beim Laden der Gruppenkategorien' });
    }
  }

  // ============================================
  // POST /api/groups/:id/categories — Create shared category (admin/owner)
  // ============================================
  if (segments.length === 2 && segments[1] === 'categories' && req.method === 'POST') {
    try {
      const groupId = segments[0];
      const membership = await assertMemberCan(groupId, 'create_categories', 'Nur Admins koennen Gruppenkategorien erstellen');
      if (!membership) return;

      const name = String(req.body?.name || '').trim();
      const color = String(req.body?.color || '#8E8E93').trim() || '#8E8E93';
      if (!name) return res.status(400).json({ error: 'Name erforderlich' });

      const result = await pool.query(
        `INSERT INTO group_categories (group_id, name, color, created_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (group_id, name) DO UPDATE SET color = EXCLUDED.color
         RETURNING id, group_id, name, color, created_by, created_at`,
        [groupId, name, color, user.id]
      );

      await pool.query('UPDATE groups SET updated_at = NOW() WHERE id = $1', [groupId]);
      return res.status(201).json({ category: result.rows[0] });
    } catch (err) {
      console.error('Create group category error:', err);
      return res.status(500).json({ error: 'Fehler beim Erstellen der Gruppenkategorie' });
    }
  }

  // ============================================
  // PUT /api/groups/:id/categories/:categoryId — Update shared category (admin/owner)
  // ============================================
  if (segments.length === 3 && segments[1] === 'categories' && req.method === 'PUT') {
    try {
      const groupId = segments[0];
      const categoryId = segments[2];
      const membership = await getMembership(groupId);
      if (!membership || membership.role === 'member') {
        return res.status(403).json({ error: 'Nur Admins können Gruppenkategorien bearbeiten' });
      }

      const name = String(req.body?.name || '').trim();
      const color = String(req.body?.color || '#8E8E93').trim() || '#8E8E93';
      if (!name) return res.status(400).json({ error: 'Name erforderlich' });

      const result = await pool.query(
        `UPDATE group_categories SET name = $1, color = $2
         WHERE id = $3 AND group_id = $4
         RETURNING id, group_id, name, color, created_by, created_at`,
        [name, color, categoryId, groupId]
      );

      if (result.rows.length === 0) return res.status(404).json({ error: 'Kategorie nicht gefunden' });
      await pool.query('UPDATE groups SET updated_at = NOW() WHERE id = $1', [groupId]);
      return res.json({ category: result.rows[0] });
    } catch (err) {
      console.error('Update group category error:', err);
      return res.status(500).json({ error: 'Fehler beim Aktualisieren der Gruppenkategorie' });
    }
  }

  // ============================================
  // DELETE /api/groups/:id/categories/:categoryId — Delete shared category (admin/owner)
  // ============================================
  if (segments.length === 3 && segments[1] === 'categories' && req.method === 'DELETE') {
    try {
      const groupId = segments[0];
      const categoryId = segments[2];
      const membership = await getMembership(groupId);
      if (!membership || membership.role === 'member') {
        return res.status(403).json({ error: 'Nur Admins können Gruppenkategorien löschen' });
      }

      await pool.query(
        'DELETE FROM group_categories WHERE id = $1 AND group_id = $2',
        [categoryId, groupId]
      );

      await pool.query('UPDATE groups SET updated_at = NOW() WHERE id = $1', [groupId]);
      return res.json({ success: true });
    } catch (err) {
      console.error('Delete group category error:', err);
      return res.status(500).json({ error: 'Fehler beim Löschen der Gruppenkategorie' });
    }
  }

  // ============================================
  // GET /api/groups/:id/subgroups
  // ============================================
  if (segments.length === 2 && segments[1] === 'subgroups' && req.method === 'GET') {
    try {
      const groupId = segments[0];
      const membership = await getMembership(groupId);
      if (!membership) return res.status(403).json({ error: 'Kein Zugriff' });
      const result = await pool.query(
        `SELECT gs.*, COALESCE((
           SELECT json_agg(json_build_object('user_id', u.id, 'name', u.name, 'avatar_color', u.avatar_color, 'avatar_url', u.avatar_url))
           FROM group_subgroup_members gsm JOIN users u ON u.id = gsm.user_id
           WHERE gsm.subgroup_id = gs.id
         ), '[]'::json) as members
         FROM group_subgroups gs
         WHERE gs.group_id = $1
         ORDER BY gs.created_at ASC`,
        [groupId]
      );
      return res.json({ subgroups: result.rows });
    } catch (err) {
      console.error('Get subgroups error:', err);
      return res.status(500).json({ error: 'Fehler beim Laden der Untergruppen' });
    }
  }

  // ============================================
  // POST /api/groups/:id/subgroups — Create subgroup (admin/owner)
  // ============================================
  if (segments.length === 2 && segments[1] === 'subgroups' && req.method === 'POST') {
    try {
      const groupId = segments[0];
      const membership = await assertMemberCan(groupId, 'create_subgroups', 'Nur Admins koennen Untergruppen erstellen');
      if (!membership) return;
      const { name, color, member_ids } = req.body;
      if (!name || !String(name).trim()) return res.status(400).json({ error: 'Name erforderlich' });
      const result = await pool.query(
        `INSERT INTO group_subgroups (group_id, name, color, created_by) VALUES ($1, $2, $3, $4) RETURNING *`,
        [groupId, String(name).trim(), color || '#007AFF', user.id]
      );
      const subgroup = result.rows[0];
      if (Array.isArray(member_ids) && member_ids.length > 0) {
        // Validate they are actually group members
        const validMembers = await pool.query(
          `SELECT user_id FROM group_members WHERE group_id = $1 AND user_id = ANY($2::int[])`,
          [groupId, member_ids]
        );
        for (const row of validMembers.rows) {
          await pool.query(
            `INSERT INTO group_subgroup_members (subgroup_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [subgroup.id, row.user_id]
          );
        }
      }
      // Return with members
      const membersResult = await pool.query(
        `SELECT json_agg(json_build_object('user_id', u.id, 'name', u.name, 'avatar_color', u.avatar_color, 'avatar_url', u.avatar_url)) as members
         FROM group_subgroup_members gsm JOIN users u ON u.id = gsm.user_id
         WHERE gsm.subgroup_id = $1`,
        [subgroup.id]
      );
      return res.status(201).json({ subgroup: { ...subgroup, members: membersResult.rows[0]?.members || [] } });
    } catch (err) {
      console.error('Create subgroup error:', err);
      return res.status(500).json({ error: 'Fehler beim Erstellen der Untergruppe' });
    }
  }

  // ============================================
  // PUT /api/groups/:id/subgroups/:subgroupId — Update subgroup (admin/owner)
  // Body: { name?, color?, member_ids? }
  // ============================================
  if (segments.length === 3 && segments[1] === 'subgroups' && req.method === 'PUT') {
    try {
      const groupId = segments[0];
      const subgroupId = segments[2];
      const membership = await getMembership(groupId);
      if (!membership || membership.role === 'member') return res.status(403).json({ error: 'Kein Zugriff' });

      // Subgruppe gehört zur Gruppe?
      const exists = await pool.query(
        `SELECT id FROM group_subgroups WHERE id = $1 AND group_id = $2`,
        [subgroupId, groupId]
      );
      if (exists.rows.length === 0) return res.status(404).json({ error: 'Untergruppe nicht gefunden' });

      const { name, color, member_ids } = req.body || {};
      const sets = [];
      const vals = [];
      if (typeof name === 'string' && name.trim()) {
        vals.push(name.trim());
        sets.push(`name = $${vals.length}`);
      }
      if (typeof color === 'string' && /^#?[0-9A-Fa-f]{3,8}$/.test(color)) {
        vals.push(color.startsWith('#') ? color : `#${color}`);
        sets.push(`color = $${vals.length}`);
      }
      if (sets.length > 0) {
        vals.push(subgroupId);
        await pool.query(`UPDATE group_subgroups SET ${sets.join(', ')} WHERE id = $${vals.length}`, vals);
      }

      // Member-Liste komplett ersetzen, wenn übergeben
      if (Array.isArray(member_ids)) {
        await pool.query(`DELETE FROM group_subgroup_members WHERE subgroup_id = $1`, [subgroupId]);
        if (member_ids.length > 0) {
          const validMembers = await pool.query(
            `SELECT user_id FROM group_members WHERE group_id = $1 AND user_id = ANY($2::int[])`,
            [groupId, member_ids]
          );
          for (const row of validMembers.rows) {
            await pool.query(
              `INSERT INTO group_subgroup_members (subgroup_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
              [subgroupId, row.user_id]
            );
          }
        }
      }

      const updated = await pool.query(`SELECT * FROM group_subgroups WHERE id = $1`, [subgroupId]);
      const membersResult = await pool.query(
        `SELECT json_agg(json_build_object('user_id', u.id, 'name', u.name, 'avatar_color', u.avatar_color, 'avatar_url', u.avatar_url)) as members
         FROM group_subgroup_members gsm JOIN users u ON u.id = gsm.user_id
         WHERE gsm.subgroup_id = $1`,
        [subgroupId]
      );
      return res.json({ subgroup: { ...updated.rows[0], members: membersResult.rows[0]?.members || [] } });
    } catch (err) {
      console.error('Update subgroup error:', err);
      return res.status(500).json({ error: 'Fehler beim Aktualisieren der Untergruppe' });
    }
  }

  // ============================================
  // DELETE /api/groups/:id/subgroups/:subgroupId — Delete subgroup (admin/owner)
  // ============================================
  if (segments.length === 3 && segments[1] === 'subgroups' && req.method === 'DELETE') {
    try {
      const groupId = segments[0];
      const subgroupId = segments[2];
      const membership = await getMembership(groupId);
      if (!membership || membership.role === 'member') return res.status(403).json({ error: 'Kein Zugriff' });
      await pool.query(`DELETE FROM group_subgroups WHERE id = $1 AND group_id = $2`, [subgroupId, groupId]);
      return res.json({ success: true });
    } catch (err) {
      console.error('Delete subgroup error:', err);
      return res.status(500).json({ error: 'Fehler beim Loeschen der Untergruppe' });
    }
  }

  // ============================================
  // POST /api/groups/:id/tasks — Add task to group
  // ============================================
  if (segments.length === 2 && segments[1] === 'tasks' && req.method === 'POST') {
    try {
      const groupId = segments[0];
      const membership = await getMembership(groupId);
      if (!membership) return res.status(403).json({ error: 'Kein Zugriff' });

      const { existing_task_id, title, description, date, date_end, time, time_end, priority, category_id, reminder_at, type, group_category_id, enable_group_rsvp, subgroup_id } = req.body;
      const entryType = type === 'event' ? 'event' : 'task';

      let selectedGroupCategory = null;
      if (group_category_id !== undefined && group_category_id !== null && String(group_category_id) !== '') {
        const gcResult = await pool.query(
          `SELECT id, name, color
           FROM group_categories
           WHERE id = $1 AND group_id = $2
           LIMIT 1`,
          [group_category_id, groupId]
        );
        if (gcResult.rows.length === 0) {
          return res.status(400).json({ error: 'Ungültige Gruppenkategorie' });
        }
        selectedGroupCategory = gcResult.rows[0];
      }

      // Validate subgroup belongs to group
      if (subgroup_id !== undefined && subgroup_id !== null && String(subgroup_id) !== '') {
        const sgCheck = await pool.query(
          'SELECT id FROM group_subgroups WHERE id = $1 AND group_id = $2 LIMIT 1',
          [subgroup_id, groupId]
        );
        if (sgCheck.rows.length === 0) {
          return res.status(400).json({ error: 'Ungültige Untergruppe' });
        }
      }

      let task;

      if (existing_task_id) {
        // Link an existing task to this group
        const virtual = parseVirtualId(existing_task_id);
        const resolvedTaskId = virtual ? virtual.parentId : existing_task_id;
        const existing = await pool.query('SELECT * FROM tasks WHERE id = $1 AND user_id = $2', [resolvedTaskId, user.id]);
        if (existing.rows.length === 0) return res.status(404).json({ error: 'Aufgabe nicht gefunden' });
        task = existing.rows[0];

        // If recurring: link all instances (parent + children)
        const parentId = task.recurrence_parent_id || task.id;
        const allTaskIds = task.recurrence_rule || task.recurrence_parent_id
          ? (await pool.query(
              'SELECT id FROM tasks WHERE (id = $1 OR recurrence_parent_id = $1) AND user_id = $2',
              [parentId, user.id]
            )).rows.map((r) => r.id)
          : [task.id];

        for (const tid of allTaskIds) {
          await pool.query(
            `INSERT INTO group_tasks (group_id, task_id, created_by, group_category_id, subgroup_id)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (group_id, task_id)
             DO UPDATE SET group_category_id = EXCLUDED.group_category_id,
                           subgroup_id = EXCLUDED.subgroup_id`,
            [groupId, tid, user.id, selectedGroupCategory?.id || null, subgroup_id || null]
          );
        }
      } else {
        if (!title) return res.status(400).json({ error: 'Titel erforderlich' });

        // Create the entry (task or event) owned by the user
        const taskResult = await pool.query(
          `INSERT INTO tasks (user_id, title, description, date, date_end, time, time_end, priority, category_id, reminder_at, sort_order, type, enable_group_rsvp)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
             (SELECT COALESCE(MAX(sort_order),0)+1 FROM tasks WHERE user_id = $1), $11, $12)
           RETURNING *`,
          [user.id, title.trim(), description || null, date || null, date_end || null,
           time || null, time_end || null, priority || 'medium', category_id || null, reminder_at || null, entryType, enable_group_rsvp === true]
        );
        task = taskResult.rows[0];

        // Link to group
        await pool.query(
          'INSERT INTO group_tasks (group_id, task_id, created_by, group_category_id, subgroup_id) VALUES ($1, $2, $3, $4, $5)',
          [groupId, task.id, user.id, selectedGroupCategory?.id || null, subgroup_id || null]
        );
      }

      await pool.query('UPDATE groups SET updated_at = NOW() WHERE id = $1', [groupId]);

      // Get creator info
      const creatorResult = await pool.query('SELECT name, avatar_color FROM users WHERE id = $1', [user.id]);
      const creator = creatorResult.rows[0];

      let categoryMeta = null;
      if (task?.category_id) {
        const categoryResult = await pool.query(
          'SELECT id, name, color FROM categories WHERE id = $1 LIMIT 1',
          [task.category_id]
        );
        categoryMeta = categoryResult.rows[0] || null;
      }

      // Subgroup members for response
      let subgroupMeta = null;
      let subgroupMembers = [];
      if (subgroup_id) {
        try {
          const sgResult = await pool.query(
            `SELECT gs.name, gs.color,
               COALESCE(( SELECT json_agg(json_build_object('user_id', u.id, 'name', u.name, 'avatar_color', u.avatar_color, 'avatar_url', u.avatar_url))
                 FROM group_subgroup_members gsm JOIN users u ON u.id = gsm.user_id WHERE gsm.subgroup_id = $1
               ), '[]'::json) as members
             FROM group_subgroups gs WHERE gs.id = $1 LIMIT 1`,
            [subgroup_id]
          );
          if (sgResult.rows[0]) {
            subgroupMeta = sgResult.rows[0];
            subgroupMembers = sgResult.rows[0].members || [];
          }
        } catch { /* ignore */ }
      }

      return res.status(201).json({
        task: {
          ...task,
          creator_name: creator.name,
          creator_color: creator.avatar_color,
          group_id: groupId,
          group_category_id: selectedGroupCategory?.id || null,
          group_category_name: selectedGroupCategory?.name || null,
          group_category_color: selectedGroupCategory?.color || null,
          category_name: categoryMeta?.name || null,
          category_color: categoryMeta?.color || null,
          subgroup_id: subgroup_id || null,
          subgroup_name: subgroupMeta?.name || null,
          subgroup_color: subgroupMeta?.color || null,
          subgroup_members: subgroupMembers,
        }
      });
    } catch (err) {
      console.error('Add group task error:', err);
      return res.status(500).json({ error: 'Fehler beim Erstellen des Eintrags' });
    }
  }

  // ============================================
  // PATCH /api/groups/:id/tasks/:taskId — Update subgroup / group_category
  // ============================================
  if (segments.length === 3 && segments[1] === 'tasks' && req.method === 'PATCH') {
    try {
      const groupId = segments[0];
      const taskId = segments[2];
      const membership = await getMembership(groupId);
      if (!membership) return res.status(403).json({ error: 'Kein Zugriff' });

      // Members may update only their own tasks; admins/owners any.
      if (membership.role === 'member') {
        const check = await pool.query(
          'SELECT created_by FROM group_tasks WHERE group_id = $1 AND task_id = $2',
          [groupId, taskId]
        );
        if (check.rows[0]?.created_by !== user.id) {
          return res.status(403).json({ error: 'Du kannst nur eigene Aufgaben ändern' });
        }
      }

      const { subgroup_id, group_category_id } = req.body;

      // Validate subgroup belongs to group
      if (subgroup_id !== undefined && subgroup_id !== null && String(subgroup_id) !== '') {
        const sgCheck = await pool.query(
          'SELECT id FROM group_subgroups WHERE id = $1 AND group_id = $2 LIMIT 1',
          [subgroup_id, groupId]
        );
        if (sgCheck.rows.length === 0) {
          return res.status(400).json({ error: 'Ungültige Untergruppe' });
        }
      }
      // Validate group_category belongs to group
      if (group_category_id !== undefined && group_category_id !== null && String(group_category_id) !== '') {
        const gcCheck = await pool.query(
          'SELECT id FROM group_categories WHERE id = $1 AND group_id = $2 LIMIT 1',
          [group_category_id, groupId]
        );
        if (gcCheck.rows.length === 0) {
          return res.status(400).json({ error: 'Ungültige Gruppenkategorie' });
        }
      }

      const updates = [];
      const params = [];
      if (subgroup_id !== undefined) { updates.push(`subgroup_id = $${params.length + 1}`); params.push(subgroup_id || null); }
      if (group_category_id !== undefined) { updates.push(`group_category_id = $${params.length + 1}`); params.push(group_category_id || null); }
      if (updates.length === 0) return res.status(400).json({ error: 'Keine Felder zum Aktualisieren' });
      params.push(groupId, taskId);
      await pool.query(
        `UPDATE group_tasks SET ${updates.join(', ')} WHERE group_id = $${params.length - 1} AND task_id = $${params.length}`,
        params
      );
      return res.json({ success: true });
    } catch (err) {
      console.error('Patch group task error:', err);
      return res.status(500).json({ error: 'Fehler beim Aktualisieren' });
    }
  }

  // ============================================
  // DELETE /api/groups/:id/tasks/:taskId — Remove task from group
  // ============================================
  if (segments.length === 3 && segments[1] === 'tasks' && req.method === 'DELETE') {
    try {
      const groupId = segments[0];
      const taskId = segments[2];
      const membership = await getMembership(groupId);
      if (!membership) return res.status(403).json({ error: 'Kein Zugriff' });

      // Members can only remove their own tasks, admins/owners can remove any
      if (membership.role === 'member') {
        const check = await pool.query(
          'SELECT created_by FROM group_tasks WHERE group_id = $1 AND task_id = $2',
          [groupId, taskId]
        );
        if (check.rows[0]?.created_by !== user.id) {
          return res.status(403).json({ error: 'Du kannst nur eigene Aufgaben entfernen' });
        }
      }

      // If recurring: remove all instances of the series from group
      const taskRow = await pool.query('SELECT recurrence_rule, recurrence_parent_id FROM tasks WHERE id = $1', [taskId]);
      if (taskRow.rows.length > 0) {
        const row = taskRow.rows[0];
        if (row.recurrence_rule || row.recurrence_parent_id) {
          const parentId = row.recurrence_parent_id || taskId;
          const allIds = (await pool.query(
            'SELECT id FROM tasks WHERE id = $1 OR recurrence_parent_id = $1',
            [parentId]
          )).rows.map((r) => r.id);
          await pool.query(
            'DELETE FROM group_tasks WHERE group_id = $1 AND task_id = ANY($2::int[])',
            [groupId, allIds]
          );
          return res.json({ success: true, removed_count: allIds.length });
        }
      }

      await pool.query('DELETE FROM group_tasks WHERE group_id = $1 AND task_id = $2', [groupId, taskId]);
      return res.json({ success: true });
    } catch (err) {
      console.error('Remove group task error:', err);
      return res.status(500).json({ error: 'Fehler beim Entfernen' });
    }
  }

  // ============================================
  // PATCH /api/groups/:id/members/:userId — Change role
  // ============================================
  if (segments.length === 3 && segments[1] === 'members' && req.method === 'PATCH') {
    try {
      const groupId = segments[0];
      const targetUserId = segments[2];
      const membership = await getMembership(groupId);
      if (!membership || membership.role === 'member') {
        return res.status(403).json({ error: 'Nur Admins können Rollen ändern' });
      }

      const { role } = req.body;
      if (!['admin', 'member'].includes(role)) {
        return res.status(400).json({ error: 'Ungültige Rolle' });
      }
      // Can't change owner role
      const target = await pool.query(
        'SELECT role FROM group_members WHERE group_id = $1 AND user_id = $2',
        [groupId, targetUserId]
      );
      if (!target.rows[0]) return res.status(404).json({ error: 'Mitglied nicht gefunden' });
      if (target.rows[0].role === 'owner') return res.status(400).json({ error: 'Owner-Rolle kann nicht geändert werden' });

      await pool.query(
        'UPDATE group_members SET role = $1 WHERE group_id = $2 AND user_id = $3',
        [role, groupId, targetUserId]
      );
      return res.json({ success: true, role });
    } catch (err) {
      console.error('Change role error:', err);
      return res.status(500).json({ error: 'Fehler beim Ändern der Rolle' });
    }
  }

  // ============================================
  // DELETE /api/groups/:id/members/:userId — Remove member or leave
  // ============================================
  if (segments.length === 3 && segments[1] === 'members' && req.method === 'DELETE') {
    try {
      const groupId = segments[0];
      const targetUserId = segments[2];
      const membership = await getMembership(groupId);
      if (!membership) return res.status(403).json({ error: 'Kein Zugriff' });

      // IDs aus der URL sind Text, user.id aus dem Token ist eine Zahl.
      const isSelf = String(targetUserId) === String(user.id);
      const target = await pool.query(
        'SELECT role FROM group_members WHERE group_id = $1 AND user_id = $2',
        [groupId, targetUserId]
      );
      if (!target.rows[0]) return res.status(404).json({ error: 'Mitglied nicht gefunden' });

      // Owner can't be removed
      if (target.rows[0].role === 'owner' && !isSelf) {
        return res.status(400).json({ error: 'Der Ersteller kann nicht entfernt werden' });
      }
      // Owner leaving = delete group
      if (target.rows[0].role === 'owner' && isSelf) {
        // Mitglieder VOR dem Loeschen merken, damit alle Geraete die
        // Gruppeneintraege sofort entfernen.
        const formerMembers = await pool.query('SELECT user_id FROM group_members WHERE group_id = $1', [groupId]);
        await pool.query('DELETE FROM groups WHERE id = $1', [groupId]);
        await Promise.all(formerMembers.rows.map((row) => onUserLeftGroup(row.user_id, groupId)));
        return res.json({ success: true, dissolved: true });
      }
      // Members can only remove themselves
      if (membership.role === 'member' && !isSelf) {
        return res.status(403).json({ error: 'Keine Berechtigung' });
      }

      // Admins can remove all non-owner members (same as owner except delete-group).
      if (membership.role === 'admin' && !isSelf && target.rows[0].role === 'owner') {
        return res.status(403).json({ error: 'Owner kann nicht entfernt werden' });
      }

      // Vollständige Bereinigung in einer Transaktion. Alles, was den
      // entfernten Nutzer an die Gruppe bindet, wird hart gelöscht.
      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        // 1) Mitgliedschaften in allen Untergruppen dieser Gruppe entfernen.
        await client.query(
          `DELETE FROM group_subgroup_members
            WHERE user_id = $1
              AND subgroup_id IN (
                SELECT id FROM group_subgroups WHERE group_id = $2
              )`,
          [targetUserId, groupId]
        );

        // 2) Offene/historische Einladungen oder Beitrittsanfragen entfernen,
        //    damit der Nutzer ggf. neu eingeladen werden kann.
        await client.query(
          `DELETE FROM group_join_requests
            WHERE group_id = $1 AND user_id = $2`,
          [groupId, targetUserId]
        );

        // 3) Abstimmungen des Nutzers auf Tasks dieser Gruppe entfernen,
        //    damit Vote-Statistiken nicht mehr auf ihn verweisen.
        await client.query(
          `DELETE FROM task_votes
            WHERE user_id = $1
              AND task_id IN (
                SELECT task_id FROM group_tasks WHERE group_id = $2
              )`,
          [targetUserId, groupId]
        );

        // 3b) Einzelfreigaben auf Gruppeneintraege entfernen – sonst bliebe
        //     ein Termin ueber task_permissions weiter sichtbar.
        await client.query(
          `DELETE FROM task_permissions
            WHERE user_id = $1
              AND task_id IN (SELECT task_id FROM group_tasks WHERE group_id = $2)`,
          [targetUserId, groupId]
        );

        // 3c) Zusagen zu Chat-Terminen der Gruppe entfernen.
        await client.query(
          'DELETE FROM group_event_rsvps WHERE group_id = $1 AND user_id = $2',
          [groupId, targetUserId]
        );

        // 3d) Selbst angelegte Gruppeneintraege gehoeren der Gruppe: an den
        //     Owner uebergeben. Sonst sieht (und bearbeitet) der Entfernte sie
        //     als "eigene" Eintraege weiter. Persoenliche Kategorie und
        //     Erinnerung des Entfernten gehen dabei nicht mit.
        const ownerRes = await client.query(
          `SELECT user_id FROM group_members WHERE group_id = $1 AND role = 'owner' LIMIT 1`,
          [groupId]
        );
        const groupOwnerId = ownerRes.rows[0]?.user_id;
        if (groupOwnerId != null && String(groupOwnerId) !== String(targetUserId)) {
          // Savepoint: faellt das (z. B. aeltere DB ohne eine Spalte) aus,
          // laeuft das Entfernen trotzdem durch.
          await client.query('SAVEPOINT transfer_group_tasks');
          try {
            await client.query(
              `UPDATE tasks
                  SET user_id = $1, category_id = NULL, reminder_at = NULL
                WHERE user_id = $2
                  AND (id IN (SELECT task_id FROM group_tasks WHERE group_id = $3)
                    OR recurrence_parent_id IN (SELECT task_id FROM group_tasks WHERE group_id = $3))`,
              [groupOwnerId, targetUserId, groupId]
            );
            await client.query('RELEASE SAVEPOINT transfer_group_tasks');
          } catch (transferErr) {
            console.warn('[groups] transfer group tasks failed:', transferErr.message);
            await client.query('ROLLBACK TO SAVEPOINT transfer_group_tasks');
          }
        }

        // 4) Eigentliche Mitgliedschaft entfernen. group_members trägt die
        //    Rolle + custom_role_id; beide verschwinden mit dieser Zeile.
        await client.query(
          'DELETE FROM group_members WHERE group_id = $1 AND user_id = $2',
          [groupId, targetUserId]
        );

        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }

      // Geraete sofort aktualisieren: der Entfernte verliert alle
      // Gruppeneintraege, die anderen sehen die neuen Zahlen.
      await Promise.all([
        onUserLeftGroup(targetUserId, groupId),
        pingGroupMembers(pool, groupId),
      ]);

      // Push-Notification an Entfernten (nur wenn nicht selbst verlassen)
      if (!isSelf) {
        const grpInfo = await pool.query('SELECT name FROM groups WHERE id = $1', [groupId]);
        await sendPushToUser(targetUserId, {
          title: 'Aus Gruppe entfernt',
          body: `Du wurdest aus der Gruppe "${grpInfo.rows[0]?.name || ''}" entfernt.`,
          tag: `group-removed-${groupId}`,
          url: '/groups',
        }, 'group_removed', null, groupId).catch(() => null);
      }

      return res.json({ success: true });
    } catch (err) {
      console.error('Remove member error:', err);
      return res.status(500).json({ error: 'Fehler beim Entfernen' });
    }
  }

  // ============================================
  // GET /api/groups/:id/messages — Load chat messages
  // ============================================
  if (segments.length === 2 && segments[1] === 'messages' && req.method === 'GET') {
    try {
      const groupId = segments[0];
      const membership = await getMembership(groupId);
      if (!membership) return res.status(403).json({ error: 'Kein Zugriff' });

      // Plan-Gate: Chat nur in Team-Gruppen verfügbar
      if (!(await assertChatAvailable(pool, res, groupId))) return;

      // Blockierte Nutzer: deren Nachrichten werden dem Blockierenden nicht ausgeliefert.
      await ensureModerationSchema(pool);

      const result = await pool.query(
        `SELECT m.id, m.group_id, m.user_id, m.content, m.is_pinned, m.pinned_at, m.created_at,
                m.edited_at, m.is_poll, m.poll_options, m.message_type, m.linked_task_id,
                m.responsible_user_id, m.responsible_role,
                u.name as sender_name, u.avatar_color as sender_color, u.avatar_url as sender_avatar,
                ru.name as responsible_name,
                t.title as linked_task_title, t.date as linked_task_date, t.time as linked_task_time,
          t.time_end as linked_task_time_end, t.description as linked_task_description, t.type as linked_task_type,
          (t.date + COALESCE(t.time_end, t.time, TIME '23:59')) as linked_task_ends_at,
          (COALESCE(t.date + COALESCE(t.time_end, t.time, TIME '23:59'), NOW() + INTERVAL '100 years') < NOW()) as linked_task_ended,
                (SELECT COUNT(*)::int FROM group_event_rsvps r WHERE r.message_id = m.id AND r.status = 'yes') as rsvp_yes_count,
                (SELECT COUNT(*)::int FROM group_event_rsvps r WHERE r.message_id = m.id AND r.status = 'maybe') as rsvp_maybe_count,
                (SELECT COUNT(*)::int FROM group_event_rsvps r WHERE r.message_id = m.id AND r.status = 'no') as rsvp_no_count,
                (SELECT status FROM group_event_rsvps r WHERE r.message_id = m.id AND r.user_id = $2 LIMIT 1) as my_rsvp,
                (SELECT COALESCE(json_agg(json_build_object('name', u2.name, 'avatar_color', u2.avatar_color, 'avatar_url', u2.avatar_url) ORDER BY r2.updated_at ASC), '[]'::json)
                 FROM group_event_rsvps r2 JOIN users u2 ON u2.id = r2.user_id
                 WHERE r2.message_id = m.id AND r2.status = 'yes') as rsvp_yes_users,
                (SELECT COALESCE(json_agg(json_build_object('name', u2.name, 'avatar_color', u2.avatar_color, 'avatar_url', u2.avatar_url) ORDER BY r2.updated_at ASC), '[]'::json)
                 FROM group_event_rsvps r2 JOIN users u2 ON u2.id = r2.user_id
                 WHERE r2.message_id = m.id AND r2.status = 'no') as rsvp_no_users
         FROM group_messages m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN users ru ON ru.id = m.responsible_user_id
         LEFT JOIN tasks t ON t.id = m.linked_task_id
         WHERE m.group_id = $1
           AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE b.blocker_id = $2 AND b.blocked_id = m.user_id)
         ORDER BY m.created_at ASC
         LIMIT 200`,
        [groupId, user.id]
      );

      const messages = result.rows;

      // Enrich poll messages with vote counts + current user's votes
      const pollIds = messages.filter(m => m.is_poll).map(m => m.id);
      if (pollIds.length > 0) {
        const votesRes = await pool.query(
          `SELECT message_id, option_id, COUNT(*) as vote_count,
                  BOOL_OR(user_id = $2) as user_voted
           FROM group_poll_votes
           WHERE message_id = ANY($1::bigint[])
           GROUP BY message_id, option_id`,
          [pollIds, user.id]
        );
        const voteMap = {};
        for (const row of votesRes.rows) {
          if (!voteMap[row.message_id]) voteMap[row.message_id] = {};
          voteMap[row.message_id][row.option_id] = {
            count: parseInt(row.vote_count, 10),
            user_voted: row.user_voted,
          };
        }
        for (const msg of messages) {
          if (msg.is_poll) msg.vote_data = voteMap[msg.id] || {};
        }
      }

      return res.json({ messages });
    } catch (err) {
      console.error('Get messages error:', err);
      return res.status(500).json({ error: 'Fehler beim Laden der Nachrichten' });
    }
  }

  // ============================================
  // POST /api/groups/:id/messages/share-task — Share event/task card to chat
  // ============================================
  if (segments.length === 3 && segments[1] === 'messages' && segments[2] === 'share-task' && req.method === 'POST') {
    try {
      const groupId = segments[0];
      const membership = await getMembership(groupId);
      if (!membership) return res.status(403).json({ error: 'Kein Zugriff' });

      // Plan-Gate: Chat nur in Team-Gruppen verfuegbar
      if (!(await assertChatAvailable(pool, res, groupId))) return;

      let { task_id } = req.body;
      if (!task_id) return res.status(400).json({ error: 'task_id fehlt' });

      const virtual = parseVirtualId(task_id);
      if (virtual) {
        const concreteTask = await materializeOccurrence(virtual.parentId, virtual.date);
        if (!concreteTask) return res.status(404).json({ error: 'Termin nicht gefunden' });
        task_id = String(concreteTask.id);
      }

      const taskResult = await pool.query(
        `SELECT t.id, t.title, t.date, t.time, t.time_end, t.description, t.type, t.enable_group_rsvp,
                gt.group_id
         FROM tasks t
         LEFT JOIN group_tasks gt ON gt.task_id = t.id AND gt.group_id = $2
         WHERE t.id = $1
         LIMIT 1`,
        [task_id, groupId]
      );
      if (taskResult.rows.length === 0) return res.status(404).json({ error: 'Termin nicht gefunden' });

      const task = taskResult.rows[0];
      if (task.group_id !== Number(groupId)) {
        return res.status(403).json({ error: 'Dieser Termin gehört nicht zu dieser Gruppe' });
      }

      const isEventTask = String(task.type || '').toLowerCase() === 'event';
      const messageType = isEventTask ? 'group_event' : 'group_task';
      const content = task.title || (messageType === 'group_event' ? 'Gruppen-Termin' : 'Gruppen-Aufgabe');
      const ins = await pool.query(
        `INSERT INTO group_messages (group_id, user_id, content, message_type, linked_task_id)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [groupId, user.id, content, messageType, task.id]
      );

      await pool.query('UPDATE groups SET updated_at = NOW() WHERE id = $1', [groupId]);

      const message = await loadMessageWithMeta(groupId, ins.rows[0].id);
      chatPing(groupId);

      const groupMeta = await pool.query('SELECT name FROM groups WHERE id = $1 LIMIT 1', [groupId]);
      const groupName = groupMeta.rows[0]?.name || 'Gruppe';
      await notifyGroupMembers(groupId, user.id, () => ({
        type: 'group_message',
        prefKey: 'group_message',
        title: `Neue Nachricht in ${groupName}`,
        body: content.slice(0, 120),
        tag: `group-msg-${groupId}-${message.id}`,
        url: '/groups',
        taskId: task.id,
      }));

      return res.status(201).json({ message });
    } catch (err) {
      console.error('Share task to chat error:', err);
      return res.status(500).json({ error: 'Fehler beim Teilen in den Chat' });
    }
  }

  // ============================================
  // POST /api/groups/:id/messages/:msgId/claim — Take responsibility
  // ============================================
  if (segments.length === 4 && segments[1] === 'messages' && segments[3] === 'claim' && req.method === 'POST') {
    try {
      const groupId = segments[0];
      const msgId = segments[2];
      const membership = await getMembership(groupId);
      if (!membership) return res.status(403).json({ error: 'Kein Zugriff' });

      // Plan-Gate: Chat nur in Team-Gruppen verfuegbar
      if (!(await assertChatAvailable(pool, res, groupId))) return;

      const role = String(req.body?.role || 'organizer').toLowerCase();
      const allowed = ['organizer', 'participant', 'watcher'];
      const finalRole = allowed.includes(role) ? role : 'organizer';

      const endedCheck = await pool.query(
        `SELECT (COALESCE(t.date + COALESCE(t.time_end, t.time, TIME '23:59'), NOW() + INTERVAL '100 years') < NOW()) as is_ended
         FROM group_messages m
         LEFT JOIN tasks t ON t.id = m.linked_task_id
         WHERE m.id = $1 AND m.group_id = $2 AND m.message_type = 'group_event'
         LIMIT 1`,
        [msgId, groupId]
      );
      if (endedCheck.rows.length === 0) return res.status(404).json({ error: 'Termin-Nachricht nicht gefunden' });
      if (endedCheck.rows[0].is_ended) {
        return res.status(400).json({ error: 'Termin ist bereits beendet' });
      }

      const updated = await pool.query(
        `UPDATE group_messages
         SET responsible_user_id = $1, responsible_role = $2
         WHERE id = $3 AND group_id = $4 AND message_type = 'group_event'
         RETURNING id`,
        [user.id, finalRole, msgId, groupId]
      );
      if (updated.rows.length === 0) return res.status(404).json({ error: 'Termin-Nachricht nicht gefunden' });

      const message = await loadMessageWithMeta(groupId, msgId);
      chatPing(groupId);
      return res.json({ message });
    } catch (err) {
      console.error('Claim event error:', err);
      return res.status(500).json({ error: 'Fehler beim Übernehmen' });
    }
  }

  // ============================================
  // POST /api/groups/:id/messages/:msgId/rsvp — RSVP toggle
  // ============================================
  if (segments.length === 4 && segments[1] === 'messages' && segments[3] === 'rsvp' && req.method === 'POST') {
    try {
      const groupId = segments[0];
      const msgId = segments[2];
      const membership = await getMembership(groupId);
      if (!membership) return res.status(403).json({ error: 'Kein Zugriff' });

      // Plan-Gate: Chat nur in Team-Gruppen verfuegbar
      if (!(await assertChatAvailable(pool, res, groupId))) return;

      const status = String(req.body?.status || 'yes').toLowerCase();
      const allowed = ['yes', 'maybe', 'no'];
      if (!allowed.includes(status)) return res.status(400).json({ error: 'Ungültiger RSVP-Status' });

      const msgCheck = await pool.query(
        `SELECT m.id,
                (COALESCE(t.date + COALESCE(t.time_end, t.time, TIME '23:59'), NOW() + INTERVAL '100 years') < NOW()) as is_ended
         FROM group_messages m
         LEFT JOIN tasks t ON t.id = m.linked_task_id
         WHERE m.id = $1 AND m.group_id = $2 AND m.message_type IN ('group_event', 'group_task_rsvp')
         LIMIT 1`,
        [msgId, groupId]
      );
      if (msgCheck.rows.length === 0) return res.status(404).json({ error: 'Abstimmungs-Nachricht nicht gefunden' });
      if (msgCheck.rows[0].is_ended) {
        return res.status(400).json({ error: 'Termin ist bereits beendet' });
      }

      await pool.query(
        `INSERT INTO group_event_rsvps (message_id, group_id, user_id, status)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (message_id, user_id)
         DO UPDATE SET status = EXCLUDED.status, updated_at = NOW()`,
        [msgId, groupId, user.id, status]
      );

      const message = await loadMessageWithMeta(groupId, msgId);
      return res.json({ message });
    } catch (err) {
      console.error('RSVP event error:', err);
      return res.status(500).json({ error: 'Fehler bei der Zusage' });
    }
  }

  // ============================================
  // POST /api/groups/:id/polls — Create a poll message
  // ============================================
  if (segments.length === 2 && segments[1] === 'polls' && req.method === 'POST') {
    try {
      const groupId = segments[0];
      const membership = await getMembership(groupId);
      if (!membership) return res.status(403).json({ error: 'Kein Zugriff' });

      // Plan-Gate: Chat nur in Team-Gruppen verfuegbar
      if (!(await assertChatAvailable(pool, res, groupId))) return;

      const { question, options } = req.body;
      if (!question || typeof question !== 'string' || !question.trim()) {
        return res.status(400).json({ error: 'Frage fehlt' });
      }
      if (!Array.isArray(options) || options.length < 2 || options.length > 6) {
        return res.status(400).json({ error: 'Bitte 2–6 Optionen angeben' });
      }
      const cleanOptions = options
        .map((o, i) => ({ id: String(i + 1), label: String(o).trim() }))
        .filter(o => o.label.length > 0);
      if (cleanOptions.length < 2) return res.status(400).json({ error: 'Mindestens 2 gültige Optionen erforderlich' });

      const result = await pool.query(
        `INSERT INTO group_messages (group_id, user_id, content, is_poll, poll_options)
         VALUES ($1, $2, $3, true, $4)
         RETURNING *`,
        [groupId, user.id, question.trim(), JSON.stringify(cleanOptions)]
      );
      chatPing(groupId);
      const sender = await pool.query('SELECT name, avatar_color, avatar_url FROM users WHERE id = $1', [user.id]);
      const s = sender.rows[0] || {};
      return res.status(201).json({
        message: {
          ...result.rows[0],
          sender_name: s.name,
          sender_color: s.avatar_color,
          sender_avatar: s.avatar_url,
          vote_data: {},
        },
      });
    } catch (err) {
      console.error('Create poll error:', err);
      return res.status(500).json({ error: 'Fehler beim Erstellen der Umfrage' });
    }
  }

  // ============================================
  // POST /api/groups/:id/polls/:msgId/vote — Toggle vote
  // ============================================
  if (segments.length === 4 && segments[1] === 'polls' && segments[3] === 'vote' && req.method === 'POST') {
    try {
      const groupId = segments[0];
      const msgId = segments[2];
      const membership = await getMembership(groupId);
      if (!membership) return res.status(403).json({ error: 'Kein Zugriff' });

      const { optionId } = req.body;
      if (!optionId) return res.status(400).json({ error: 'optionId fehlt' });

      // Toggle: if already voted, remove; else insert
      const existing = await pool.query(
        'SELECT id FROM group_poll_votes WHERE message_id = $1 AND user_id = $2 AND option_id = $3',
        [msgId, user.id, optionId]
      );
      if (existing.rows.length > 0) {
        await pool.query('DELETE FROM group_poll_votes WHERE id = $1', [existing.rows[0].id]);
      } else {
        await pool.query(
          'INSERT INTO group_poll_votes (message_id, group_id, user_id, option_id) VALUES ($1, $2, $3, $4)',
          [msgId, groupId, user.id, optionId]
        );
      }

      // Return updated vote counts
      const votes = await pool.query(
        `SELECT option_id, COUNT(*) as vote_count, BOOL_OR(user_id = $2) as user_voted
         FROM group_poll_votes WHERE message_id = $1 GROUP BY option_id`,
        [msgId, user.id]
      );
      const voteData = {};
      for (const row of votes.rows) {
        voteData[row.option_id] = { count: parseInt(row.vote_count, 10), user_voted: row.user_voted };
      }
      chatPing(groupId);
      return res.json({ vote_data: voteData });
    } catch (err) {
      console.error('Vote error:', err);
      return res.status(500).json({ error: 'Fehler beim Abstimmen' });
    }
  }

  // ============================================
  // POST /api/groups/:id/messages — Send a message
  // ============================================
  if (segments.length === 2 && segments[1] === 'messages' && req.method === 'POST') {
    try {
      const groupId = segments[0];
      const membership = await assertMemberCan(groupId, 'chat', 'Chat ist für Mitglieder in dieser Gruppe gesperrt');
      if (!membership) return;

      // Plan-Gate: Chat nur in Team-Gruppen verfuegbar
      if (!(await assertChatAvailable(pool, res, groupId))) return;

      const { content } = req.body;
      if (!content || !content.trim()) return res.status(400).json({ error: 'Nachricht darf nicht leer sein' });
      if (content.trim().length > 2000) return res.status(400).json({ error: 'Nachricht zu lang (max. 2000 Zeichen)' });

      const result = await pool.query(
        `INSERT INTO group_messages (group_id, user_id, content)
         VALUES ($1, $2, $3) RETURNING *`,
        [groupId, user.id, content.trim()]
      );
      const msg = result.rows[0];

      const senderResult = await pool.query(
        'SELECT name, avatar_color, avatar_url FROM users WHERE id = $1',
        [user.id]
      );
      const sender = senderResult.rows[0];

      await pool.query('UPDATE groups SET updated_at = NOW() WHERE id = $1', [groupId]);

      const groupMeta = await pool.query('SELECT name FROM groups WHERE id = $1 LIMIT 1', [groupId]);
      const groupName = groupMeta.rows[0]?.name || 'Gruppe';
      const preview = content.trim().slice(0, 120);

      // Realtime-Broadcast (fire-and-forget): erreicht aktive Chat-Listener
      // in ~50-150ms, deutlich schneller als postgres_changes (~500-1000ms).
      // Payload bewusst minimal (Broadcast umgeht RLS) - Clients laden Inhalt
      // ueber die normale REST-API nach.
      rtBroadcast(`rt-group-${groupId}`, 'new_message', {
        group_id: Number(groupId) || groupId,
        message_id: msg.id,
      }).catch((err) => console.error('rtBroadcast (message) failed:', err));

      // Push-Notifications nicht awaiten: Response sofort senden, Push laeuft
      // im Hintergrund. Reduziert wahrgenommene Chat-Latenz deutlich.
      notifyGroupMembers(groupId, user.id, () => ({
        type: 'group_message',
        prefKey: 'group_message',
        title: `Neue Nachricht in ${groupName}`,
        body: `${sender.name}: ${preview}`,
        tag: `group-msg-${groupId}-${msg.id}`,
        url: '/groups',
      })).catch((err) => console.error('notifyGroupMembers (message) failed:', err));

      return res.status(201).json({
        message: {
          ...msg,
          sender_name: sender.name,
          sender_color: sender.avatar_color,
          sender_avatar: sender.avatar_url,
        },
      });
    } catch (err) {
      console.error('Send message error:', err);
      return res.status(500).json({ error: 'Fehler beim Senden der Nachricht' });
    }
  }

  // ============================================
  // PATCH /api/groups/:id/messages/:msgId — Edit own message
  // ============================================
  if (segments.length === 3 && segments[1] === 'messages' && req.method === 'PATCH') {
    try {
      const groupId = segments[0];
      const msgId = segments[2];
      const membership = await getMembership(groupId);
      if (!membership) return res.status(403).json({ error: 'Kein Zugriff' });

      const { content } = req.body;
      if (!content || typeof content !== 'string' || content.trim().length === 0 || content.length > 2000) {
        return res.status(400).json({ error: 'Ungültiger Nachrichteninhalt' });
      }

      // Only the author can edit
      const result = await pool.query(
        `UPDATE group_messages
         SET content = $1, edited_at = NOW()
         WHERE id = $2 AND group_id = $3 AND user_id = $4
         RETURNING *`,
        [content.trim(), msgId, groupId, user.id]
      );

      if (result.rows.length === 0) return res.status(403).json({ error: 'Nachricht nicht gefunden oder kein Zugriff' });

      chatPing(groupId);
      return res.json({ message: result.rows[0] });
    } catch (err) {
      console.error('Edit message error:', err);
      return res.status(500).json({ error: 'Fehler beim Bearbeiten der Nachricht' });
    }
  }

  // ============================================
  // DELETE /api/groups/:id/messages/:msgId — Delete own message
  // ============================================
  if (segments.length === 3 && segments[1] === 'messages' && req.method === 'DELETE') {
    try {
      const groupId = segments[0];
      const msgId = segments[2];
      const membership = await getMembership(groupId);
      if (!membership) return res.status(403).json({ error: 'Kein Zugriff' });

      // Autor darf eigene Nachrichten löschen; Owner/Admin zusätzlich jede
      // Nachricht der Gruppe (Moderation gemeldeter Inhalte).
      const isModerator = membership.role === 'owner' || membership.role === 'admin';
      const result = isModerator
        ? await pool.query(
          `DELETE FROM group_messages WHERE id = $1 AND group_id = $2 RETURNING id, user_id`,
          [msgId, groupId]
        )
        : await pool.query(
          `DELETE FROM group_messages WHERE id = $1 AND group_id = $2 AND user_id = $3 RETURNING id, user_id`,
          [msgId, groupId, user.id]
        );

      if (result.rows.length === 0) return res.status(403).json({ error: 'Nachricht nicht gefunden oder kein Zugriff' });

      if (String(result.rows[0].user_id) !== String(user.id)) {
        resolveReportsForMessage(pool, msgId)
          .catch((err) => console.error('resolveReportsForMessage failed:', err));
      }
      // Andere Clients laden den Chat neu, damit die Nachricht überall verschwindet.
      chatPing(groupId);

      return res.json({ success: true });
    } catch (err) {
      console.error('Delete message error:', err);
      return res.status(500).json({ error: 'Fehler beim Löschen der Nachricht' });
    }
  }

  // ============================================
  // PATCH /api/groups/:id/messages/:msgId/pin — Pin/unpin message
  // ============================================
  if (segments.length === 4 && segments[1] === 'messages' && segments[3] === 'pin' && req.method === 'PATCH') {
    try {
      const groupId = segments[0];
      const msgId = segments[2];
      const membership = await getMembership(groupId);
      if (!membership) return res.status(403).json({ error: 'Kein Zugriff' });

      const { pinned } = req.body;

      const result = await pool.query(
        `UPDATE group_messages
         SET is_pinned = $1, pinned_at = $2, pinned_by = $3
         WHERE id = $4 AND group_id = $5
         RETURNING *`,
        [pinned, pinned ? new Date() : null, pinned ? user.id : null, msgId, groupId]
      );

      if (result.rows.length === 0) return res.status(404).json({ error: 'Nachricht nicht gefunden' });

      chatPing(groupId);
      return res.json({ message: result.rows[0] });
    } catch (err) {
      console.error('Pin message error:', err);
      return res.status(500).json({ error: 'Fehler beim Anpinnen' });
    }
  }

  // ============================================
  // GET /api/groups/:id/search-users?q=... — Admin: find users not in group
  // ============================================
  if (segments.length === 2 && segments[1] === 'search-users' && req.method === 'GET') {
    try {
      const groupId = segments[0];
      const membership = await getMembership(groupId);
      if (!membership || membership.role === 'member') {
        return res.status(403).json({ error: 'Nur Admins können Nutzer suchen' });
      }
      const q = String(req.query?.q || '').trim();
      if (!q) return res.json({ users: [] });

      const result = await pool.query(
        `SELECT u.id, u.name, u.avatar_color, u.avatar_url
         FROM users u
         WHERE (u.name ILIKE $1 OR u.email ILIKE $1)
           AND NOT EXISTS (
             SELECT 1 FROM group_members gm WHERE gm.group_id = $2 AND gm.user_id = u.id
           )
           AND u.id != $3
         ORDER BY u.name
         LIMIT 15`,
        [`%${q}%`, groupId, user.id]
      );
      return res.json({ users: result.rows });
    } catch (err) {
      console.error('Search users error:', err);
      return res.status(500).json({ error: 'Fehler bei der Nutzersuche' });
    }
  }

  // ============================================
  // POST /api/groups/:id/invite-user — Admin: invite user (pending acceptance)
  // ============================================
  if (segments.length === 2 && segments[1] === 'invite-user' && req.method === 'POST') {
    try {
      const groupId = segments[0];
      const membership = await assertMemberCan(groupId, 'invite', 'Nur Admins können Nutzer einladen');
      if (!membership) return;
      const { user_id: targetUserId } = req.body;
      if (!targetUserId) return res.status(400).json({ error: 'user_id erforderlich' });
      if (String(targetUserId) === String(user.id)) {
        return res.status(400).json({ error: 'Du kannst dich nicht selbst einladen' });
      }

      const userCheck = await pool.query('SELECT id, name FROM users WHERE id = $1', [targetUserId]);
      if (!userCheck.rows[0]) return res.status(404).json({ error: 'Nutzer nicht gefunden' });

      // Bereits Mitglied? -> Idempotent OK
      const alreadyMember = await pool.query(
        'SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2',
        [groupId, targetUserId]
      );
      if (alreadyMember.rows[0]) {
        return res.json({ success: true, status: 'already_member' });
      }

      // Einladung als pending Request mit status='invited' anlegen.
      // Bei vorhandenem rejected/accepted Eintrag wird wieder auf invited gesetzt.
      await pool.query(
        `INSERT INTO group_join_requests (group_id, user_id, status, invited_by, message)
         VALUES ($1, $2, 'invited', $3, '')
         ON CONFLICT (group_id, user_id)
         DO UPDATE SET status = 'invited', invited_by = EXCLUDED.invited_by, updated_at = NOW()`,
        [groupId, targetUserId, user.id]
      );

      const grpInfo = await pool.query('SELECT name FROM groups WHERE id = $1', [groupId]);
      await sendPushToUser(targetUserId, {
        title: 'Gruppen-Einladung',
        body: `Du wurdest zur Gruppe "${grpInfo.rows[0]?.name || ''}" eingeladen.`,
        tag: `group-invite-${groupId}`,
        url: `/groups`,
      }, 'group_invite', null, groupId).catch(() => null);

      return res.json({ success: true, status: 'invited' });
    } catch (err) {
      console.error('Invite user error:', err);
      return res.status(500).json({ error: 'Fehler beim Einladen' });
    }
  }

  // ============================================
  // POST /api/groups/:id/invitations/accept — invitee accepts
  // POST /api/groups/:id/invitations/reject — invitee rejects
  // ============================================
  if (
    segments.length === 3 &&
    segments[1] === 'invitations' &&
    (segments[2] === 'accept' || segments[2] === 'reject') &&
    req.method === 'POST'
  ) {
    try {
      const groupId = segments[0];
      const action = segments[2];

      const invRes = await pool.query(
        `SELECT id FROM group_join_requests
          WHERE group_id = $1 AND user_id = $2 AND status = 'invited'`,
        [groupId, user.id]
      );
      if (!invRes.rows[0]) {
        return res.status(404).json({ error: 'Keine offene Einladung gefunden' });
      }

      if (action === 'accept') {
        await pool.query(
          `UPDATE group_join_requests
             SET status = 'accepted', updated_at = NOW()
           WHERE id = $1`,
          [invRes.rows[0].id]
        );
        await pool.query(
          `INSERT INTO group_members (group_id, user_id, role)
           VALUES ($1, $2, 'member')
           ON CONFLICT (group_id, user_id) DO NOTHING`,
          [groupId, user.id]
        );
        await onUserJoinedGroup(user.id, groupId);
        return res.json({ success: true, status: 'accepted' });
      }

      // reject
      await pool.query(
        `UPDATE group_join_requests
           SET status = 'rejected', updated_at = NOW()
         WHERE id = $1`,
        [invRes.rows[0].id]
      );
      return res.json({ success: true, status: 'rejected' });
    } catch (err) {
      console.error('Invitation action error:', err);
      return res.status(500).json({ error: 'Fehler beim Bearbeiten der Einladung' });
    }
  }

  // ============================================
  // POST /api/groups/:id/join-request — User: send join request
  // ============================================
  if (segments.length === 2 && segments[1] === 'join-request' && req.method === 'POST') {
    try {
      const groupId = segments[0];

      // Group must be public OR have join requests enabled
      const grpCheck = await pool.query(
        'SELECT id, name, is_public FROM groups WHERE id = $1',
        [groupId]
      );
      if (!grpCheck.rows[0]) return res.status(404).json({ error: 'Gruppe nicht gefunden' });
      if (!grpCheck.rows[0].is_public) {
        return res.status(403).json({ error: 'Diese Gruppe nimmt keine Anfragen entgegen' });
      }

      // Not already a member
      const alreadyMember = await pool.query(
        'SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2',
        [groupId, user.id]
      );
      if (alreadyMember.rows.length > 0) {
        return res.status(400).json({ error: 'Du bist bereits Mitglied dieser Gruppe' });
      }

      const { message = '' } = req.body;
      await pool.query(
        `INSERT INTO group_join_requests (group_id, user_id, status, message)
         VALUES ($1, $2, 'pending', $3)
         ON CONFLICT (group_id, user_id)
         DO UPDATE SET status = 'pending', message = EXCLUDED.message, updated_at = NOW()`,
        [groupId, user.id, String(message).substring(0, 300)]
      );

      // Notify admins/owner
      const admins = await pool.query(
        `SELECT user_id FROM group_members WHERE group_id = $1 AND role IN ('owner','admin')`,
        [groupId]
      );
      const senderInfo = await pool.query('SELECT name FROM users WHERE id = $1', [user.id]);
      const senderName = senderInfo.rows[0]?.name || 'Jemand';
      for (const admin of admins.rows) {
        await sendPushToUser(admin.user_id, {
          title: 'Neue Beitrittsanfrage',
          body: `${senderName} möchte der Gruppe "${grpCheck.rows[0].name}" beitreten.`,
          tag: `join-req-${groupId}-${user.id}`,
          url: `/groups?group=${groupId}`,
        }, 'group_join_request', null, groupId).catch(() => null);
      }

      return res.json({ success: true });
    } catch (err) {
      console.error('Join request error:', err);
      return res.status(500).json({ error: 'Fehler beim Senden der Anfrage' });
    }
  }

  // ============================================
  // GET /api/groups/:id/join-requests — Admin: list pending requests
  // ============================================
  if (segments.length === 2 && segments[1] === 'join-requests' && req.method === 'GET') {
    try {
      const groupId = segments[0];
      const membership = await getMembership(groupId);
      if (!membership || membership.role === 'member') {
        return res.status(403).json({ error: 'Nur Admins können Anfragen sehen' });
      }
      const result = await pool.query(
        `SELECT gjr.id, gjr.user_id, gjr.status, gjr.message, gjr.created_at,
                u.name as user_name, u.avatar_color as user_color, u.avatar_url as user_avatar_url
         FROM group_join_requests gjr
         JOIN users u ON u.id = gjr.user_id
         WHERE gjr.group_id = $1 AND gjr.status = 'pending'
         ORDER BY gjr.created_at ASC`,
        [groupId]
      );
      return res.json({ requests: result.rows });
    } catch (err) {
      console.error('Get join requests error:', err);
      return res.status(500).json({ error: 'Fehler beim Laden der Anfragen' });
    }
  }

  // ============================================
  // PATCH /api/groups/:id/join-requests/:requestId — Admin: accept or reject
  // ============================================
  if (segments.length === 3 && segments[1] === 'join-requests' && req.method === 'PATCH') {
    try {
      const groupId = segments[0];
      const requestId = segments[2];
      const membership = await getMembership(groupId);
      if (!membership || membership.role === 'member') {
        return res.status(403).json({ error: 'Nur Admins können Anfragen bearbeiten' });
      }
      const { action } = req.body;
      if (!['accept', 'reject'].includes(action)) {
        return res.status(400).json({ error: 'action muss accept oder reject sein' });
      }

      const reqRow = await pool.query(
        `SELECT gjr.*, u.name as user_name
         FROM group_join_requests gjr JOIN users u ON u.id = gjr.user_id
         WHERE gjr.id = $1 AND gjr.group_id = $2`,
        [requestId, groupId]
      );
      if (!reqRow.rows[0]) return res.status(404).json({ error: 'Anfrage nicht gefunden' });
      const req_ = reqRow.rows[0];

      const newStatus = action === 'accept' ? 'accepted' : 'rejected';
      await pool.query(
        `UPDATE group_join_requests SET status = $1, updated_at = NOW() WHERE id = $2`,
        [newStatus, requestId]
      );

      if (action === 'accept') {
        await pool.query(
          `INSERT INTO group_members (group_id, user_id, role) VALUES ($1, $2, 'member')
           ON CONFLICT (group_id, user_id) DO NOTHING`,
          [groupId, req_.user_id]
        );
        await onUserJoinedGroup(req_.user_id, groupId);
        const grpInfo = await pool.query('SELECT name FROM groups WHERE id = $1', [groupId]);
        await sendPushToUser(req_.user_id, {
          title: 'Beitrittsanfrage angenommen',
          body: `Du bist jetzt Mitglied der Gruppe "${grpInfo.rows[0]?.name || ''}".`,
          tag: `join-accepted-${groupId}`,
          url: `/groups?group=${groupId}`,
        }, 'group_join_accepted', null, groupId).catch(() => null);
      } else {
        const grpInfo = await pool.query('SELECT name FROM groups WHERE id = $1', [groupId]);
        await sendPushToUser(req_.user_id, {
          title: 'Beitrittsanfrage abgelehnt',
          body: `Deine Anfrage für die Gruppe "${grpInfo.rows[0]?.name || ''}" wurde abgelehnt.`,
          tag: `join-rejected-${groupId}`,
          url: '/groups',
        }, 'group_join_rejected', null, groupId).catch(() => null);
      }

      return res.json({ success: true, action });
    } catch (err) {
      console.error('Handle join request error:', err);
      return res.status(500).json({ error: 'Fehler beim Bearbeiten der Anfrage' });
    }
  }

  return res.status(404).json({ error: 'Route nicht gefunden' });
};

// Named exports fuer andere API-Module (tasks.js, notes.js etc.). Werden NACH
// der module.exports = handler Zuweisung angehaengt, damit nichts ueberschrieben
// wird. So koennen andere Module via require('./groups').getGroupMemberPerms
// auf die Permission-Logik zugreifen.
module.exports.getGroupMemberPerms = getGroupMemberPerms;
module.exports.getGroupCustomRoles = getGroupCustomRoles;
module.exports.getEffectivePerms = getEffectivePerms;
module.exports.DEFAULT_MEMBER_PERMS = DEFAULT_MEMBER_PERMS;
