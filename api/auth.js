const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { getPool } = require('./_lib/db');
const { verifyToken, generateToken, cors } = require('./_lib/auth');
const { ensureSchemaOnce } = require('./_lib/schemaOnce');

// Passwort-Reset: Code nur gehasht speichern, an die Nutzer-ID gebunden.
function hashResetCode(userId, code) {
  return crypto.createHash('sha256').update(`${userId}:${code}:${process.env.JWT_SECRET || ''}`).digest('hex');
}

// Spalten absichern (in Produktion laeuft die Schema-Init beim Start nicht).
async function ensurePasswordResetColumns(pool) {
  await ensureSchemaOnce(pool, 'users.password_reset.v2', async () => {
    await pool.query(`ALTER TABLE users
      ADD COLUMN IF NOT EXISTS password_reset_token VARCHAR(128) DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS password_reset_requested_at TIMESTAMPTZ DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS password_reset_attempts INTEGER NOT NULL DEFAULT 0`);
  });
}

function getOtp() {
  try {
    const { authenticator } = require('otplib');
    return authenticator;
  } catch {
    return null;
  }
}

// Mailer lazy laden — damit ein fehlgeschlagener nodemailer-Import
// die gesamte Funktion nicht crasht
function getSendVerificationCodeMail() {
  try {
    return require('./_lib/mailer').sendVerificationCodeMail;
  } catch (e) {
    console.error('Mailer konnte nicht geladen werden:', e.message);
    return null;
  }
}

function generateVerificationCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();

  const subPath = req.query.__path || '';
  const segments = subPath.split('/').filter(Boolean);
  const action = segments[0] || '';

  /* ── POST /api/auth/register ── */
  if (action === 'register' && req.method === 'POST') {
    try {
      const { name, email, password } = req.body;
      if (!name || !email || !password)
        return res.status(400).json({ error: 'Alle Felder sind erforderlich' });

      // Eingabe-Validation (App-Store-Compliance + Anti-Abuse):
      // - Name: 2-80 Zeichen, trim
      // - E-Mail: einfache RFC-konforme Form, <= 254 Zeichen
      // - Passwort: mind. 8 Zeichen, mind. 1 Buchstabe + 1 Ziffer, <= 128
      const trimmedName = String(name).trim();
      const trimmedEmail = String(email).trim().toLowerCase();
      if (trimmedName.length < 2 || trimmedName.length > 80)
        return res.status(400).json({ error: 'Name muss 2 bis 80 Zeichen lang sein' });
      if (trimmedEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail))
        return res.status(400).json({ error: 'Bitte eine gültige E-Mail-Adresse angeben' });
      if (typeof password !== 'string' || password.length < 8 || password.length > 128)
        return res.status(400).json({ error: 'Passwort muss zwischen 8 und 128 Zeichen lang sein' });
      if (!/[A-Za-z]/.test(password) || !/\d/.test(password))
        return res.status(400).json({ error: 'Passwort muss mindestens einen Buchstaben und eine Ziffer enthalten' });

      const pool = getPool();
      const existing = await pool.query('SELECT id FROM users WHERE email = $1', [trimmedEmail]);
      if (existing.rows.length > 0)
        return res.status(409).json({ error: 'E-Mail bereits registriert' });

      const hashedPassword = await bcrypt.hash(password, 12);

      // 6-stelligen Verifikationscode generieren
      const verificationCode = generateVerificationCode();
      const codeExpiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 Minuten

      // Spalten email_verified / email_verification_code absichern:
      let result;
      try {
        result = await pool.query(
          `INSERT INTO users (name, email, password, email_verification_code, email_verification_code_expires_at, email_verified)
           VALUES ($1, $2, $3, $4, $5, FALSE)
           RETURNING id, name, email, avatar_url, avatar_color, plan, created_at`,
          [trimmedName, trimmedEmail, hashedPassword, verificationCode, codeExpiresAt]
        );
      } catch (colErr) {
        if (colErr.message && colErr.message.includes('column')) {
          // Spalten fehlen – ohne Verifikation anlegen
          result = await pool.query(
            `INSERT INTO users (name, email, password)
             VALUES ($1, $2, $3)
             RETURNING id, name, email, avatar_url, avatar_color, plan, created_at`,
            [trimmedName, trimmedEmail, hashedPassword]
          );
        } else {
          throw colErr;
        }
      }
      const user = result.rows[0];

      // Default-Kategorien
      const cats = [
        { name: 'Arbeit',      color: '#007AFF', icon: 'briefcase'     },
        { name: 'Persönlich',  color: '#FF9500', icon: 'user'          },
        { name: 'Gesundheit',  color: '#34C759', icon: 'heart'         },
        { name: 'Finanzen',    color: '#5856D6', icon: 'wallet'        },
        { name: 'Einkaufen',   color: '#FF2D55', icon: 'shopping-cart' },
        { name: 'Haushalt',    color: '#AF52DE', icon: 'home'          },
        { name: 'Bildung',     color: '#00C7BE', icon: 'book-open'     },
        { name: 'Soziales',    color: '#FF6482', icon: 'users'         },
      ];
      for (const cat of cats) {
        await pool.query(
          'INSERT INTO categories (user_id, name, color, icon) VALUES ($1, $2, $3, $4)',
          [user.id, cat.name, cat.color, cat.icon]
        );
      }

      // Verifikationscode per E-Mail senden
      try {
        const sendVerificationCodeMail = getSendVerificationCodeMail();
        if (sendVerificationCodeMail) {
          await sendVerificationCodeMail({ to: trimmedEmail, name: trimmedName, code: verificationCode });
        }
      } catch (mailErr) {
        console.error('Verifikationsmail Fehler:', mailErr.message);
      }

      // KEIN token zurückgeben — User muss Code eingeben
      return res.status(201).json({
        user,
        message: 'Bitte gib den Code ein, den wir an deine E-Mail-Adresse gesendet haben.',
      });
    } catch (err) {
      console.error('Register error:', err);
      return res.status(500).json({ error: 'Registrierung fehlgeschlagen' });
    }
  }

  /* ── POST /api/auth/resend-code ── */
  if (action === 'resend-code' && req.method === 'POST') {
    try {
      const { email } = req.body;
      if (!email) return res.status(400).json({ error: 'E-Mail ist erforderlich' });

      const pool = getPool();
      const result = await pool.query('SELECT id, name, email, email_verified FROM users WHERE email = $1', [email]);
      if (result.rows.length === 0)
        return res.status(404).json({ error: 'Konto nicht gefunden' });

      const user = result.rows[0];
      if (user.email_verified)
        return res.status(409).json({ error: 'E-Mail ist bereits verifiziert' });

      const verificationCode = generateVerificationCode();
      const codeExpiresAt = new Date(Date.now() + 10 * 60 * 1000);

      try {
        await pool.query(
          `UPDATE users
           SET email_verification_code = $2,
               email_verification_code_expires_at = $3,
               email_verification_token = NULL
           WHERE id = $1`,
          [user.id, verificationCode, codeExpiresAt]
        );
      } catch (colErr) {
        if (colErr.message && colErr.message.includes('column')) {
          await pool.query(
            'UPDATE users SET email_verification_token = $2 WHERE id = $1',
            [user.id, verificationCode]
          );
        } else {
          throw colErr;
        }
      }

      try {
        const sendVerificationCodeMail = getSendVerificationCodeMail();
        if (sendVerificationCodeMail) {
          await sendVerificationCodeMail({ to: user.email, name: user.name, code: verificationCode });
        }
      } catch (mailErr) {
        console.error('Resend-Code Mail Fehler:', mailErr.message);
        return res.status(500).json({ error: 'E-Mail konnte nicht gesendet werden. Bitte später erneut versuchen.' });
      }

      return res.status(200).json({ success: true, message: 'Neuer Verifizierungscode wurde gesendet.' });
    } catch (err) {
      console.error('resend-code error:', err);
      return res.status(500).json({ error: 'Code konnte nicht erneut gesendet werden' });
    }
  }

  /* ── POST /api/auth/verify-code ── */
  if (action === 'verify-code' && req.method === 'POST') {
    try {
      const { email, code } = req.body;
      if (!email || !code)
        return res.status(400).json({ error: 'E-Mail und Code sind erforderlich' });

      const pool = getPool();
      const result = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
      if (result.rows.length === 0)
        return res.status(404).json({ error: 'Konto nicht gefunden' });

      const user = result.rows[0];

      if (user.email_verified)
        return res.status(409).json({ error: 'Konto bereits verifiziert' });

      const storedCode = user.email_verification_code;
      const expiresAt  = user.email_verification_code_expires_at;

      if (!storedCode || String(storedCode).trim() !== String(code).trim())
        return res.status(400).json({ error: 'Ungültiger Code. Bitte prüfe deine E-Mail.' });

      if (expiresAt && new Date(expiresAt) < new Date())
        return res.status(400).json({ error: 'Der Code ist abgelaufen. Bitte registriere dich erneut.' });

      // Code als verwendet markieren + E-Mail verifizieren
      await pool.query(
        `UPDATE users SET email_verified = TRUE, email_verification_code = NULL,
         email_verification_code_expires_at = NULL WHERE id = $1`,
        [user.id]
      );

      // Direkt einloggen — JWT zurückgeben
      const token = generateToken({ id: user.id, email: user.email });
      const { password: _pw, email_verification_code: _code, email_verification_code_expires_at: _exp, twofa_secret: _s, ...safeUser } = user;
      safeUser.email_verified = true;

      return res.status(200).json({ token, user: safeUser });
    } catch (err) {
      console.error('verify-code error:', err);
      return res.status(500).json({ error: 'Verifizierung fehlgeschlagen' });
    }
  }

  /* ── POST /api/auth/login ── */
  if (action === 'login' && req.method === 'POST') {
    try {
      const { email, password } = req.body;
      if (!email || !password)
        return res.status(400).json({ error: 'E-Mail und Passwort sind erforderlich' });

      const pool = getPool();
      const result = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
      if (result.rows.length === 0)
        return res.status(401).json({ error: 'Ungültige Anmeldedaten' });

      const user = result.rows[0];

      // E-Mail-Verifikation prüfen
      if (!user.email_verified) {
        return res.status(403).json({
          error: 'Bitte bestätige zuerst deine E-Mail-Adresse. Prüfe dein Postfach.',
        });
      }

      const validPassword = await bcrypt.compare(password, user.password);
      if (!validPassword)
        return res.status(401).json({ error: 'Ungültige Anmeldedaten' });


      // 2FA check mit Logging und Fallback-Sicherheit
      if (user.twofa_enabled) {
        const { twofa_code } = req.body;
        console.log('[2FA-Login]', {
          email,
          twofa_enabled: user.twofa_enabled,
          has_secret: !!user.twofa_secret,
          code_provided: !!twofa_code
        });
        
        // KRITISCHER FALLBACK: Korrupter State automatisch reparieren
        if (!user.twofa_secret) {
          console.error('[2FA-CRITICAL] Korrupter 2FA-Zustand detected für User:', user.id);
          await pool.query('UPDATE users SET twofa_enabled = FALSE, twofa_secret = NULL WHERE id = $1', [user.id]);
          console.log('[2FA-CRITICAL] Auto-repair: 2FA deaktiviert für User:', user.id);
          // Continue with normal login (no 2FA required)
        } else {
          if (!twofa_code) {
            console.log('[2FA-Login] Kein Code übergeben, requires2FA');
            return res.status(200).json({ requires2FA: true });
          }
          const otp = getOtp();
          let valid2fa = false;
          if (!otp) {
            // FAIL-CLOSED: otplib ist nicht verfuegbar. NIEMALS 2FA disablen
            // und durchlassen — das waere ein vollstaendiger 2FA-Bypass.
            console.error('[2FA-CRITICAL] getOtp() returned null — otplib nicht verfügbar. Login verweigert.');
            return res.status(503).json({
              error: '2FA-System vorübergehend nicht verfügbar. Bitte später erneut versuchen oder Support kontaktieren.',
            });
          } else {
            try {
              valid2fa = otp.verify({ 
                token: String(twofa_code), 
                secret: user.twofa_secret,
                window: 2  // Allow ±2 time windows (60s total)
              });
            } catch (e) {
              console.error('[2FA-CRITICAL] Fehler bei OTP-Verify:', e);
              return res.status(500).json({ error: '2FA-Validierung fehlgeschlagen. Bitte Support kontaktieren.' });
            }
            
            console.log('[2FA-Login] Ergebnis:', valid2fa);
            if (!valid2fa) {
              return res.status(401).json({ error: 'Ungültiger 2FA-Code. Bitte erneut versuchen.' });
            }
          }
        }
      }

      const { password: _, twofa_secret: __, ...userWithoutSensitive } = user;
      const token = generateToken(userWithoutSensitive);
      return res.json({ user: userWithoutSensitive, token });
    } catch (err) {
      console.error('Login error:', err);
      return res.status(500).json({ error: 'Anmeldung fehlgeschlagen' });
    }
  }

  /* ── GET /api/auth/me ── */
  if (action === 'me' && req.method === 'GET') {
    const user = verifyToken(req);
    if (!user) return res.status(401).json({ error: 'Nicht autorisiert' });

    try {
      const pool = getPool();
      let result;
      try {
        result = await pool.query(
          'SELECT id, name, email, avatar_url, avatar_color, plan, created_at, twofa_enabled FROM users WHERE id = $1',
          [user.id]
        );
      } catch {
        result = await pool.query(
          'SELECT id, name, email, avatar_url, avatar_color, plan, created_at FROM users WHERE id = $1',
          [user.id]
        );
      }
      if (result.rows.length === 0)
        return res.status(404).json({ error: 'Benutzer nicht gefunden' });
      return res.json({ user: result.rows[0] });
    } catch (err) {
      console.error('Me error:', err);
      return res.status(500).json({ error: 'Fehler beim Laden des Benutzers' });
    }
  }

  /* ── GET /api/auth/realtime-token ──
     Signiert ein Supabase-kompatibles JWT mit dem SUPABASE_JWT_SECRET,
     damit der Browser per Supabase-Realtime authentifiziert subscriben kann
     und auth.uid()/auth.jwt() in den RLS-Policies funktionieren.
     Liefert Token + ablaufzeitpunkt. */
  if (action === 'realtime-token' && req.method === 'GET') {
    const user = verifyToken(req);
    if (!user) return res.status(401).json({ error: 'Nicht autorisiert' });

    const secret = process.env.SUPABASE_JWT_SECRET;
    if (!secret) {
      return res.status(503).json({ error: 'Realtime nicht konfiguriert (SUPABASE_JWT_SECRET fehlt)' });
    }

    try {
      const jwt = require('jsonwebtoken');
      const now = Math.floor(Date.now() / 1000);
      const expiresInSec = 60 * 60; // 1h, Frontend refresht rechtzeitig
      const payload = {
        sub: String(user.id),
        role: 'authenticated',
        aud: 'authenticated',
        iat: now,
        exp: now + expiresInSec,
        // Custom Claim, damit Policies user_id auch als int lesen koennen.
        app_user_id: user.id,
        email: user.email || null,
      };
      const token = jwt.sign(payload, secret, {
        algorithm: 'HS256',
        // kid-Header faellt nur an wenn die ENV gesetzt ist. Supabase Realtime
        // braucht das, sobald mehrere JWT-Signaturschluessel im Projekt liegen
        // (z.B. aktueller HS256 + frueherer ECC), damit der richtige zur
        // Verifizierung gewaehlt wird.
        ...(process.env.SUPABASE_JWT_KID ? { keyid: process.env.SUPABASE_JWT_KID } : {}),
      });
      return res.json({
        access_token: token,
        token_type: 'bearer',
        expires_in: expiresInSec,
        expires_at: now + expiresInSec,
        user_id: user.id,
      });
    } catch (err) {
      console.error('Realtime token error:', err);
      return res.status(500).json({ error: 'Realtime-Token konnte nicht erstellt werden' });
    }
  }

  /* ── GET /api/auth/activate ── */
  if (action === 'activate' && req.method === 'GET') {
    const { token } = req.query;
    if (!token) return res.status(400).send('Kein Aktivierungs-Token angegeben.');

    try {
      const pool = getPool();
      const result = await pool.query(
        `UPDATE users
         SET email_verified = TRUE, email_verification_token = NULL
         WHERE email_verification_token = $1
         RETURNING id, name, email`,
        [token]
      );
      if (result.rows.length === 0)
        return res.status(400).send('Aktivierungslink ungültig oder bereits verwendet.');

      const baseUrl = process.env.APP_BASE_URL || 'https://beequ.de';
      return res.send(`
        <!DOCTYPE html>
        <html lang="de">
        <head>
          <meta charset="UTF-8">
          <meta name="viewport" content="width=device-width,initial-scale=1">
          <title>BeeQu – Account aktiviert</title>
        </head>
        <body style="margin:0;padding:0;background:linear-gradient(135deg,#007AFF 0%,#5856D6 100%);min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:Inter,-apple-system,sans-serif;">
          <div style="max-width:420px;width:100%;margin:24px;background:#fff;border-radius:24px;box-shadow:0 20px 60px rgba(0,0,0,0.15);overflow:hidden;">
            <div style="background:linear-gradient(135deg,#007AFF,#5856D6);padding:32px;text-align:center;">
              <div style="font-size:3rem;margin-bottom:12px;">✅</div>
              <h1 style="color:#fff;margin:0;font-size:1.5rem;font-weight:800;letter-spacing:-0.04em;">Account aktiviert!</h1>
            </div>
            <div style="padding:32px;text-align:center;">
              <p style="color:#1C1C1E;font-size:1rem;line-height:1.65;margin:0 0 28px;">
                Dein BeeQu-Account ist jetzt aktiv.<br>Du kannst dich jetzt anmelden.
              </p>
              <a href="${baseUrl}/login" style="display:inline-block;background:#007AFF;color:#fff;font-weight:700;font-size:1rem;padding:14px 36px;border-radius:14px;text-decoration:none;">
                Zum Login →
              </a>
            </div>
          </div>
        </body>
        </html>
      `);
    } catch (err) {
      console.error('Activation error:', err);
      return res.status(500).send('Aktivierung fehlgeschlagen.');
    }
  }

  /* ── POST /api/auth/2fa/setup — generate secret + QR URL ── */
  if (action === '2fa' && segments[1] === 'setup' && req.method === 'POST') {
    const me = verifyToken(req);
    if (!me) return res.status(401).json({ error: 'Nicht autorisiert' });
    try {
      const otp = getOtp();
      if (!otp) return res.status(500).json({ error: 'otplib nicht verfügbar – bitte Deployment prüfen' });
      const pool = getPool();
      const userRow = await pool.query('SELECT email FROM users WHERE id = $1', [me.id]);
      const email = userRow.rows[0]?.email;
      const secret = otp.generateSecret(20);
      const otpauth = otp.keyuri(email, 'BeeQu', secret);
      await pool.query('UPDATE users SET twofa_secret = $1 WHERE id = $2', [secret, me.id]);
      return res.json({ secret, otpauth });
    } catch (err) {
      console.error('2FA setup error:', err);
      return res.status(500).json({ error: '2FA-Setup fehlgeschlagen' });
    }
  }

  /* ── POST /api/auth/2fa/confirm — verify code + enable 2FA ── */
  if (action === '2fa' && segments[1] === 'confirm' && req.method === 'POST') {
    const me = verifyToken(req);
    if (!me) return res.status(401).json({ error: 'Nicht autorisiert' });
    try {
      const { code } = req.body;
      if (!code) return res.status(400).json({ error: 'Code fehlt' });
      const auth = getOtp();
      if (!auth) return res.status(500).json({ error: 'otplib nicht verfügbar' });
      const pool = getPool();
      const row = await pool.query('SELECT twofa_secret FROM users WHERE id = $1', [me.id]);
      const secret = row.rows[0]?.twofa_secret;
      if (!secret) return res.status(400).json({ error: 'Kein Secret gefunden. Bitte Setup erneut starten.' });
      const otp = getOtp();
      if (!otp || !otp.verify({ token: String(code), secret }))
        return res.status(400).json({ error: 'Ungültiger Code. Bitte erneut versuchen.' });
      await pool.query('UPDATE users SET twofa_enabled = TRUE WHERE id = $1', [me.id]);
      return res.json({ success: true });
    } catch (err) {
      console.error('2FA confirm error:', err);
      return res.status(500).json({ error: '2FA-Bestätigung fehlgeschlagen' });
    }
  }

  /* ── POST /api/auth/2fa/disable — verify code + disable 2FA ── */
  if (action === '2fa' && segments[1] === 'disable' && req.method === 'POST') {
    const me = verifyToken(req);
    if (!me) return res.status(401).json({ error: 'Nicht autorisiert' });
    try {
      const { code } = req.body;
      if (!code) return res.status(400).json({ error: 'Code fehlt' });
      const auth = getOtp();
      if (!auth) return res.status(500).json({ error: 'otplib nicht verfügbar' });
      const pool = getPool();
      const row = await pool.query('SELECT twofa_secret FROM users WHERE id = $1', [me.id]);
      const secret = row.rows[0]?.twofa_secret;
      if (!secret) {
        // Secret fehlt aber twofa_enabled könnte true sein — force-disable ohne Codeprüfung
        await pool.query('UPDATE users SET twofa_enabled = FALSE, twofa_secret = NULL WHERE id = $1', [me.id]);
        return res.json({ success: true });
      }
      const otp = getOtp();
      if (!otp || !otp.verify({ token: String(code), secret }))
        return res.status(400).json({ error: 'Ungültiger Code.' });
      await pool.query('UPDATE users SET twofa_enabled = FALSE, twofa_secret = NULL WHERE id = $1', [me.id]);
      return res.json({ success: true });
    } catch (err) {
      console.error('2FA disable error:', err);
      return res.status(500).json({ error: '2FA deaktivieren fehlgeschlagen' });
    }
  }

  /* ── GET /api/auth/confirm-password-change?token=... (public) ── */
  if (action === 'confirm-password-change' && req.method === 'GET') {
    const { token } = req.query;
    if (!token) return res.status(400).send('Token fehlt.');
    try {
      const pool = getPool();
      const row = await pool.query(
        `SELECT id, password_change_hash, email, name
         FROM users
         WHERE password_change_token = $1
           AND password_change_hash IS NOT NULL
           AND password_change_requested_at > NOW() - INTERVAL '24 hours'`,
        [token]
      );
      if (row.rows.length === 0) {
        return res.status(400).send('Link ungültig oder abgelaufen (24h).');
      }
      const { id, password_change_hash, email, name } = row.rows[0];
      await pool.query(
        `UPDATE users
         SET password = $2,
             password_change_token = NULL,
             password_change_hash = NULL,
             password_change_requested_at = NULL
         WHERE id = $1`,
        [id, password_change_hash]
      );
      // Bestätigungs-Mail
      try {
        const { sendPasswordChangedMail } = require('./_lib/mailer');
        if (sendPasswordChangedMail) await sendPasswordChangedMail({ to: email, name });
      } catch { /* ignore mail errors */ }

      const base = process.env.APP_BASE_URL || 'https://beequ.de';
      return res.redirect(303, `${base}/login?pwreset=1`);
    } catch (err) {
      console.error('confirm-password-change error:', err);
      return res.status(500).send('Fehler beim Bestätigen.');
    }
  }

  /* ── POST /api/auth/forgot-password (public) ──
     Schickt einen 6-stelligen Code per E-Mail (15 Min gültig). Code statt Link,
     damit der Ablauf auch in der iPhone-App ohne Browserwechsel funktioniert. */
  if (action === 'forgot-password' && req.method === 'POST') {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email) return res.status(400).json({ error: 'E-Mail erforderlich' });
    try {
      const pool = getPool();
      await ensurePasswordResetColumns(pool);
      const row = await pool.query('SELECT id, name, password_reset_requested_at FROM users WHERE LOWER(email) = $1', [email]);
      // Immer gleiche Antwort - verhindert, dass man testen kann, welche E-Mails registriert sind.
      if (row.rows.length === 0) return res.json({ success: true });

      const { id, name, password_reset_requested_at: lastRequest } = row.rows[0];
      // Höchstens ein Code pro Minute, sonst lässt sich das Postfach fluten.
      if (lastRequest && Date.now() - new Date(lastRequest).getTime() < 60 * 1000) {
        return res.json({ success: true });
      }

      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      await pool.query(
        `UPDATE users SET password_reset_token = $2, password_reset_requested_at = NOW(), password_reset_attempts = 0 WHERE id = $1`,
        [id, hashResetCode(id, code)]
      );
      try {
        const { sendPasswordResetCodeMail } = require('./_lib/mailer');
        await sendPasswordResetCodeMail({ to: email, name, code });
      } catch (mailErr) {
        console.error('Passwort-Reset-Mail Fehler:', mailErr.message);
      }
      return res.json({ success: true });
    } catch (err) {
      console.error('forgot-password error:', err);
      return res.status(500).json({ error: 'Fehler beim Senden der E-Mail' });
    }
  }

  /* ── POST /api/auth/reset-password (public) ── { email, code, password } */
  if (action === 'reset-password' && req.method === 'POST') {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const code = String(req.body?.code || '').replace(/\D/g, '');
    const password = String(req.body?.password || '');
    if (!email || code.length !== 6 || !password) {
      return res.status(400).json({ error: 'E-Mail, 6-stelliger Code und neues Passwort erforderlich' });
    }
    if (password.length < 6) return res.status(400).json({ error: 'Passwort muss mindestens 6 Zeichen haben' });
    const invalid = 'Code ungültig oder abgelaufen. Fordere einen neuen Code an.';
    try {
      const pool = getPool();
      await ensurePasswordResetColumns(pool);
      const row = await pool.query(
        `SELECT id, email, name, password_reset_token, COALESCE(password_reset_attempts, 0) AS attempts
           FROM users
          WHERE LOWER(email) = $1
            AND password_reset_token IS NOT NULL
            AND password_reset_requested_at > NOW() - INTERVAL '15 minutes'`,
        [email]
      );
      if (row.rows.length === 0) return res.status(400).json({ error: invalid });

      const user = row.rows[0];
      // Nach 5 Fehlversuchen ist der Code verbrannt (Schutz gegen Durchprobieren).
      if (user.attempts >= 5) {
        await pool.query('UPDATE users SET password_reset_token = NULL WHERE id = $1', [user.id]);
        return res.status(429).json({ error: 'Zu viele Versuche. Fordere einen neuen Code an.' });
      }
      const expected = Buffer.from(String(user.password_reset_token));
      const given = Buffer.from(hashResetCode(user.id, code));
      if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) {
        await pool.query('UPDATE users SET password_reset_attempts = COALESCE(password_reset_attempts, 0) + 1 WHERE id = $1', [user.id]);
        const left = Math.max(0, 4 - user.attempts);
        return res.status(400).json({ error: left > 0 ? `Code ist falsch. Noch ${left} Versuch${left === 1 ? '' : 'e'}.` : invalid });
      }

      const hash = await bcrypt.hash(password, 12);
      // Wer den Code aus der Mail hat, besitzt die Adresse -> E-Mail gilt als bestätigt.
      await pool.query(
        `UPDATE users SET password = $2, password_reset_token = NULL, password_reset_requested_at = NULL,
                password_reset_attempts = 0, email_verified = true
          WHERE id = $1`,
        [user.id, hash]
      );
      try {
        const { sendPasswordChangedMail } = require('./_lib/mailer');
        if (sendPasswordChangedMail) await sendPasswordChangedMail({ to: user.email, name: user.name });
      } catch { /* ignore */ }
      return res.json({ success: true });
    } catch (err) {
      console.error('reset-password error:', err);
      return res.status(500).json({ error: 'Passwort konnte nicht gesetzt werden' });
    }
  }

  return res.status(404).json({ error: 'Route nicht gefunden' });
};
