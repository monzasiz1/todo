const { getPool } = require('./_lib/db');
const { verifyToken, cors, signDownloadToken, verifyDownloadToken } = require('./_lib/auth');
const { getUserPlan, canUseFeature, paymentRequired } = require('./_lib/plans');

function parseVirtualId(id) {
  if (typeof id !== 'string' || !id.startsWith('v_')) return null;
  const parts = id.split('_');
  if (parts.length < 3) return null;
  const date = parts[parts.length - 1];
  const parentId = parts.slice(1, -1).join('_');
  if (!parentId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return { parentId, date };
}

function normalizeTaskId(rawTaskId) {
  const virtual = parseVirtualId(rawTaskId);
  return virtual ? parseInt(virtual.parentId, 10) : parseInt(rawTaskId, 10);
}

const MAX_FILE_SIZE = 4 * 1024 * 1024; // 4MB (base64 = ~5.3MB, within Vercel's 6MB body limit)
const MAX_ATTACHMENTS = 10;
const ALLOWED_TYPES = [
  'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/heic',
  'application/pdf',
  'text/plain',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
];

// Liefert true, wenn der User die Task lesen darf:
// (a) Owner, (b) explizit über task_permissions berechtigt, oder
// (c) Mitglied einer Gruppe, in der die Task geteilt ist.
async function userCanAccessTask(pool, userId, taskId) {
  const { rows } = await pool.query(
    `SELECT 1
       FROM tasks t
      WHERE t.id = $1
        AND (
          t.user_id = $2
          OR EXISTS (SELECT 1 FROM task_permissions tp
                      WHERE tp.task_id = t.id AND tp.user_id = $2)
          OR EXISTS (SELECT 1 FROM group_tasks gt
                       JOIN group_members gm ON gm.group_id = gt.group_id
                      WHERE gt.task_id = t.id AND gm.user_id = $2)
        )
      LIMIT 1`,
    [taskId, userId]
  );
  return rows.length > 0;
}

// Darf der User eine Datei an die Task haengen?
//   - Gruppen-Eintrag: Owner/Admin der Gruppe oder Rolle mit "Dateien
//     anhaengen" (attach_files) – gilt auch fuer eigene Eintraege in der Gruppe.
//   - sonst: Eigentuemer oder per Freigabe mit Bearbeiten-Recht.
async function userCanAttachToTask(pool, userId, taskId) {
  const { rows: groupRows } = await pool.query(
    `SELECT DISTINCT gt.group_id
       FROM group_tasks gt
       JOIN group_members gm ON gm.group_id = gt.group_id AND gm.user_id = $2
      WHERE gt.task_id = $1`,
    [taskId, userId]
  );

  if (groupRows.length > 0) {
    let getEffectivePerms = null;
    try { ({ getEffectivePerms } = require('./groups')); } catch { getEffectivePerms = null; }
    if (typeof getEffectivePerms !== 'function') return false;
    for (const row of groupRows) {
      const eff = await getEffectivePerms(pool, row.group_id, userId);
      if (!eff) continue;
      if (eff.role === 'owner' || eff.role === 'admin') return true;
      if (eff.perms && eff.perms.attach_files !== false) return true;
    }
    return false;
  }

  const { rows } = await pool.query(
    `SELECT 1 FROM tasks WHERE id = $1 AND (user_id = $2
       OR EXISTS (SELECT 1 FROM task_permissions WHERE task_id = $1 AND user_id = $2 AND can_edit = true))
     LIMIT 1`,
    [taskId, userId]
  );
  return rows.length > 0;
}

// Inline-Anzeige nur für harmlose Bilder erlauben \u2014 alles andere als
// Download ausliefern, damit kein Script via HTML/SVG/PDF im selben
// Origin ausgeführt werden kann.
const INLINE_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/heic',
]);

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();

  const pool = getPool();
  const subPath = req.query.__path || '';
  const segments = subPath.split('/').filter(Boolean);

  // Auth: Header-Bearer als Standard. Für den Download-Endpoint
  // (GET /:taskId/:attachmentId) wird zusätzlich ein kurzlebiges,
  // an taskId+attachmentId gebundenes Token via ?token=... akzeptiert,
  // damit Bild-Thumbnails / Tab-Downloads ohne Bearer-Header laden.
  let user = verifyToken(req);
  const isDownloadCall = segments.length === 2 && req.method === 'GET';
  if (!user && isDownloadCall && req.query.token) {
    user = verifyDownloadToken(req.query.token, {
      taskId: normalizeTaskId(segments[0]),
      attachmentId: parseInt(segments[1], 10),
    });
  }
  if (!user) return res.status(401).json({ error: 'Nicht autorisiert' });

  // GET /api/attachments/:taskId – list attachments for a task
  if (segments.length === 1 && req.method === 'GET') {
    const taskId = normalizeTaskId(segments[0]);
    if (isNaN(taskId)) return res.status(400).json({ error: 'Ungültige Task-ID' });

    try {
      if (!(await userCanAccessTask(pool, user.id, taskId))) {
        return res.status(403).json({ error: 'Keine Berechtigung' });
      }
      const { rows } = await pool.query(
        `SELECT id, task_id, user_id, file_name, file_type, file_size, created_at
         FROM task_attachments WHERE task_id = $1 ORDER BY created_at ASC`,
        [taskId]
      );
      // Jede Attachment-Zeile bekommt eine fertige, kurzlebige Download-URL.
      // Das ersetzt den früheren long-lived JWT-in-Query-Hack im Frontend.
      const attachments = rows.map((row) => {
        const token = signDownloadToken({ userId: user.id, taskId, attachmentId: row.id });
        return { ...row, download_url: `/api/attachments/${taskId}/${row.id}?token=${token}` };
      });
      return res.json({ attachments });
    } catch (err) {
      console.error('Attachments list error:', err);
      return res.status(500).json({ error: 'Fehler beim Laden' });
    }
  }

  // GET /api/attachments/:taskId/:attachmentId – download a single attachment
  if (segments.length === 2 && req.method === 'GET') {
    const taskId = normalizeTaskId(segments[0]);
    const attachmentId = parseInt(segments[1], 10);
    if (isNaN(taskId) || isNaN(attachmentId)) return res.status(400).json({ error: 'Ungültige ID' });

    try {
      if (!(await userCanAccessTask(pool, user.id, taskId))) {
        return res.status(403).json({ error: 'Keine Berechtigung' });
      }
      const { rows } = await pool.query(
        'SELECT file_name, file_type, file_data FROM task_attachments WHERE id = $1 AND task_id = $2',
        [attachmentId, taskId]
      );
      if (rows.length === 0) return res.status(404).json({ error: 'Datei nicht gefunden' });

      const file = rows[0];
      const buffer = Buffer.from(file.file_data, 'base64');
      const safeType = ALLOWED_TYPES.includes(file.file_type) ? file.file_type : 'application/octet-stream';
      const disposition = INLINE_TYPES.has(safeType) ? 'inline' : 'attachment';
      res.setHeader('Content-Type', safeType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'");
      res.setHeader('Content-Disposition', `${disposition}; filename="${encodeURIComponent(file.file_name)}"`);
      res.setHeader('Content-Length', buffer.length);
      return res.send(buffer);
    } catch (err) {
      console.error('Attachment download error:', err);
      return res.status(500).json({ error: 'Fehler beim Laden' });
    }
  }

  // POST /api/attachments/:taskId – upload attachment
  if (segments.length === 1 && req.method === 'POST') {
    const taskId = normalizeTaskId(segments[0]);
    if (isNaN(taskId)) return res.status(400).json({ error: 'Ungültige Task-ID' });

    try {
      // Plan-Gate: Datei-Anhänge sind ein bezahltes Feature.
      const planId = await getUserPlan(pool, user.id);
      if (!canUseFeature(planId, 'attachments')) {
        return paymentRequired(res, {
          feature: 'attachments',
          message: 'Datei-Anhänge sind im Free-Plan nicht verfügbar. Upgrade auf Pro, um Dateien anzuhängen.',
        });
      }

      // Eigentuemer/Freigabe bzw. bei Gruppen-Eintraegen das Rollenrecht.
      if (!(await userCanAttachToTask(pool, user.id, taskId))) {
        return res.status(403).json({ error: 'Dateien anhängen ist für deine Rolle nicht freigegeben' });
      }

      // Check attachment count
      const { rows: countRows } = await pool.query(
        'SELECT COUNT(*) as cnt FROM task_attachments WHERE task_id = $1',
        [taskId]
      );
      if (parseInt(countRows[0].cnt) >= MAX_ATTACHMENTS) {
        return res.status(400).json({ error: `Maximal ${MAX_ATTACHMENTS} Dateien pro Aufgabe` });
      }

      const { file_name, file_type, file_data } = req.body;

      if (!file_name || !file_type || !file_data) {
        return res.status(400).json({ error: 'Datei-Daten unvollständig' });
      }

      // Validate MIME type
      if (!ALLOWED_TYPES.includes(file_type)) {
        return res.status(400).json({ error: 'Dateityp nicht erlaubt. Erlaubt: Bilder, PDF, Text, Word, Excel' });
      }

      // Validate file size (base64 is ~33% larger)
      const fileSize = Math.ceil(file_data.length * 0.75);
      if (fileSize > MAX_FILE_SIZE) {
        return res.status(400).json({ error: 'Datei zu groß (max. 5 MB)' });
      }

      // Sanitize file name
      const safeName = file_name.replace(/[^\w.\-äöüÄÖÜß ]/g, '_').substring(0, 100);

      const { rows } = await pool.query(
        `INSERT INTO task_attachments (task_id, user_id, file_name, file_type, file_size, file_data)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, task_id, user_id, file_name, file_type, file_size, created_at`,
        [taskId, user.id, safeName, file_type, fileSize, file_data]
      );

      // Wie in der Liste: signierte Download-URL direkt mitliefern, sonst
      // laedt das Vorschaubild des frisch hochgeladenen Anhangs ohne Token (401).
      const att = rows[0];
      const token = signDownloadToken({ userId: user.id, taskId, attachmentId: att.id });
      return res.status(201).json({
        attachment: { ...att, download_url: `/api/attachments/${taskId}/${att.id}?token=${token}` },
      });
    } catch (err) {
      console.error('Attachment upload error:', err);
      return res.status(500).json({ error: 'Fehler beim Hochladen' });
    }
  }

  // DELETE /api/attachments/:taskId/:attachmentId – delete attachment
  if (segments.length === 2 && req.method === 'DELETE') {
    const taskId = normalizeTaskId(segments[0]);
    const attachmentId = parseInt(segments[1]);
    if (isNaN(taskId) || isNaN(attachmentId)) return res.status(400).json({ error: 'Ungültige ID' });

    try {
      const { rowCount } = await pool.query(
        `DELETE FROM task_attachments WHERE id = $1 AND task_id = $2
         AND (user_id = $3 OR EXISTS (SELECT 1 FROM tasks WHERE id = $2 AND user_id = $3))`,
        [attachmentId, taskId, user.id]
      );
      if (rowCount === 0) return res.status(404).json({ error: 'Datei nicht gefunden oder keine Berechtigung' });

      return res.json({ success: true });
    } catch (err) {
      console.error('Attachment delete error:', err);
      return res.status(500).json({ error: 'Fehler beim Löschen' });
    }
  }

  return res.status(404).json({ error: 'Nicht gefunden' });
};
