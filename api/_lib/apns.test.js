const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');
const {
  createApnsPayload,
  createApnsProviderToken,
  getApnsConfig,
  isApnsConfigured,
} = require('./apns');

test('APNs configuration defaults to production and requires credentials', () => {
  const config = getApnsConfig({});
  assert.equal(config.environment, 'production');
  assert.equal(config.bundleId, 'com.beequ.app');
  assert.equal(config.configured, false);
  assert.equal(isApnsConfigured({
    APNS_AUTH_KEY: 'private-key',
    APNS_KEY_ID: 'key-id',
    APNS_TEAM_ID: 'team-id',
    APNS_ENVIRONMENT: 'development',
  }), false);
});

test('provider token is a signed ES256 JWT for the configured team and key', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const config = {
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    keyId: 'TESTKEY1',
    teamId: 'TEAM123',
  };
  const token = createApnsProviderToken(config, Date.UTC(2025, 0, 1));
  const [encodedHeader, encodedClaims, encodedSignature] = token.split('.');
  const signingInput = `${encodedHeader}.${encodedClaims}`;
  const header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8'));
  const claims = JSON.parse(Buffer.from(encodedClaims, 'base64url').toString('utf8'));
  const signature = Buffer.from(encodedSignature, 'base64url');

  assert.deepEqual(header, { alg: 'ES256', kid: 'TESTKEY1' });
  assert.deepEqual(claims, { iss: 'TEAM123', iat: 1735689600 });
  assert.equal(
    crypto.verify('sha256', Buffer.from(signingInput), {
      key: publicKey,
      dsaEncoding: 'ieee-p1363',
    }, signature),
    true
  );
});

test('APNs payload carries an alert and an internal app route', () => {
  const payload = JSON.parse(createApnsPayload({
    title: 'BeeQu',
    body: 'Eine Aufgabe wartet',
    url: '/app/calendar',
  }));

  assert.deepEqual(payload.aps.alert, {
    title: 'BeeQu',
    body: 'Eine Aufgabe wartet',
  });
  assert.equal(payload.aps.sound, 'default');
  assert.equal(payload.url, '/app/calendar');
});
