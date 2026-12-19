const webpush = require('web-push');
const { getPool } = require('./db');
const { isApnsConfigured, sendApnsNotifications } = require('./apns');
const { ensureNotificationRefColumn } = require('./notificationRef');
const { isGroupMutedForUser } = require('./groupMute');

// VAPID keys aus Environment Variables
const VAPID_PUBLIC = process.env.VAPID_PUBLIC_KEY;
const VAPID_PRIVATE = process.env.VAPID_PRIVATE_KEY;
let VAPID_EMAIL = process.env.VAPID_EMAIL || 'mailto:admin@beequ.app';

// Sicherstellen dass mailto: Prefix vorhanden ist
if (VAPID_EMAIL && !VAPID_EMAIL.startsWith('mailto:') && !VAPID_EMAIL.startsWith('https://')) {
  VAPID_EMAIL = `mailto:${VAPID_EMAIL}`;
}

if (VAPID_PUBLIC && VAPID_PRIVATE) {
  try {
    webpush.setVapidDetails(VAPID_EMAIL, VAPID_PUBLIC, VAPID_PRIVATE);
  } catch (err) {
    console.error('VAPID setup error:', err.message);
  }
}

/**
 * Send push notification to a specific user
 * @param {string} userId
 * @param {object} payload - { title, body, icon?, url?, tag? }
 * @param {string} type - notification type for logging
 * @param {string|null} taskId - optional related task
 * @param {string|null} groupId - optional related group
 */
// Schalter aus den Benachrichtigungs-Einstellungen (users.notification_prefs).
// Aufrufer uebergeben einen davon als 6. Argument, z. B. 'team_task'.
const HIGH_URGENCY_TYPES = new Set(['focus_timer', 'reminder', 'reminder_seen']);

const PREF_KEYS = new Set(['reminder', 'daily_tasks', 'engagement', 'team_task', 'group_message']);

