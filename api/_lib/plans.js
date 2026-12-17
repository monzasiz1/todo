// api/_lib/plans.js
const { ensureSchemaOnce } = require('./schemaOnce');
// ── Server-side plan enforcement ─────────────────────────────────────
// Authoritative mirror of frontend/src/lib/plans.js. The frontend gating
// is only UX — these checks are the ones that actually protect paid
// features against direct API calls. KEEP IN SYNC with the frontend file.

const PLANS = {
  free: {
    id: 'free',
    limits: { tasks: 30, categories: 2, groups: 1, groupMembers: 3, aiCalls: 5, notes: 10, budgetEntries: 20 },
    features: {
      ai: true, groups: true, teamChat: false, groupAdmin: false,
      recurringTasks: false, calendarSync: false, attachments: false,
      statistics: false, prioritySupport: false, guestAccess: false,
    },
  },
  pro: {
    id: 'pro',
    limits: { tasks: Infinity, categories: Infinity, groups: 2, groupMembers: 5, aiCalls: 200, notes: Infinity, budgetEntries: Infinity },
    features: {
      ai: true, groups: true, teamChat: false, groupAdmin: false,
      recurringTasks: true, calendarSync: true, attachments: true,
      statistics: true, prioritySupport: false, guestAccess: true,
    },
  },
  team: {
    id: 'team',
    limits: { tasks: Infinity, categories: Infinity, groups: Infinity, groupMembers: Infinity, aiCalls: 1000, notes: Infinity, budgetEntries: Infinity },
    features: {
      ai: true, groups: true, teamChat: true, groupAdmin: true,
      recurringTasks: true, calendarSync: true, attachments: true,
      statistics: true, prioritySupport: true, guestAccess: true,
    },
  },
};

function getPlan(planId) {
  return PLANS[planId] || PLANS.free;
}

function canUseFeature(planId, featureKey) {
  return getPlan(planId).features[featureKey] === true;
}

function getLimit(planId, limitKey) {
  const limit = getPlan(planId).limits[limitKey];
  return limit === undefined ? 0 : limit;
}

// Liest den effektiven Plan eines Users aus der DB. Abgelaufene bezahlte
// Plaene (plan_expires_at in der Vergangenheit) zaehlen wieder als 'free' —
// aber erst nach einer Karenzzeit (PLAN_EXPIRY_GRACE_MS).
//
// Warum die Karenzzeit:
//   plan_expires_at wird ausschliesslich vom Stripe-Webhook auf
//   subscription.current_period_end gesetzt. Zwischen dem Ablauf des
//   Abrechnungszeitraums und dem Eintreffen des Verlaengerungs-Webhooks
//   (invoice.paid) liegt ein Fenster, in dem ein AKTIV zahlender Nutzer
//   sonst faelschlich als 'free' behandelt und z.B. an wiederkehrenden
//   Aufgaben gehindert wird. Bei einer wirklich gescheiterten Zahlung
//   setzt der Webhook plan ohnehin selbst auf 'free' (Status != active),
//   d.h. die Karenz schwaecht die Durchsetzung nicht aus, sie verhindert
//   nur Fehlalarme bei verspaeteten/ausgebliebenen Renewal-Webhooks.
const PLAN_EXPIRY_GRACE_MS = 3 * 24 * 60 * 60 * 1000; // 3 Tage

// ── Plan-Spalten (lazy, idempotent) ──────────────────────────────────
//   plan_comp                 – "comped"/manuell vergebener Plan. Laeuft NIE
//                               ab (Stripe-Ablauf wird ignoriert), wird nicht
//                               an Ablauf-Erinnerungen erinnert. Fuer Test-/
//                               Freundschafts-/VIP-Accounts. Per SQL setzen:
//                                 UPDATE users SET plan='team', plan_comp=TRUE,
//                                   plan_expires_at=NULL WHERE email='...';
//   plan_cancel_at_period_end – aus Stripe gespiegelt; true = Abo endet zum
//                               Periodenende (keine Auto-Verlaengerung) ->
//                               nur dann vor Ablauf erinnern.
let planColsEnsured = false;
async function ensurePlanColumns(pool) {
  if (planColsEnsured) return;
  await ensureSchemaOnce(pool, 'plans.users_plan_cols.v1', async () => {
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_comp BOOLEAN NOT NULL DEFAULT FALSE`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE`);
  });
  planColsEnsured = true;
}

