/**
 * api/billing.js
 *
 * Stripe-Abrechnung fuer BeeQu-Abos.
 *
 *   POST /api/billing/checkout   – auth: erstellt Stripe Checkout Session
 *                                  body: { plan: 'pro'|'team', interval: 'month'|'year' }
 *                                  resp: { url }
 *
 *   POST /api/billing/portal     – auth: Customer-Portal-URL
 *                                  resp: { url }
 *
 *   POST /api/billing/webhook    – public, Stripe-signiert
 *                                  Events: checkout.session.completed,
 *                                          customer.subscription.updated,
 *                                          customer.subscription.deleted,
 *                                          invoice.paid
 *
 *   GET  /api/billing/session?id=... – auth: Status eines abgeschlossenen
 *                                            Checkouts (fuer Success-Page)
 *
 * Benoetigte Env-Variablen:
 *   STRIPE_SECRET_KEY
 *   STRIPE_WEBHOOK_SECRET
 *   STRIPE_PRICE_PRO_MONTH
 *   STRIPE_PRICE_PRO_YEAR
 *   STRIPE_PRICE_TEAM_MONTH
 *   STRIPE_PRICE_TEAM_YEAR
 *   APP_BASE_URL            (z.B. https://beequ.de)
 */

const { getPool } = require('./_lib/db');
const { ensureSchemaOnce } = require('./_lib/schemaOnce');
const { verifyToken, cors } = require('./_lib/auth');
const crypto = require('crypto');

// Lazily konstruieren, damit Builds ohne ENV-Variablen nicht crashen.
let stripeClient = null;
function getStripe() {
  if (stripeClient) return stripeClient;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error('STRIPE_SECRET_KEY ist nicht gesetzt');
  // eslint-disable-next-line global-require
  const Stripe = require('stripe');
  stripeClient = new Stripe(key, { apiVersion: '2024-12-18.acacia' });
  return stripeClient;
}

const VALID_PLANS = ['pro', 'team'];
const VALID_INTERVALS = ['month', 'year'];

function priceIdFor(plan, interval) {
  const map = {
    pro_month:  process.env.STRIPE_PRICE_PRO_MONTH,
    pro_year:   process.env.STRIPE_PRICE_PRO_YEAR,
    team_month: process.env.STRIPE_PRICE_TEAM_MONTH,
    team_year:  process.env.STRIPE_PRICE_TEAM_YEAR,
  };
  return map[`${plan}_${interval}`] || null;
}

function planForPriceId(priceId) {
  if (!priceId) return null;
  if (priceId === process.env.STRIPE_PRICE_PRO_MONTH)  return { plan: 'pro',  interval: 'month' };
  if (priceId === process.env.STRIPE_PRICE_PRO_YEAR)   return { plan: 'pro',  interval: 'year'  };
  if (priceId === process.env.STRIPE_PRICE_TEAM_MONTH) return { plan: 'team', interval: 'month' };
  if (priceId === process.env.STRIPE_PRICE_TEAM_YEAR)  return { plan: 'team', interval: 'year'  };
  return null;
}

// ── DB-Schema (lazy, idempotent) ───────────────────────────────────────────
let schemaReady = false;
async function ensureSchema(pool) {
  if (schemaReady) return;
  await ensureSchemaOnce(pool, 'billing.users_cols.v1', () => runBillingSchema(pool));
  schemaReady = true;
}

