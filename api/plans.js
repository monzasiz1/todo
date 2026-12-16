/**
 * api/plans.js
 *
 * GET  /api/plans        – public: list all plans
 * GET  /api/plans/me     – auth: current user's plan
 * POST /api/plans/upgrade – auth: reject direct paid-plan changes; allow free only
 *   body: { plan: 'pro' | 'team' | 'free' }
 */

const { getPool } = require('./_lib/db');
const { verifyToken, cors } = require('./_lib/auth');
const { getAiUsage } = require('./_lib/plans');
const { ensureSchemaOnce } = require('./_lib/schemaOnce');

// Frueher lief dieses ALTER TABLE users bei JEDEM /plans/me — das holt sich
// einen exklusiven Lock auf die users-Tabelle. Jetzt einmal pro Datenbank.
let subscriptionSourceReady = false;
async function ensureSubscriptionSourceColumn(pool) {
  if (subscriptionSourceReady) return;
  await ensureSchemaOnce(pool, 'users.subscription_source.v1', () =>
    pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS subscription_source TEXT`)
  );
  subscriptionSourceReady = true;
}

const VALID_PLANS = ['free', 'pro', 'team'];

const PLAN_DEFS = {
  free:  { id: 'free',  label: 'Free',  price: 0,    priceLabel: 'Kostenlos' },
  pro:   { id: 'pro',   label: 'Pro',   price: 2.99, priceLabel: '2,99 €/Monat' },
  team:  { id: 'team',  label: 'Team',  price: 9.99, priceLabel: '9,99 €/Monat' },
};

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();

  const subPath = req.query.__path || '';
  const segments = subPath.split('/').filter(Boolean);
  const action = segments[0] || '';

  // ── GET /api/plans  (public list) ─────────────────────────────
  if (req.method === 'GET' && !action) {
    return res.json({ plans: Object.values(PLAN_DEFS) });
  }

  // ── GET /api/plans/me ─────────────────────────────────────────
  if (req.method === 'GET' && action === 'me') {
    const user = verifyToken(req);
    if (!user) return res.status(401).json({ error: 'Nicht autorisiert' });

    const pool = getPool();
    await ensureSubscriptionSourceColumn(pool);
    const result = await pool.query(
      'SELECT plan, plan_expires_at, subscription_source FROM users WHERE id = $1',
      [user.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Nutzer nicht gefunden' });

    const row = result.rows[0];
    const planId = row.plan ?? 'free';
    let aiUsage = null;
    try {
      aiUsage = await getAiUsage(pool, user.id, planId);
    } catch { /* usage best-effort */ }
    return res.json({
      plan: planId,
      expires_at: row.plan_expires_at ?? null,
      subscription_source: row.subscription_source ?? null,
      ai_usage: aiUsage, // { used, limit, period, remaining }
    });
  }

  // ── POST /api/plans/upgrade ────────────────────────────────────────────
  // Purchases and cancellations must be handled by their original provider.
  if (req.method === 'POST' && action === 'upgrade') {
    const user = verifyToken(req);
    if (!user) return res.status(401).json({ error: 'Nicht autorisiert' });

    const { plan } = req.body ?? {};
    if (!plan || !VALID_PLANS.includes(plan)) {
      return res.status(400).json({ error: 'Ungültiger Plan' });
    }

    if (plan !== 'free') {
      return res.status(402).json({
        error: 'Bezahlte Pläne müssen über den Zahlungsanbieter des jeweiligen Kanals abgeschlossen werden.',
        checkout: '/api/billing/checkout',
      });
    }

    const pool = getPool();
    await ensureSubscriptionSourceColumn(pool);
    const current = await pool.query(
      'SELECT plan, subscription_source FROM users WHERE id = $1',
      [user.id]
    );
    const currentPlan = current.rows[0]?.plan;
    const source = current.rows[0]?.subscription_source;
    if (currentPlan === 'pro' || currentPlan === 'team') {
      if (source === 'apple') {
        return res.status(409).json({
          error: 'Dein Abo wird über Apple verwaltet. Bitte kündige es in deinen Apple-Aboeinstellungen.',
          code: 'apple_subscription_exists',
        });
      }
      return res.status(409).json({
        error: 'Ein bezahlter Plan kann nicht direkt beendet werden. Bitte verwalte ihn über den ursprünglichen Zahlungsanbieter.',
        code: 'subscription_exists',
      });
    }
    await pool.query(
      `UPDATE users
         SET plan = 'free',
             plan_interval = NULL,
             plan_expires_at = NULL,
             plan_updated_at = NOW()
       WHERE id = $1`,
      [user.id]
    );

    return res.json({ ok: true, plan: 'free', expires_at: null });
  }

  return res.status(404).json({ error: 'Nicht gefunden' });
};