async function getUserPlan(pool, userId) {
  try {
    await ensurePlanColumns(pool);
    const { rows } = await pool.query(
      'SELECT plan, plan_expires_at, plan_comp FROM users WHERE id = $1',
      [userId]
    );
    if (!rows.length) return 'free';
    const planId = rows[0].plan || 'free';
    // Comped/manuell vergebene Plaene laufen nie ab.
    if (planId !== 'free' && !rows[0].plan_comp && rows[0].plan_expires_at) {
      const exp = new Date(rows[0].plan_expires_at);
      if (!isNaN(exp.getTime()) && exp.getTime() + PLAN_EXPIRY_GRACE_MS < Date.now()) {
        return 'free';
      }
    }
    return PLANS[planId] ? planId : 'free';
  } catch {
    // Im Zweifel restriktiv: free.
    return 'free';
  }
}

// Standard-402-Antwort fuer gesperrte Features/Limits.
function paymentRequired(res, { feature, recommendPlan = 'pro', message }) {
  return res.status(402).json({
    error: message || 'Dieses Feature ist in deinem Plan nicht enthalten.',
    upgrade_required: true,
    feature: feature || null,
    recommend_plan: recommendPlan,
  });
}

// ── KI-Nutzungszaehler (monatlich) ───────────────────────────────────
let aiColsEnsured = false;
async function ensureAiUsageColumns(pool) {
  if (aiColsEnsured) return;
  await ensureSchemaOnce(pool, 'plans.users_ai_cols.v1', async () => {
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS ai_calls_used INTEGER NOT NULL DEFAULT 0`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS ai_calls_period VARCHAR(7)`);
  });
  aiColsEnsured = true;
}

function currentPeriod() {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

// Versucht atomar einen KI-Call zu "verbrauchen".
// Reset bei Monatswechsel ist in das UPDATE eingebaut.
// Rueckgabe: { ok, used, limit, period }
async function consumeAiCall(pool, userId, planId) {
  await ensureAiUsageColumns(pool);
  const limit = getLimit(planId, 'aiCalls');
  const period = currentPeriod();
  // Increment + Reset in einem atomaren Statement. Die WHERE-Klausel
  // laesst das Update nur durch, solange im aktuellen Monat noch Budget
  // frei ist (oder der Monat gewechselt hat -> Reset auf 1).
  const { rows } = await pool.query(
    `UPDATE users
        SET ai_calls_used = CASE WHEN ai_calls_period = $2 THEN ai_calls_used + 1 ELSE 1 END,
            ai_calls_period = $2
      WHERE id = $1
        AND (ai_calls_period IS DISTINCT FROM $2 OR ai_calls_used < $3)
      RETURNING ai_calls_used`,
    [userId, period, limit]
  );
  if (!rows.length) {
    return { ok: false, used: limit, limit, period };
  }
  return { ok: true, used: rows[0].ai_calls_used, limit, period };
}

// Liest die aktuelle KI-Nutzung ohne zu verbrauchen.
async function getAiUsage(pool, userId, planId) {
  await ensureAiUsageColumns(pool);
  const limit = getLimit(planId, 'aiCalls');
  const period = currentPeriod();
  const { rows } = await pool.query(
    'SELECT ai_calls_used, ai_calls_period FROM users WHERE id = $1',
    [userId]
  );
  const row = rows[0] || {};
  const used = row.ai_calls_period === period ? (row.ai_calls_used || 0) : 0;
  return { used, limit, period, remaining: Math.max(0, limit - used) };
}

module.exports = {
  PLANS,
  getPlan,
  canUseFeature,
  getLimit,
  getUserPlan,
  ensurePlanColumns,
  paymentRequired,
  ensureAiUsageColumns,
  consumeAiCall,
  getAiUsage,
};