// Ziel beim Antippen einer Mitteilung – immer dorthin, worum es geht.
// Gilt fuer Web-Push (Service Worker) und iOS gleich; die Glocke in der App
// nutzt dieselbe Zuordnung (frontend NotificationBell getTarget).
function withAppPrefix(url) {
  if (typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//')) return '/app';
  if (url === '/') return '/app';
  if (url === '/app' || url.startsWith('/app/') || url.startsWith('/app?')) return url;
  return `/app${url}`;
}

function resolveNotificationUrl(type, payloadUrl, taskId, groupId, refId) {
  const g = groupId != null && groupId !== '' ? encodeURIComponent(String(groupId)) : null;
  const t = taskId != null && taskId !== '' ? encodeURIComponent(String(taskId)) : null;
  switch (type) {
    case 'content_report':
      if (g) return `/app/chat?group=${g}${refId != null ? `&msg=${encodeURIComponent(String(refId))}` : ''}`;
      break;
    case 'group_message':
      if (g) return `/app/chat?group=${g}`;
      return '/app/chat';
    case 'group_invite':
      return '/app/groups?invites=1';
    case 'group_removed':
    case 'group_join_rejected':
      return '/app/groups?invites=1';
    case 'group_join_request':
      if (g) return `/app/groups?group=${g}&tab=members`;
      return '/app/groups';
    case 'group_join_accepted':
      if (g) return `/app/groups?group=${g}`;
      return '/app/groups';
    case 'team_task':
    case 'team_task_created':
    case 'task_completed':
    case 'task_comment':
    case 'reminder':
    case 'reminder_created':
      if (t) return `/app/calendar?task=${t}`;
      if (g) return `/app/groups?group=${g}`;
      break;
    case 'note_mention':
      if (refId != null) return `/app/notes?openNote=${encodeURIComponent(String(refId))}`;
      return '/app/notes';
    case 'plan_expiry':
      return '/app/pricing';
    default:
      break;
  }
  return withAppPrefix(payloadUrl);
}

async function isPrefEnabled(pool, userId, prefKey) {
  try {
    const { rows } = await pool.query('SELECT notification_prefs FROM users WHERE id = $1', [userId]);
    let prefs = rows[0]?.notification_prefs || {};
    if (typeof prefs === 'string') {
      try { prefs = JSON.parse(prefs); } catch { prefs = {}; }
    }
    return prefs[prefKey] !== false;
  } catch (err) {
    console.error('[pushService] pref lookup failed:', err.message);
    return true;
  }
}

/**
 * @param {string|null} refIdOrPrefKey - entweder eine Referenz-ID (z. B. die
 *   gemeldete Chat-Nachricht) oder ein Einstellungs-Schalter aus PREF_KEYS.
 *   Ist der Schalter beim Nutzer aus, wird nichts gesendet und nichts geloggt.
 */
async function sendPushToUser(userId, payload, type, taskId = null, groupId = null, refIdOrPrefKey = null) {
  const pool = getPool();

  let refId = refIdOrPrefKey;
  if (typeof refIdOrPrefKey === 'string' && PREF_KEYS.has(refIdOrPrefKey)) {
    refId = null;
    if (!(await isPrefEnabled(pool, userId, refIdOrPrefKey))) {
      console.log(`[pushService] pref '${refIdOrPrefKey}' disabled for user ${userId} — skipping ${type}`);
      return 0;
    }
  }

  // ─── STEP 1: ALWAYS log to notification_log FIRST ───────────────────────
  // This guarantees the in-app notification bell always shows entries,
  // even if the user has no push subscriptions or push delivery fails.
  try {
    if (refId != null) {
      await ensureNotificationRefColumn(pool);
      await pool.query(
        'INSERT INTO notification_log (user_id, type, task_id, group_id, title, body, ref_id) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [userId, type, taskId || null, groupId || null, payload.title, payload.body, String(refId)]
      );
    } else {
      await pool.query(
        'INSERT INTO notification_log (user_id, type, task_id, group_id, title, body) VALUES ($1, $2, $3, $4, $5, $6)',
        [userId, type, taskId || null, groupId || null, payload.title, payload.body]
      );
    }
  } catch (logErr) {
    console.error('[pushService] notification_log insert failed:', logErr.message);
  }

  // ─── STEP 2: Try push delivery ───────────────────────────────────────────
  // Gruppe vom Nutzer stummgeschaltet: nur in der Glocke, kein Push.
  if (groupId != null && (await isGroupMutedForUser(pool, groupId, userId, type))) {
    console.log(`[pushService] group ${groupId} muted for user ${userId} — no push for ${type}`);
    return 0;
  }

  let subs = [];
  try {
    const result = await pool.query(
      'SELECT * FROM push_subscriptions WHERE user_id = $1',
      [userId]
    );
    subs = result.rows;
  } catch (err) {
    console.error('[pushService] Failed to fetch subscriptions:', err.message);
  }

  let iosSubs = [];
  try {
    const result = await pool.query(
      `SELECT id, token FROM mobile_push_subscriptions
       WHERE user_id = $1 AND platform = 'ios'`,
      [userId]
    );
    iosSubs = result.rows;
  } catch (err) {
    console.error('[pushService] Failed to fetch iOS subscriptions:', err.message);
  }

  if (subs.length === 0 && iosSubs.length === 0) {
    console.log(`[pushService] No push subscriptions for user ${userId}, logged only`);
    return 0;
  }

  const targetUrl = resolveNotificationUrl(type, payload.url, taskId, groupId, refId);
  payload = { ...payload, url: targetUrl };

  const notifPayload = JSON.stringify({
    title: payload.title,
    body: payload.body,
    icon: payload.icon || '/icons/icon-192.png',
    url: targetUrl,
    tag: payload.tag || `${type}-${Date.now()}`,
  });

  let sent = 0;
  for (const sub of subs) {
    const pushSub = {
      endpoint: sub.endpoint,
      keys: { p256dh: sub.keys_p256dh, auth: sub.keys_auth },
    };
    try {
      // Zeitkritische Typen mit hoher Dringlichkeit, sonst stellen Browser
      // (v. a. Android im Energiesparmodus) sie u. U. stark verzoegert zu.
      const pushOptions = HIGH_URGENCY_TYPES.has(type)
        ? { urgency: 'high', TTL: 60 * 60 }
        : { urgency: 'normal', TTL: 24 * 60 * 60 };
      await webpush.sendNotification(pushSub, notifPayload, pushOptions);
      sent++;
      console.log(`[pushService] Push sent to subscription ${sub.id} for user ${userId}`);
    } catch (err) {
      console.error(`[pushService] Push failed for sub ${sub.id}:`, err.statusCode, err.message);
      if (err.statusCode === 404 || err.statusCode === 410) {
        // Subscription expired/invalid – remove it
        await pool.query('DELETE FROM push_subscriptions WHERE id = $1', [sub.id]).catch(() => {});
        console.log(`[pushService] Removed expired subscription ${sub.id}`);
      }
    }
  }

  if (iosSubs.length > 0) {
    if (!isApnsConfigured()) {
      console.warn('[pushService] APNs is not configured; iOS pushes were not sent');
    } else {
      try {
        const results = await sendApnsNotifications(iosSubs, payload);
        for (let index = 0; index < results.length; index++) {
          const result = results[index];
          const subscription = iosSubs[index];
          if (result.ok) {
            sent++;
          } else {
            console.error(
              `[pushService] APNs push failed for subscription ${subscription.id}:`,
              result.status || result.reason || result.error
            );
            if (result.status === 410 || result.reason === 'Unregistered') {
              await pool.query(
                'DELETE FROM mobile_push_subscriptions WHERE id = $1',
                [subscription.id]
              ).catch((err) => {
                console.error('[pushService] Failed to remove expired iOS subscription:', err.message);
              });
            }
          }
        }
      } catch (err) {
        console.error('[pushService] APNs delivery failed:', err.message);
      }
    }
  }

  console.log(
    `[pushService] Sent ${sent}/${subs.length + iosSubs.length} pushes for user ${userId}, type=${type}`
  );
  return sent;
}

/**
 * Check if a notification of given type was sent to user today
 */
async function wasSentToday(userId, type) {
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT 1 FROM notification_log
     WHERE user_id = $1 AND type = $2
     AND sent_at >= CURRENT_DATE AND sent_at < CURRENT_DATE + INTERVAL '1 day'
     LIMIT 1`,
    [userId, type]
  );
  return rows.length > 0;
}

/**
 * Check if a specific task reminder was already sent
 */
async function wasTaskReminderSent(userId, taskId) {
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT 1 FROM notification_log
     WHERE user_id = $1 AND task_id = $2 AND type = 'reminder'
     LIMIT 1`,
    [userId, taskId]
  );
  return rows.length > 0;
}

async function wasTaskTypeSent(userId, taskId, type) {
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT 1 FROM notification_log
     WHERE user_id = $1 AND task_id = $2 AND type = $3
     LIMIT 1`,
    [userId, taskId, type]
  );
  return rows.length > 0;
}

module.exports = {
  isApnsConfigured,
  sendPushToUser,
  wasSentToday,
  wasTaskReminderSent,
  wasTaskTypeSent,
};

