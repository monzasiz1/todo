const crypto = require('node:crypto');
const http2 = require('node:http2');

const DEFAULT_BUNDLE_ID = 'com.beequ.app';
const APNS_TOKEN_LIFETIME_MS = 50 * 60 * 1000;
const APNS_REQUEST_TIMEOUT_MS = 10000;

let cachedProviderToken = null;
let cachedProviderTokenExpiresAt = 0;
let cachedProviderKeyFingerprint = null;

function getApnsConfig(env = process.env) {
  const environment = (env.APNS_ENVIRONMENT || 'production').trim().toLowerCase();
  const privateKey = (env.APNS_AUTH_KEY || '').trim().replace(/\\n/g, '\n');
  const keyId = (env.APNS_KEY_ID || '').trim();
  const teamId = (env.APNS_TEAM_ID || '').trim();
  const bundleId = (env.APNS_BUNDLE_ID || DEFAULT_BUNDLE_ID).trim();
  let validPrivateKey = false;
  if (privateKey) {
    try {
      const key = crypto.createPrivateKey(privateKey);
      validPrivateKey = key.asymmetricKeyType === 'ec'
        && key.asymmetricKeyDetails?.namedCurve === 'prime256v1';
    } catch {
      validPrivateKey = false;
    }
  }

  return {
    environment,
    host: environment === 'sandbox'
      ? 'https://api.sandbox.push.apple.com'
      : 'https://api.push.apple.com',
    privateKey,
    keyId,
    teamId,
    bundleId,
    configured: !!(
      validPrivateKey
      && keyId
      && teamId
      && bundleId
      && (environment === 'production' || environment === 'sandbox')
    ),
  };
}

function isApnsConfigured(env = process.env) {
  return getApnsConfig(env).configured;
}

function base64Url(value) {
  return Buffer.from(value)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function createApnsProviderToken(config, now = Date.now()) {
  const keyFingerprint = crypto
    .createHash('sha256')
    .update(`${config.teamId}\0${config.keyId}\0${config.privateKey}`)
    .digest('hex');

  if (
    cachedProviderToken
    && now < cachedProviderTokenExpiresAt
    && cachedProviderKeyFingerprint === keyFingerprint
  ) {
    return cachedProviderToken;
  }

  const header = base64Url(JSON.stringify({ alg: 'ES256', kid: config.keyId }));
  const claims = base64Url(JSON.stringify({
    iss: config.teamId,
    iat: Math.floor(now / 1000),
  }));
  const signingInput = `${header}.${claims}`;
  const signature = crypto.sign('sha256', Buffer.from(signingInput), {
    key: config.privateKey,
    dsaEncoding: 'ieee-p1363',
  });

  cachedProviderToken = `${signingInput}.${base64Url(signature)}`;
  cachedProviderTokenExpiresAt = now + APNS_TOKEN_LIFETIME_MS;
  cachedProviderKeyFingerprint = keyFingerprint;
  return cachedProviderToken;
}

function createApnsPayload(payload) {
  return JSON.stringify({
    aps: {
      alert: {
        title: String(payload.title || 'BeeQu').slice(0, 128),
        body: String(payload.body || '').slice(0, 500),
      },
      sound: 'default',
    },
    url: typeof payload.url === 'string' ? payload.url.slice(0, 256) : '/app',
  });
}

function parseApnsReason(responseBody) {
  try {
    return JSON.parse(responseBody).reason || null;
  } catch {
    return null;
  }
}

function sendApnsRequest(session, config, providerToken, token, body) {
  return new Promise((resolve) => {
    let status = 0;
    let responseBody = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    try {
      const request = session.request({
        ':method': 'POST',
        ':path': `/3/device/${token}`,
        authorization: `bearer ${providerToken}`,
        'apns-topic': config.bundleId,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'content-type': 'application/json',
      });

      request.setTimeout(APNS_REQUEST_TIMEOUT_MS, () => {
        request.close(http2.constants.NGHTTP2_CANCEL);
        finish({ ok: false, error: 'APNs request timed out' });
      });
      request.on('response', (headers) => {
        status = Number(headers[':status'] || 0);
      });
      request.on('data', (chunk) => {
        responseBody += chunk.toString('utf8');
      });
      request.on('end', () => {
        const reason = parseApnsReason(responseBody);
        finish({ ok: status >= 200 && status < 300, status, reason });
      });
      request.on('error', (error) => {
        finish({ ok: false, error: error.message });
      });
      request.end(body);
    } catch (error) {
      finish({ ok: false, error: error.message });
    }
  });
}

async function sendApnsNotifications(subscriptions, payload) {
  const config = getApnsConfig();
  if (!config.configured) {
    throw new Error('APNs is not configured');
  }

  const providerToken = createApnsProviderToken(config);
  const body = createApnsPayload(payload);
  const session = http2.connect(config.host);
  session.on('error', (error) => {
    console.error('[APNs] HTTP/2 session failed:', error.message);
  });

  try {
    return await Promise.all(subscriptions.map((subscription) => {
      const token = String(subscription.token || '');
      if (!/^[a-f0-9]+$/i.test(token)) {
        return Promise.resolve({ ok: false, error: 'Invalid APNs device token' });
      }
      return sendApnsRequest(session, config, providerToken, token, body);
    }));
  } finally {
    if (!session.destroyed) session.close();
  }
}

module.exports = {
  createApnsPayload,
  createApnsProviderToken,
  getApnsConfig,
  isApnsConfigured,
  sendApnsNotifications,
};
