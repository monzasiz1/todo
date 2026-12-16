const jwt = require('jsonwebtoken');

// JWT_SECRET MUSS in Produktion gesetzt sein. Ein bekannter Ersatzwert waere
// ein Auth-Bypass: jeder koennte Tokens fuer beliebige Accounts faelschen.
// Deshalb lieber gar nicht starten (alle Endpoints 500) als unsicher laufen.
function resolveJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (secret) {
    if (secret.length < 32) {
      // eslint-disable-next-line no-console
      console.warn('[auth] WARN: JWT_SECRET ist kuerzer als 32 Zeichen – bitte verlaengern.');
    }
    return secret;
  }
  if (process.env.NODE_ENV === 'production' || process.env.VERCEL) {
    throw new Error('[auth] JWT_SECRET ist nicht gesetzt.');
  }
  // eslint-disable-next-line no-console
  console.warn('[auth] WARN: JWT_SECRET fehlt – unsicherer Dev-Fallback. NIEMALS in Production!');
  return 'insecure-dev-only-secret-do-not-use-in-prod';
}

const JWT_SECRET = resolveJwtSecret();

function verifyToken(req) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }
  try {
    return jwt.verify(header.split(' ')[1], JWT_SECRET);
  } catch {
    return null;
  }
}

function generateToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, name: user.name },
    JWT_SECRET,
    { expiresIn: '90d' }
  );
}

function cors(res) {
  const origin = res && res.req && res.req.headers && res.req.headers.origin;
  const capacitorOrigin = origin === 'https://localhost' || origin === 'capacitor://localhost';
  res.setHeader('Access-Control-Allow-Origin', capacitorOrigin ? origin : '*');
  if (capacitorOrigin) res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
}

// Wird von api/teams.js (OAuth-State) gebraucht.
function getJwtSecret() {
  return JWT_SECRET;
}

// Kurzlebiges Token (15 Min) ausschliesslich fuer Datei-Downloads
// (api/attachments.js). Bindet User-, Task- und Attachment-ID, damit es
// nicht fuer andere Endpoints oder andere Dateien wiederverwendbar ist.
function signDownloadToken({ userId, taskId, attachmentId }) {
  return jwt.sign(
    { sub: userId, t: taskId, a: attachmentId },
    JWT_SECRET,
    { expiresIn: '15m', audience: 'download' }
  );
}

function verifyDownloadToken(token, { taskId, attachmentId }) {
  try {
    const claims = jwt.verify(token, JWT_SECRET, { audience: 'download' });
    if (Number(claims.t) !== Number(taskId)) return null;
    if (Number(claims.a) !== Number(attachmentId)) return null;
    return { id: claims.sub };
  } catch {
    return null;
  }
}

module.exports = {
  verifyToken,
  generateToken,
  cors,
  getJwtSecret,
  signDownloadToken,
  verifyDownloadToken,
};