async function runBillingSchema(pool) {
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS stripe_customer_id TEXT`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS stripe_subscription_id TEXT`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_interval TEXT`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_expires_at TIMESTAMPTZ`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_updated_at TIMESTAMPTZ`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_comp BOOLEAN NOT NULL DEFAULT FALSE`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS subscription_source TEXT`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS apple_product_id TEXT`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_users_stripe_customer ON users(stripe_customer_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_users_stripe_sub      ON users(stripe_subscription_id)`);
}

// ── Helpers ────────────────────────────────────────────────────────────────
function appBaseUrl(req) {
  const fromEnv = process.env.APP_BASE_URL;
  if (fromEnv) return fromEnv.replace(/\/+$/, '');
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const proto = req.headers['x-forwarded-proto'] || 'https';
  return `${proto}://${host}`;
}

async function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function ensureCustomer(pool, user) {
  const stripe = getStripe();
  const result = await pool.query(
    'SELECT id, email, name, stripe_customer_id FROM users WHERE id = $1',
    [user.id]
  );
  const row = result.rows[0];
  if (!row) throw new Error('Nutzer nicht gefunden');
  if (row.stripe_customer_id) return row.stripe_customer_id;

  const customer = await stripe.customers.create({
    email: row.email,
    name: row.name || undefined,
    metadata: { user_id: String(row.id) },
  });
  await pool.query(
    'UPDATE users SET stripe_customer_id = $1 WHERE id = $2',
    [customer.id, row.id]
  );
  return customer.id;
}

async function applySubscriptionToUser(pool, subscription) {
  if (!subscription) return;
  const customerId = typeof subscription.customer === 'string'
    ? subscription.customer
    : subscription.customer?.id;
  if (!customerId) return;

  const item = subscription.items?.data?.[0];
  const priceId = item?.price?.id;
  const mapped = planForPriceId(priceId);
  // current_period_end liegt je nach Stripe-API-Version auf dem Subscription-
  // Objekt ODER auf dem Item -> beide pruefen, damit Verlaengerungen das
  // Ablaufdatum zuverlaessig nachziehen.
  const periodEndUnix = subscription.current_period_end || item?.current_period_end || null;
  const periodEnd = periodEndUnix ? new Date(periodEndUnix * 1000) : null;
  const cancelAtPeriodEnd = subscription.cancel_at_period_end === true;

  const status = subscription.status; // active, trialing, past_due, canceled, ...
  const isActive = status === 'active' || status === 'trialing';

  // Wenn nicht (mehr) aktiv: Plan auf free, expires bleibt für die App lesbar.
  // Comped-Accounts (plan_comp) bleiben unangetastet — sie werden bewusst
  // manuell vergeben und nie automatisch heruntergestuft.
  if (!isActive || !mapped) {
    await pool.query(
      `UPDATE users
         SET plan = 'free',
             plan_interval = NULL,
             plan_expires_at = $2,
             plan_cancel_at_period_end = FALSE,
             subscription_source = 'stripe',
             apple_product_id = NULL,
             stripe_subscription_id = $3,
             plan_updated_at = NOW()
       WHERE stripe_customer_id = $1
         AND COALESCE(plan_comp, FALSE) = FALSE
         AND COALESCE(subscription_source, 'stripe') <> 'apple'`,
      [customerId, periodEnd, subscription.id || null]
    );
    return;
  }

  await pool.query(
    `UPDATE users
       SET plan = $2,
           plan_interval = $3,
           plan_expires_at = $4,
           plan_cancel_at_period_end = $5,
           subscription_source = 'stripe',
           apple_product_id = NULL,
           stripe_subscription_id = $6,
           plan_updated_at = NOW()
     WHERE stripe_customer_id = $1
       AND COALESCE(plan_comp, FALSE) = FALSE
       AND COALESCE(subscription_source, 'stripe') <> 'apple'`,
    [customerId, mapped.plan, mapped.interval, periodEnd, cancelAtPeriodEnd, subscription.id]
  );
}

// ── Handler ────────────────────────────────────────────────────────────────
module.exports = async function handler(req, res) {
  const subPath = req.query.__path || '';
  const segments = subPath.split('/').filter(Boolean);
  const action = segments[0] || '';

  // Webhook: KEIN CORS, raw body!
  if (action === 'webhook') {
    if (req.method !== 'POST') return res.status(405).end();
    return handleWebhook(req, res);
  }
  if (action === 'apple-webhook') {
    if (req.method !== 'POST') return res.status(405).end();
    return handleRevenueCatWebhook(req, res);
  }

  cors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();

  try {
    if (req.method === 'POST' && action === 'checkout')  return await handleCheckout(req, res);
    if (req.method === 'POST' && action === 'portal')    return await handlePortal(req, res);
    if (req.method === 'POST' && action === 'apple-eligibility') return await handleAppleEligibility(req, res);
    if (req.method === 'POST' && action === 'apple-verify') return await handleAppleVerify(req, res);
    if (req.method === 'GET'  && action === 'session')   return await handleSession(req, res);
  } catch (err) {
    console.error('[billing] Fehler:', err);
    return res.status(err.status || 500).json({ error: err.message || 'Interner Fehler' });
  }

  return res.status(404).json({ error: 'Nicht gefunden' });
};

// Vercel: Body fuer Webhook NICHT parsen (Stripe braucht raw bytes).
module.exports.config = {
  api: { bodyParser: false },
};

// ── /checkout ──────────────────────────────────────────────────────────────
async function handleCheckout(req, res) {
  const user = verifyToken(req);
  if (!user) return res.status(401).json({ error: 'Nicht autorisiert' });

  // Vercel parst Body nicht (config.bodyParser=false) → selbst lesen
  const raw = await readRawBody(req);
  let body = {};
  try { body = raw.length ? JSON.parse(raw.toString('utf8')) : {}; } catch { body = {}; }

  const plan = String(body.plan || '').toLowerCase();
  const interval = String(body.interval || 'month').toLowerCase();

  if (!VALID_PLANS.includes(plan)) {
    return res.status(400).json({ error: 'Ungültiger Plan' });
  }
  if (!VALID_INTERVALS.includes(interval)) {
    return res.status(400).json({ error: 'Ungültiges Intervall' });
  }
  const priceId = priceIdFor(plan, interval);
  if (!priceId) {
    return res.status(500).json({ error: `Stripe-Preis für ${plan}/${interval} nicht konfiguriert` });
  }

  const pool = getPool();
  await ensureSchema(pool);

  // Schutz vor Zweit-Abo: Wer bereits ein aktives Abo hat, darf KEIN neues
  // Checkout starten (sonst zwei parallele Subscriptions). Plan-Wechsel
  // (hoch/runter) laufen über das Customer-Portal mit Proration.
  const subRow = await pool.query(
    `SELECT plan, stripe_subscription_id, subscription_source FROM users WHERE id = $1`,
    [user.id]
  );
  const cur = subRow.rows[0] || {};
  const hasActiveSub = !!cur.stripe_subscription_id
    && (cur.plan === 'pro' || cur.plan === 'team');
  if (hasActiveSub) {
    return res.status(409).json({
      error: 'Du hast bereits ein aktives Abo. Bitte wechsle deinen Plan über „Abo verwalten".',
      code: 'subscription_exists',
      use_portal: true,
    });
  }
  if (cur.subscription_source === 'apple' && (cur.plan === 'pro' || cur.plan === 'team')) {
    return res.status(409).json({
      error: 'Dein Abo wird über Apple verwaltet. Bitte ändere oder kündige es in deinen Apple-Aboeinstellungen.',
      code: 'apple_subscription_exists',
    });
  }

  const customerId = await ensureCustomer(pool, user);

  const stripe = getStripe();
  const base = appBaseUrl(req);
  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    customer: customerId,
    line_items: [{ price: priceId, quantity: 1 }],
    allow_promotion_codes: true,
    automatic_tax: { enabled: false },
    billing_address_collection: 'auto',
    locale: 'de',
    client_reference_id: String(user.id),
    metadata: { user_id: String(user.id), plan, interval },
    subscription_data: {
      metadata: { user_id: String(user.id), plan, interval },
    },
    success_url: `${base}/app/upgrade/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url:  `${base}/app/upgrade/cancel`,
  });

  return res.json({ url: session.url, id: session.id });
}

// ── /portal ────────────────────────────────────────────────────────────────
async function handlePortal(req, res) {
  const user = verifyToken(req);
  if (!user) return res.status(401).json({ error: 'Nicht autorisiert' });

  const pool = getPool();
  await ensureSchema(pool);
  const { rows } = await pool.query(
    'SELECT plan, subscription_source FROM users WHERE id = $1',
    [user.id]
  );
  const current = rows[0] || {};
  if (current.subscription_source === 'apple' && (current.plan === 'pro' || current.plan === 'team')) {
    return res.status(409).json({
      error: 'Dein Abo wird über Apple verwaltet. Bitte ändere oder kündige es in deinen Apple-Aboeinstellungen.',
      code: 'apple_subscription_exists',
    });
  }
  const customerId = await ensureCustomer(pool, user);

  const stripe = getStripe();
  const base = appBaseUrl(req);
  const session = await stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: `${base}/app/profile`,
  });
  return res.json({ url: session.url });
}

async function handleAppleEligibility(req, res) {
  const user = verifyToken(req);
  if (!user) return res.status(401).json({ error: 'Nicht autorisiert' });

  const pool = getPool();
  await ensureSchema(pool);
  const { rows } = await pool.query(
    `SELECT plan, plan_comp, stripe_subscription_id, subscription_source
       FROM users WHERE id = $1`,
    [user.id]
  );
  const account = rows[0];
  if (!account) return res.status(404).json({ error: 'Nutzer nicht gefunden' });

  if (account.plan_comp) {
    return res.status(409).json({
      error: 'Dein Plan ist bereits freigeschaltet.',
      code: 'plan_already_active',
    });
  }
  // Upgrade Pro -> Team innerhalb von Apple (gleiche Abo-Gruppe): Apple stellt
  // sofort um und rechnet anteilig ab, es entsteht kein zweites Abo.
  const targetPlan = req.body?.plan;
  if (account.subscription_source === 'apple' && account.plan === 'pro' && targetPlan === 'team') {
    return res.json({ allowed: true, upgrade: true });
  }

  if (account.plan === 'pro' || account.plan === 'team') {
    return res.status(409).json({
      error: account.subscription_source === 'apple'
        ? 'Für dieses Konto ist bereits ein Apple-Abo aktiv.'
        : 'Für dieses Konto ist bereits ein Abo aktiv. Bitte kündige oder ändere es zuerst über den bisherigen Zahlungsanbieter.',
      code: 'subscription_exists',
    });
  }

  if (account.stripe_subscription_id && account.subscription_source !== 'apple') {
    let subscription;
    try {
      subscription = await getStripe().subscriptions.retrieve(account.stripe_subscription_id);
    } catch (error) {
      console.error('[billing] Stripe-Abo vor Apple-Kauf konnte nicht geprüft werden:', error);
      return res.status(503).json({
        error: 'Das bestehende Abo konnte nicht sicher geprüft werden. Bitte versuche es später erneut.',
        code: 'subscription_check_unavailable',
      });
    }

    if (['active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused'].includes(subscription.status)) {
      return res.status(409).json({
        error: 'Für dieses Konto besteht noch ein Stripe-Abo. Bitte verwalte oder beende es zuerst, bevor du ein Apple-Abo startest.',
        code: 'subscription_exists',
      });
    }
  }

  return res.json({ allowed: true });
}

// ── /session ───────────────────────────────────────────────────────────────
async function handleSession(req, res) {
  const user = verifyToken(req);
  if (!user) return res.status(401).json({ error: 'Nicht autorisiert' });

  const id = req.query.id;
  if (!id) return res.status(400).json({ error: 'session_id fehlt' });

  const stripe = getStripe();
  const session = await stripe.checkout.sessions.retrieve(id, {
    expand: ['subscription'],
  });

  // Wenn das Webhook noch nicht durch ist, hier defensiv den Status spiegeln
  if (session.subscription && session.payment_status === 'paid') {
    const pool = getPool();
    await ensureSchema(pool);
    await applySubscriptionToUser(pool, session.subscription);
  }

  const sub = session.subscription;
  return res.json({
    status: session.status,                  // open, complete, expired
    payment_status: session.payment_status,  // paid, unpaid, no_payment_required
    subscription_status: typeof sub === 'object' ? sub?.status : null,
    current_period_end: typeof sub === 'object' && sub?.current_period_end
      ? new Date(sub.current_period_end * 1000)
      : null,
  });
}

async function fetchRevenueCatSubscriber(appUserId) {
  const apiKey = process.env.REVENUECAT_SECRET_API_KEY;
  if (!apiKey) {
    const error = new Error('REVENUECAT_SECRET_API_KEY ist nicht konfiguriert');
    error.status = 503;
    throw error;
  }

  const response = await fetch(
    `https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(String(appUserId))}`,
    { headers: { Authorization: `Bearer ${apiKey}` } }
  );
  if (!response.ok) {
    const error = new Error(`RevenueCat-Abo konnte nicht geprüft werden (${response.status})`);
    error.status = response.status === 401 || response.status === 403 ? 502 : 503;
    throw error;
  }
  return response.json();
}

function activeAppleEntitlement(subscriber, entitlementId) {
  const entitlement = subscriber?.entitlements?.[entitlementId];
  if (!entitlement || !entitlement.product_identifier) return null;

  const subscription = subscriber.subscriptions?.[entitlement.product_identifier];
  if (!subscription || !['app_store', 'mac_app_store'].includes(subscription.store)) return null;

  const expiresAt = entitlement.expires_date
    ? new Date(entitlement.expires_date)
    : null;
  const gracePeriodEndsAt = entitlement.grace_period_expires_date
    ? new Date(entitlement.grace_period_expires_date)
    : null;
  const effectiveEnd = gracePeriodEndsAt
    && (!expiresAt || gracePeriodEndsAt > expiresAt)
    ? gracePeriodEndsAt
    : expiresAt;
  if (effectiveEnd && (!Number.isFinite(effectiveEnd.getTime()) || effectiveEnd.getTime() <= Date.now())) {
    return null;
  }

  return {
    productId: entitlement.product_identifier,
    expiresAt: effectiveEnd,
    cancelAtPeriodEnd: Boolean(subscription.unsubscribe_detected_at),
  };
}

async function syncAppleSubscription(pool, userId) {
  const proEntitlementId = process.env.REVENUECAT_PRO_ENTITLEMENT || 'pro';
  const teamEntitlementId = process.env.REVENUECAT_TEAM_ENTITLEMENT || 'team';
  if (proEntitlementId === teamEntitlementId) {
    const error = new Error('RevenueCat Pro- und Team-Entitlements müssen unterschiedlich sein');
    error.status = 503;
    throw error;
  }

  const response = await fetchRevenueCatSubscriber(userId);
  const subscriber = response?.subscriber;
  if (!subscriber || typeof subscriber !== 'object') {
    const error = new Error('RevenueCat hat keinen gültigen Abostatus zurückgegeben');
    error.status = 502;
    throw error;
  }

  const teamSubscription = activeAppleEntitlement(subscriber, teamEntitlementId);
  const proSubscription = activeAppleEntitlement(subscriber, proEntitlementId);
  const active = teamSubscription
    ? { plan: 'team', ...teamSubscription }
    : proSubscription
      ? { plan: 'pro', ...proSubscription }
      : null;

  const { rows } = await pool.query(
    `SELECT plan, plan_comp, plan_expires_at, plan_cancel_at_period_end,
            stripe_subscription_id, subscription_source
       FROM users WHERE id = $1`,
    [userId]
  );
  const user = rows[0];
  if (!user) {
    const error = new Error('Nutzer nicht gefunden');
    error.status = 404;
    throw error;
  }
  if (user.plan_comp) return { plan: user.plan, expires_at: user.plan_expires_at };

  const hasStripePlan = user.subscription_source !== 'apple'
    && Boolean(user.stripe_subscription_id)
    && (user.plan === 'pro' || user.plan === 'team');
  if (active && hasStripePlan) {
    const error = new Error('Für dieses Konto ist bereits ein aktives Abo vorhanden.');
    error.status = 409;
    throw error;
  }

  if (!active && user.subscription_source !== 'apple') {
    return { plan: user.plan || 'free', expires_at: user.plan_expires_at };
  }

  const interval = active
    ? (/year|annual/i.test(active.productId) ? 'year' : 'month')
    : null;
  await pool.query(
    `UPDATE users
        SET plan = $2,
            plan_interval = $3,
            plan_expires_at = $4,
            plan_cancel_at_period_end = $5,
            subscription_source = $6,
            apple_product_id = $7,
            plan_updated_at = NOW()
      WHERE id = $1
        AND COALESCE(plan_comp, FALSE) = FALSE`,
    [
      userId,
      active?.plan || 'free',
      interval,
      active?.expiresAt || user.plan_expires_at,
      active?.cancelAtPeriodEnd || false,
      active ? 'apple' : null,
      active?.productId || null,
    ]
  );

  return {
    plan: active?.plan || 'free',
    expires_at: active?.expiresAt || user.plan_expires_at,
  };
}

async function handleAppleVerify(req, res) {
  const user = verifyToken(req);
  if (!user) return res.status(401).json({ error: 'Nicht autorisiert' });
  const pool = getPool();
  await ensureSchema(pool);
  const result = await syncAppleSubscription(pool, user.id);
  return res.json(result);
}

async function handleRevenueCatWebhook(req, res) {
  const expectedToken = process.env.REVENUECAT_WEBHOOK_AUTH_TOKEN;
  const providedToken = req.headers.authorization || '';
  if (!expectedToken) {
    console.error('[billing] REVENUECAT_WEBHOOK_AUTH_TOKEN ist nicht konfiguriert');
    return res.status(503).json({ error: 'Webhook ist nicht konfiguriert' });
  }
  const expectedHeader = `Bearer ${expectedToken}`;
  const expectedBuffer = Buffer.from(expectedHeader);
  const providedBuffer = Buffer.from(providedToken);
  if (expectedBuffer.length !== providedBuffer.length
      || !crypto.timingSafeEqual(expectedBuffer, providedBuffer)) {
    return res.status(401).json({ error: 'Nicht autorisiert' });
  }

  let payload;
  try {
    const raw = await readRawBody(req);
    payload = raw.length ? JSON.parse(raw.toString('utf8')) : null;
  } catch (error) {
    return res.status(400).json({ error: `Webhook-Body ungültig: ${error.message}` });
  }

  const event = payload?.event;
  const candidateIds = [
    event?.app_user_id,
    event?.original_app_user_id,
    ...(Array.isArray(event?.aliases) ? event.aliases : []),
  ];
  const appUserId = candidateIds.find((candidate) => /^\d+$/.test(String(candidate || '')));
  if (!appUserId) return res.status(400).json({ error: 'Kein verknüpfter App-User im Webhook' });

  try {
    const pool = getPool();
    await ensureSchema(pool);
    await syncAppleSubscription(pool, appUserId);
    return res.json({ received: true });
  } catch (error) {
    if (error.status === 409) {
      console.error('[billing] RevenueCat-Abo konnte wegen bestehendem Stripe-Abo nicht synchronisiert werden');
      return res.json({ received: true, ignored: true });
    }
    console.error('[billing] RevenueCat-Webhook fehlgeschlagen:', error);
    return res.status(error.status || 500).json({ error: error.message || 'Interner Fehler' });
  }
}

// ── /webhook ───────────────────────────────────────────────────────────────
async function handleWebhook(req, res) {
  const sig = req.headers['stripe-signature'];
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!sig || !secret) {
    return res.status(400).json({ error: 'Webhook-Signatur fehlt' });
  }

  let raw;
  try { raw = await readRawBody(req); } catch (err) {
    return res.status(400).json({ error: 'Body unlesbar: ' + err.message });
  }

  let event;
  try {
    const stripe = getStripe();
    event = stripe.webhooks.constructEvent(raw, sig, secret);
  } catch (err) {
    console.error('[billing] Webhook-Signaturprüfung fehlgeschlagen:', err.message);
    return res.status(400).json({ error: `Signatur ungültig: ${err.message}` });
  }

  const pool = getPool();
  await ensureSchema(pool);
  const stripe = getStripe();

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object;
        if (session.mode === 'subscription' && session.subscription) {
          const sub = await stripe.subscriptions.retrieve(session.subscription);
          await applySubscriptionToUser(pool, sub);
        }
        break;
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        await applySubscriptionToUser(pool, event.data.object);
        break;
      }
      case 'invoice.paid': {
        const invoice = event.data.object;
        if (invoice.subscription) {
          const sub = await stripe.subscriptions.retrieve(invoice.subscription);
          await applySubscriptionToUser(pool, sub);
        }
        break;
      }
      default:
        // andere Events bewusst ignorieren
        break;
    }
  } catch (err) {
    console.error('[billing] Webhook-Verarbeitung fehlgeschlagen:', err);
    return res.status(500).json({ error: err.message });
  }

  return res.json({ received: true });
}
