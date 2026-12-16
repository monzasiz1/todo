// ─────────────────────────────────────────────────────────────────────────
// Einmalige Selbst-Migration: Base64-Avatare (users.avatar_url = 'data:...')
// in den Supabase-Storage verschieben.
//
// Warum: Jede Aufgaben-Abfrage joint users.avatar_url (Ersteller, Bearbeiter,
// geteilte Personen). Liegt dort ein Base64-Bild (~36 kB), wird es pro
// Aufgabe aus der DB uebertragen → massiver Supabase-Egress.
//
// Laeuft pro Server-Instanz hoechstens alle 10 Minuten, bis nichts mehr zu
// migrieren ist. Danach ist es eine einzige, winzige Abfrage pro Kaltstart.
// ─────────────────────────────────────────────────────────────────────────

const storage = require('./storage');

const RETRY_MS = 10 * 60 * 1000;
let done = false;
let running = null;
let lastAttemptAt = 0;

async function migrate(pool) {
  const { rows } = await pool.query(
    `SELECT id FROM users WHERE avatar_url LIKE 'data:%' ORDER BY id LIMIT 50`
  );
  if (!storage.isConfigured()) {
    if (rows.length) console.warn(`[avatarSelfHeal] ${rows.length} Base64-Avatare gefunden, aber Storage nicht konfiguriert`);
    return;
  }

  let failed = 0;
  for (const { id } of rows) {
    try {
      const { rows: r } = await pool.query('SELECT avatar_url FROM users WHERE id = $1', [id]);
      const dataUri = r[0]?.avatar_url;
      if (!dataUri || !dataUri.startsWith('data:')) continue;
      const publicUrl = await storage.uploadAvatarFromDataUri(id, dataUri);
      // Nur ersetzen, wenn der User inzwischen kein neues Bild gesetzt hat.
      await pool.query(
        'UPDATE users SET avatar_url = $2 WHERE id = $1 AND avatar_url = $3',
        [id, publicUrl, dataUri]
      );
      console.log(`[avatarSelfHeal] user=${id} migriert (${Math.round(dataUri.length / 1024)} kB)`);
    } catch (e) {
      failed++;
      console.error(`[avatarSelfHeal] user=${id} fehlgeschlagen:`, e?.message || e);
    }
  }
  const groupsDone = await migrateGroupImages(pool);
  if (failed === 0 && rows.length < 50 && groupsDone) done = true;
}

// Gleiches Problem bei Gruppenbildern: groups.image_url wird in jede
// Aufgaben-Abfrage pro Gruppen-Aufgabe gejoint. Liefert true, wenn nichts
// mehr zu migrieren ist.
async function migrateGroupImages(pool) {
  const { rows } = await pool.query(
    `SELECT id FROM groups WHERE image_url LIKE 'data:%' ORDER BY id LIMIT 50`
  );
  if (rows.length === 0) return true;

  let failed = 0;
  for (const { id } of rows) {
    try {
      const { rows: r } = await pool.query('SELECT image_url FROM groups WHERE id = $1', [id]);
      const dataUri = r[0]?.image_url;
      if (!dataUri || !dataUri.startsWith('data:')) continue;
      const url = await storage.uploadGroupImageFromDataUri(id, dataUri);
      await pool.query(
        'UPDATE groups SET image_url = $2 WHERE id = $1 AND image_url = $3',
        [id, url, dataUri]
      );
      console.log(`[avatarSelfHeal] group=${id} migriert (${Math.round(dataUri.length / 1024)} kB)`);
    } catch (e) {
      failed++;
      console.error(`[avatarSelfHeal] group=${id} fehlgeschlagen:`, e?.message || e);
    }
  }
  return failed === 0 && rows.length < 50;
}

async function ensureAvatarsInStorage(pool) {
  if (done) return;
  if (running) return running;
  if (Date.now() - lastAttemptAt < RETRY_MS) return;
  lastAttemptAt = Date.now();
  running = migrate(pool)
    .catch((e) => console.error('[avatarSelfHeal] Fehler:', e?.message || e))
    .finally(() => { running = null; });
  return running;
}

module.exports = { ensureAvatarsInStorage };
