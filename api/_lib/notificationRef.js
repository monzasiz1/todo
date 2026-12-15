// notification_log.ref_id: optionaler Verweis auf ein Objekt, das kein Task
// ist (z. B. eine gemeldete Chat-Nachricht), damit die Glocke direkt dorthin
// springen kann. Spalte wird lazy angelegt (Schema-Init läuft in Prod nicht).
let ready = false;

async function ensureNotificationRefColumn(pool) {
  if (ready) return;
  await pool.query('ALTER TABLE notification_log ADD COLUMN IF NOT EXISTS ref_id TEXT');
  ready = true;
}

module.exports = { ensureNotificationRefColumn };
