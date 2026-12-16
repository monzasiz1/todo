const { getPool } = require('./_lib/db');
const { verifyToken, cors } = require('./_lib/auth');
const { getUserPlan, getLimit, paymentRequired } = require('./_lib/plans');
const { ensureSchemaOnce } = require('./_lib/schemaOnce');

const EXPENSE_CATEGORIES = new Set(['food', 'home', 'travel', 'free']);
const INCOME_CATEGORIES = new Set(['salary', 'gift', 'side', 'other']);
const ALLOWED_KINDS = new Set(['income', 'expense']);
const ALLOWED_RECURRENCES = new Set(['none', 'monthly', 'quarterly', 'yearly']);

// Hex-Color in #RRGGBB normalisieren; bei Ungueltigkeit faellt auf Fallback zurueck.
function normalizeHexColor(input, fallback) {
  const raw = String(input || '').trim();
  if (/^#([0-9a-fA-F]{6})$/.test(raw)) return raw.toLowerCase();
  if (/^#([0-9a-fA-F]{3})$/.test(raw)) {
    const c = raw.slice(1);
    return ('#' + c[0] + c[0] + c[1] + c[1] + c[2] + c[2]).toLowerCase();
  }
  return fallback;
}

// Category-ID-Format:
//   Preset: 'food' | 'home' | 'travel' | 'free' (Expense) bzw. 'salary' | 'gift' | 'side' | 'other' (Income)
//   Custom: 'custom:NUMBER' wobei NUMBER = spending_custom_categories.id
async function validateCategoryForKind(pool, groupId, kind, category) {
  const cat = String(category || '');
  if (cat.startsWith('custom:')) {
    const id = Number(cat.slice(7));
    if (!Number.isFinite(id)) return false;
    const r = await pool.query(
      `SELECT 1 FROM spending_custom_categories
       WHERE id = $1 AND spending_group_id = $2 AND kind = $3`,
      [id, groupId, kind]
    );
    return r.rows.length > 0;
  }
  if (kind === 'income') return INCOME_CATEGORIES.has(cat);
  return EXPENSE_CATEGORIES.has(cat);
}

// Splits: Array von { user_id, amount } — Summe muss zu amount passen (+/- 0.02€ Toleranz).
// Alle user_ids muessen Mitglieder der Gruppe sein. NULL/leeres Array = nur der Payer ist beteiligt.
async function validateSplit(pool, groupId, amount, splitAmounts, payerUserId) {
  if (splitAmounts == null) return { ok: true, value: null };
  if (!Array.isArray(splitAmounts)) return { ok: false, error: 'split_amounts muss Array sein' };
  if (splitAmounts.length === 0) return { ok: true, value: null };

  const clean = [];
  let sum = 0;
  const seenIds = new Set();
  for (const s of splitAmounts) {
    const uid = Number(s?.user_id);
    const amt = Number(s?.amount);
    if (!Number.isFinite(uid)) return { ok: false, error: 'split: user_id ungültig' };
    if (!Number.isFinite(amt) || amt < 0) return { ok: false, error: 'split: amount ungültig' };
    if (seenIds.has(uid)) return { ok: false, error: 'split: doppelte user_id' };
    seenIds.add(uid);
    clean.push({ user_id: uid, amount: Math.round(amt * 100) / 100 });
    sum += amt;
  }

  // Alle Mitglieder muessen valide Group-Member sein
  const ids = clean.map((s) => s.user_id);
  const memCheck = await pool.query(
    `SELECT user_id FROM spending_members
       WHERE spending_group_id = $1 AND user_id = ANY($2) AND status = 'accepted'
     UNION
     SELECT owner_id AS user_id FROM spending_groups WHERE id = $1 AND owner_id = ANY($2)
     UNION
     SELECT gm.user_id FROM spending_groups sg JOIN group_members gm ON gm.group_id = sg.group_id
       WHERE sg.id = $1 AND sg.group_id IS NOT NULL AND gm.user_id = ANY($2)`,
    [groupId, ids]
  );
  if (memCheck.rows.length !== ids.length) {
    return { ok: false, error: 'split: nicht alle Mitglieder sind Teil der Gruppe' };
  }

  // Summe muss zur Gesamtsumme passen (kleine Rundungs-Toleranz)
  if (Math.abs(sum - amount) > 0.05) {
    return { ok: false, error: `split: Summe (${sum.toFixed(2)}) passt nicht zu Betrag (${amount.toFixed(2)})` };
  }

  return { ok: true, value: clean };
}

async function isGroupMember(pool, groupId, userId) {
  const r = await pool.query(
    `SELECT 1 FROM spending_groups WHERE id = $1 AND owner_id = $2
     UNION
     SELECT 1 FROM spending_members WHERE spending_group_id = $1 AND user_id = $2 AND status = 'accepted'
     UNION
     SELECT 1 FROM spending_groups sg JOIN group_members gm ON gm.group_id = sg.group_id
       WHERE sg.id = $1 AND sg.group_id IS NOT NULL AND gm.user_id = $2`,
    [groupId, userId]
  );
  return r.rows.length > 0;
}

function sanitizeDate(value) {
  if (!value) return null;
  const s = String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

// Pro warmer Lambda-Instanz nur EINMAL ausfuehren. Ohne diesen Guard liefe
// das komplette DDL-Set (CREATE/ALTER/UPDATE/INDEX) bei jedem Request — beim
// Oeffnen der Ausgaben-Seite feuern aber gleich mehrere GETs, was die Ladezeit
// unnoetig vervielfacht. Schema-Aenderungen bleiben idempotent.
let tablesReady = false;

async function ensureTables(pool) {
  if (tablesReady) return;
  await ensureSchemaOnce(pool, 'spending.tables.v1', () => runSpendingSchema(pool));
  tablesReady = true;
}

async function runSpendingSchema(pool) {
  // Idempotent guard fuer produktive Cold-Starts mit deaktiviertem
  // schemaInit (DB_SCHEMA_INIT_ON_START=0). Verhindert 500-Errors fuer
  // den allerersten Aufruf.
  await pool.query(`CREATE TABLE IF NOT EXISTS spending_groups (
    id SERIAL PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS spending_members (
    id SERIAL PRIMARY KEY,
    spending_group_id INTEGER NOT NULL REFERENCES spending_groups(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined')),
    invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    joined_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(spending_group_id, user_id)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS spending_expenses (
    id SERIAL PRIMARY KEY,
    spending_group_id INTEGER NOT NULL REFERENCES spending_groups(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category VARCHAR(40) NOT NULL,
    amount NUMERIC(10,2) NOT NULL CHECK (amount >= 0),
    description TEXT DEFAULT '',
    created_at TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`ALTER TABLE spending_expenses ADD COLUMN IF NOT EXISTS kind VARCHAR(10) NOT NULL DEFAULT 'expense'`);
  await pool.query(`ALTER TABLE spending_expenses ADD COLUMN IF NOT EXISTS recurrence VARCHAR(20) NOT NULL DEFAULT 'none'`);
  await pool.query(`ALTER TABLE spending_expenses ADD COLUMN IF NOT EXISTS entry_date DATE`);
  await pool.query(`ALTER TABLE spending_expenses ADD COLUMN IF NOT EXISTS recurrence_end DATE`);
  await pool.query(`UPDATE spending_expenses SET entry_date = created_at::DATE WHERE entry_date IS NULL`);
  await pool.query(`CREATE TABLE IF NOT EXISTS spending_overrides (
    id SERIAL PRIMARY KEY,
    entry_id INTEGER NOT NULL REFERENCES spending_expenses(id) ON DELETE CASCADE,
    override_month CHAR(7) NOT NULL,
    kind VARCHAR(20) NOT NULL DEFAULT 'skip' CHECK (kind IN ('skip', 'amount')),
    amount NUMERIC(10,2),
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(entry_id, override_month)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS spending_custom_categories (
    id SERIAL PRIMARY KEY,
    spending_group_id INTEGER NOT NULL REFERENCES spending_groups(id) ON DELETE CASCADE,
    kind VARCHAR(10) NOT NULL CHECK (kind IN ('income', 'expense')),
    label VARCHAR(80) NOT NULL,
    color VARCHAR(20) NOT NULL DEFAULT '#94A3B8',
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_spending_custom_categories_group ON spending_custom_categories(spending_group_id, kind)`);
  await pool.query(`ALTER TABLE spending_expenses ADD COLUMN IF NOT EXISTS split_amounts JSONB`);
  // Verknuepfung zu einer echten Gruppe (groups). Wenn gesetzt, ist dies das
  // gemeinsame Budget DIESER Gruppe: Mitglieder = group_members, Owner-Rechte =
  // Gruppen-Owner/Admin. spending_members wird dann nicht genutzt.
  await pool.query(`ALTER TABLE spending_groups ADD COLUMN IF NOT EXISTS group_id INTEGER REFERENCES groups(id) ON DELETE CASCADE`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_spending_groups_group ON spending_groups(group_id) WHERE group_id IS NOT NULL`);
  // Pro-Nutzer-Budget-Freigabe fuer verknuepfte Gruppen-Budgets. Default =
  // KEIN Zugriff (keine Zeile) — so hat bei Neuaufnahme niemand faelschlich
  // Zugriff. Admins geben einzelne Mitglieder gezielt frei. Owner/Admins haben
  // immer Zugriff. An die ECHTE Gruppe gebunden (bleibt nach Re-Aktivierung).
  await pool.query(`CREATE TABLE IF NOT EXISTS group_budget_allowed (
    id SERIAL PRIMARY KEY,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(group_id, user_id)
  )`);
}

function sanitizeMonth(value) {
  if (!value) return null;
  const s = String(value).slice(0, 7);
  return /^\d{4}-\d{2}$/.test(s) ? s : null;
}

async function isOwner(pool, groupId, userId) {
  // Bei verknuepften Gruppen-Budgets zaehlen Gruppen-Owner/Admin als Owner.
  const r = await pool.query(
    `SELECT 1 FROM spending_groups WHERE id = $1 AND owner_id = $2
     UNION
     SELECT 1 FROM spending_groups sg JOIN group_members gm ON gm.group_id = sg.group_id
       WHERE sg.id = $1 AND sg.group_id IS NOT NULL AND gm.user_id = $2 AND gm.role IN ('owner','admin')`,
    [groupId, userId]
  );
  return r.rows.length > 0;
}

// Per-User-Budget-Zugriff bei verknuepften Gruppen-Budgets: blockiert, wenn der
// User ein NICHT-Admin-Mitglied ist und KEINE Freigabe (group_budget_allowed)
// hat. Default = blockiert (kein Eintrag). Owner/Admins sind nie blockiert.
async function isLinkedBudgetBlocked(pool, spendingGroupId, userId) {
  const r = await pool.query(
    `SELECT 1
       FROM spending_groups sg
       JOIN group_members gm ON gm.group_id = sg.group_id AND gm.user_id = $2
      WHERE sg.id = $1 AND sg.group_id IS NOT NULL
        AND gm.role NOT IN ('owner','admin')
        AND NOT EXISTS (
          SELECT 1 FROM group_budget_allowed a
          WHERE a.group_id = sg.group_id AND a.user_id = $2
        )`,
    [spendingGroupId, userId]
  );
  return r.rows.length > 0;
}

// Wie zuvor, aber direkt ueber die ECHTE Gruppen-ID (groups.id).
async function isRealGroupBudgetBlocked(pool, realGroupId, userId) {
  const r = await pool.query(
    `SELECT 1
       FROM group_members gm
      WHERE gm.group_id = $1 AND gm.user_id = $2
        AND gm.role NOT IN ('owner','admin')
        AND NOT EXISTS (
          SELECT 1 FROM group_budget_allowed a
          WHERE a.group_id = $1 AND a.user_id = $2
        )`,
    [realGroupId, userId]
  );
  return r.rows.length > 0;
}

async function isAcceptedMemberOrOwner(pool, groupId, userId) {
  const r = await pool.query(
    `SELECT 1 FROM spending_groups WHERE id = $1 AND owner_id = $2
     UNION
     SELECT 1 FROM spending_members WHERE spending_group_id = $1 AND user_id = $2 AND status = 'accepted'
     UNION
     SELECT 1 FROM spending_groups sg JOIN group_members gm ON gm.group_id = sg.group_id
       WHERE sg.id = $1 AND sg.group_id IS NOT NULL AND gm.user_id = $2`,
    [groupId, userId]
  );
  if (r.rows.length === 0) return false;
  // Verknuepftes Gruppen-Budget: Mitglieder ohne Freigabe haben standardmaessig
  // KEINEN Zugriff (nur Owner/Admins oder explizit freigegebene Mitglieder).
  if (await isLinkedBudgetBlocked(pool, groupId, userId)) return false;
  return true;
}

async function areFriends(pool, userA, userB) {
  const r = await pool.query(
    `SELECT 1 FROM friends
     WHERE status = 'accepted'
       AND ((user_id = $1 AND friend_id = $2) OR (user_id = $2 AND friend_id = $1))`,
    [userA, userB]
  );
  return r.rows.length > 0;
}

async function loadGroupDetail(pool, groupId, userId) {
  const groupRes = await pool.query(
    `SELECT g.id, g.name, g.owner_id, g.created_at, g.group_id AS linked_group_id,
            u.name AS owner_name, u.email AS owner_email, u.avatar_color AS owner_avatar_color, u.avatar_url AS owner_avatar_url
     FROM spending_groups g
     JOIN users u ON u.id = g.owner_id
     WHERE g.id = $1`,
    [groupId]
  );
  if (groupRes.rows.length === 0) return null;
  const group = groupRes.rows[0];
  const isLinked = group.linked_group_id != null;

  // Mitglieder: bei verknuepftem Gruppen-Budget aus group_members, sonst aus
  // spending_members. Form bleibt gleich (id, user_id, status, name, avatar...).
  const membersRes = isLinked
    ? await pool.query(
        `SELECT gm.id, gm.user_id, 'accepted' AS status, NULL::int AS invited_by, gm.joined_at, gm.role,
                (a.user_id IS NOT NULL OR gm.role IN ('owner','admin')) AS budget_allowed,
                u.name, u.email, u.avatar_color, u.avatar_url
         FROM group_members gm
         JOIN users u ON u.id = gm.user_id
         LEFT JOIN group_budget_allowed a ON a.group_id = gm.group_id AND a.user_id = gm.user_id
         WHERE gm.group_id = $1
         ORDER BY gm.joined_at ASC`,
        [group.linked_group_id]
      )
    : await pool.query(
        `SELECT m.id, m.user_id, m.status, m.invited_by, m.joined_at,
                true AS budget_allowed,
                u.name, u.email, u.avatar_color, u.avatar_url
         FROM spending_members m
         JOIN users u ON u.id = m.user_id
         WHERE m.spending_group_id = $1
         ORDER BY m.joined_at ASC`,
        [groupId]
      );

  const entriesRes = await pool.query(
    `SELECT e.id, e.user_id, e.kind, e.category, e.amount, e.description, e.created_at,
            e.recurrence, e.entry_date, e.recurrence_end, e.split_amounts,
            u.name AS user_name, u.avatar_color AS user_avatar_color
     FROM spending_expenses e
     JOIN users u ON u.id = e.user_id
     WHERE e.spending_group_id = $1
     ORDER BY COALESCE(e.entry_date, e.created_at::DATE) DESC, e.created_at DESC`,
    [groupId]
  );

  const all = entriesRes.rows.map((row) => ({
    ...row,
    amount: Number(row.amount),
    split_amounts: row.split_amounts || null,
  }));

  // Custom Categories der Gruppe laden
  const catRes = await pool.query(
    `SELECT id, kind, label, color, created_by, created_at
     FROM spending_custom_categories
     WHERE spending_group_id = $1
     ORDER BY created_at ASC`,
    [groupId]
  );

  // Overrides fuer alle Eintraege dieser Gruppe laden
  const entryIds = all.map((e) => e.id);
  let overrides = [];
  if (entryIds.length > 0) {
    const ovRes = await pool.query(
      `SELECT id, entry_id, override_month, kind, amount, created_by, created_at
       FROM spending_overrides
       WHERE entry_id = ANY($1)`,
      [entryIds]
    );
    overrides = ovRes.rows.map((row) => ({
      ...row,
      amount: row.amount != null ? Number(row.amount) : null,
    }));
  }

  // is_owner = darf Budget/Mitglieder verwalten. Bei Gruppen-Budget: Gruppen-Owner/Admin.
  let isOwnerFlag = group.owner_id === userId;
  if (isLinked) {
    const me = membersRes.rows.find((m) => Number(m.user_id) === Number(userId));
    isOwnerFlag = !!(me && (me.role === 'owner' || me.role === 'admin'));
  }

  return {
    ...group,
    is_owner: isOwnerFlag,
    is_linked_group: isLinked,
    members: membersRes.rows,
    expenses: all.filter((e) => (e.kind || 'expense') === 'expense'),
    incomes: all.filter((e) => e.kind === 'income'),
    overrides,
    custom_categories: catRes.rows,
  };
}

async function loadPendingGroupInfo(pool, groupId, userId) {
  const groupRes = await pool.query(
    `SELECT g.id, g.name, g.owner_id, g.created_at,
            u.name AS owner_name, u.email AS owner_email, u.avatar_color AS owner_avatar_color, u.avatar_url AS owner_avatar_url
     FROM spending_groups g
     JOIN users u ON u.id = g.owner_id
     WHERE g.id = $1`,
    [groupId]
  );
  if (groupRes.rows.length === 0) return null;

  return {
    ...groupRes.rows[0],
    my_status: 'pending',
    is_owner: false,
    members: [],
    expenses: [],
    incomes: [],
    overrides: [],
    custom_categories: [],
  };
}

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();

  const user = verifyToken(req);
  if (!user) return res.status(401).json({ error: 'Nicht autorisiert' });

  const subPath = req.query.__path || '';
  const segments = subPath.split('/').filter(Boolean);
  const pool = getPool();

  try {
    await ensureTables(pool);
  } catch (err) {
    console.warn('[spending] ensureTables warn:', err.message);
  }

  try {
    // Hilfsfunktion: prueft Gruppen-Mitgliedschaft + Rolle des Users.
    const loadRealGroup = async (realGroupId) => {
      const grp = await pool.query(
        `SELECT g.id, g.name, g.created_by, gm.role
           FROM groups g
           JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = $2
          WHERE g.id = $1 LIMIT 1`,
        [realGroupId, user.id]
      );
      return grp.rows[0] || null;
    };

    // GET /api/spending/for-group/:groupId — Budget einer echten Gruppe ABRUFEN.
    // Legt NICHTS an. Wenn noch nicht aktiviert: { group: null, can_activate }.
    if (segments[0] === 'for-group' && segments.length === 2 && req.method === 'GET') {
      const realGroupId = Number(segments[1]);
      if (!Number.isFinite(realGroupId)) return res.status(400).json({ error: 'Ungültige Gruppen-ID' });

      const g = await loadRealGroup(realGroupId);
      if (!g) return res.status(403).json({ error: 'Kein Zugriff auf diese Gruppe' });

      const isGroupAdmin = g.role === 'owner' || g.role === 'admin';
      // Pro-Nutzer-Sperre: Nicht-Admins ohne Budget-Zugriff bekommen eine
      // „gesperrt"-Antwort statt der Budget-Daten.
      if (!isGroupAdmin && await isRealGroupBudgetBlocked(pool, realGroupId, user.id)) {
        return res.json({ group: null, locked: true });
      }

      const existing = await pool.query('SELECT id FROM spending_groups WHERE group_id = $1 LIMIT 1', [realGroupId]);
      if (existing.rows.length === 0) {
        return res.json({ group: null, can_activate: isGroupAdmin });
      }
      const detail = await loadGroupDetail(pool, existing.rows[0].id, user.id);
      return res.json({ group: detail });
    }

    // POST /api/spending/for-group/:groupId/activate — Budget fuer die Gruppe AKTIVIEREN.
    // Nur Owner/Admin. Idempotent (find-or-create). owner_id = Gruppen-Owner,
    // damit Plan-Limits (budgetEntries) am Plan des Owners haengen.
    if (segments[0] === 'for-group' && segments.length === 3 && segments[2] === 'activate' && req.method === 'POST') {
      const realGroupId = Number(segments[1]);
      if (!Number.isFinite(realGroupId)) return res.status(400).json({ error: 'Ungültige Gruppen-ID' });

      const g = await loadRealGroup(realGroupId);
      if (!g) return res.status(403).json({ error: 'Kein Zugriff auf diese Gruppe' });
      if (!(g.role === 'owner' || g.role === 'admin')) {
        return res.status(403).json({ error: 'Nur Owner/Admin darf das Budget aktivieren' });
      }

      let spendingGroupId;
      const existing = await pool.query('SELECT id FROM spending_groups WHERE group_id = $1 LIMIT 1', [realGroupId]);
      if (existing.rows.length > 0) {
        spendingGroupId = existing.rows[0].id;
      } else {
        const ownerId = g.created_by || user.id;
        try {
          const created = await pool.query(
            `INSERT INTO spending_groups (name, owner_id, group_id) VALUES ($1, $2, $3) RETURNING id`,
            [String(g.name || 'Budget').slice(0, 120), ownerId, realGroupId]
          );
          spendingGroupId = created.rows[0].id;
        } catch (insErr) {
          const again = await pool.query('SELECT id FROM spending_groups WHERE group_id = $1 LIMIT 1', [realGroupId]);
          spendingGroupId = again.rows[0]?.id;
          if (!spendingGroupId) throw insErr;
        }
      }
      const detail = await loadGroupDetail(pool, spendingGroupId, user.id);
      return res.status(201).json({ group: detail });
    }

    // PUT /api/spending/for-group/:groupId/access/:userId — Budget-Zugriff eines
    // Mitglieds individuell erlauben/sperren (nur Owner/Admin). body: { allowed }.
    if (segments[0] === 'for-group' && segments.length === 4 && segments[2] === 'access' && req.method === 'PUT') {
      const realGroupId = Number(segments[1]);
      const targetUserId = Number(segments[3]);
      if (!Number.isFinite(realGroupId) || !Number.isFinite(targetUserId)) {
        return res.status(400).json({ error: 'Ungültige ID' });
      }

      const g = await loadRealGroup(realGroupId);
      if (!g) return res.status(403).json({ error: 'Kein Zugriff auf diese Gruppe' });
      if (!(g.role === 'owner' || g.role === 'admin')) {
        return res.status(403).json({ error: 'Nur Owner/Admin darf den Budget-Zugriff verwalten' });
      }

      // Zielnutzer muss Mitglied der Gruppe sein.
      const memRow = await pool.query(
        'SELECT role FROM group_members WHERE group_id = $1 AND user_id = $2',
        [realGroupId, targetUserId]
      );
      if (memRow.rows.length === 0) return res.status(404).json({ error: 'Mitglied nicht gefunden' });
      if (memRow.rows[0].role === 'owner' || memRow.rows[0].role === 'admin') {
        return res.status(400).json({ error: 'Owner/Admins haben immer Budget-Zugriff' });
      }

      const allowed = req.body?.allowed === true; // default: KEIN Zugriff
      if (allowed) {
        await pool.query(
          `INSERT INTO group_budget_allowed (group_id, user_id, created_by)
           VALUES ($1, $2, $3) ON CONFLICT (group_id, user_id) DO NOTHING`,
          [realGroupId, targetUserId, user.id]
        );
      } else {
        await pool.query(
          'DELETE FROM group_budget_allowed WHERE group_id = $1 AND user_id = $2',
          [realGroupId, targetUserId]
        );
      }

      const existing = await pool.query('SELECT id FROM spending_groups WHERE group_id = $1 LIMIT 1', [realGroupId]);
      const detail = existing.rows.length > 0
        ? await loadGroupDetail(pool, existing.rows[0].id, user.id)
        : null;
      return res.json({ group: detail, user_id: targetUserId, allowed });
    }

    // DELETE /api/spending/for-group/:groupId — Budget der Gruppe DEAKTIVIEREN.
    // Nur Owner/Admin. Loescht das spending_group (CASCADE entfernt Eintraege/
    // Kategorien/Overrides). Danach zeigt die Gruppe wieder die Aktivierungs-Karte.
    if (segments[0] === 'for-group' && segments.length === 2 && req.method === 'DELETE') {
      const realGroupId = Number(segments[1]);
      if (!Number.isFinite(realGroupId)) return res.status(400).json({ error: 'Ungültige Gruppen-ID' });

      const g = await loadRealGroup(realGroupId);
      if (!g) return res.status(403).json({ error: 'Kein Zugriff auf diese Gruppe' });
      if (!(g.role === 'owner' || g.role === 'admin')) {
        return res.status(403).json({ error: 'Nur Owner/Admin darf das Budget deaktivieren' });
      }
      await pool.query('DELETE FROM spending_groups WHERE group_id = $1', [realGroupId]);
      return res.json({ ok: true });
    }

    // GET /api/spending — liste alle Gruppen des Users (eigene + akzeptierte + offene Einladungen)
    if (segments.length === 0 && req.method === 'GET') {
      // Inklusive aktivierter GRUPPEN-Budgets (group_id gesetzt): erscheinen fuer
      // alle Gruppen-Mitglieder wie eigene Budgets, mit Gruppen-Mitgliederzahl.
      const result = await pool.query(
        `SELECT g.id, g.name, g.owner_id, g.created_at,
                g.group_id AS linked_group_id,
                (g.group_id IS NOT NULL) AS is_linked_group,
                (SELECT image_url FROM groups WHERE id = g.group_id) AS linked_group_image_url,
                (SELECT color FROM groups WHERE id = g.group_id) AS linked_group_color,
                CASE
                  WHEN g.owner_id = $1 OR g.group_id IS NOT NULL THEN 'accepted'
                  ELSE m.status
                END AS my_status,
                CASE
                  WHEN g.owner_id = $1 OR g.group_id IS NOT NULL OR m.status = 'accepted'
                    THEN CASE WHEN g.group_id IS NOT NULL
                              THEN (SELECT COUNT(*) FROM group_members gmc WHERE gmc.group_id = g.group_id)
                              ELSE COALESCE(member_counts.member_count, 0) END
                  ELSE NULL
                END AS member_count,
                CASE
                  WHEN g.owner_id = $1 OR g.group_id IS NOT NULL OR m.status = 'accepted'
                    THEN COALESCE(sums.total_expense, 0)::float ELSE NULL
                END AS total_amount,
                CASE
                  WHEN g.owner_id = $1 OR g.group_id IS NOT NULL OR m.status = 'accepted'
                    THEN COALESCE(sums.total_income, 0)::float ELSE NULL
                END AS total_income,
                u.name AS owner_name, u.avatar_color AS owner_avatar_color, u.avatar_url AS owner_avatar_url
         FROM spending_groups g
         LEFT JOIN spending_members m ON m.spending_group_id = g.id AND m.user_id = $1
         LEFT JOIN (
           SELECT spending_group_id, COUNT(*) + 1 AS member_count
           FROM spending_members WHERE status = 'accepted' GROUP BY spending_group_id
         ) member_counts ON member_counts.spending_group_id = g.id
         LEFT JOIN (
           SELECT spending_group_id,
                  SUM(CASE WHEN COALESCE(kind, 'expense') = 'expense' THEN amount ELSE 0 END) AS total_expense,
                  SUM(CASE WHEN kind = 'income' THEN amount ELSE 0 END) AS total_income
           FROM spending_expenses GROUP BY spending_group_id
         ) sums ON sums.spending_group_id = g.id
         JOIN users u ON u.id = g.owner_id
         WHERE
           (g.group_id IS NULL
             AND (g.owner_id = $1
               OR EXISTS (SELECT 1 FROM spending_members WHERE spending_group_id = g.id AND user_id = $1)))
           OR
           (g.group_id IS NOT NULL
             AND EXISTS (
               SELECT 1 FROM group_members gm
               WHERE gm.group_id = g.group_id AND gm.user_id = $1
                 AND (gm.role IN ('owner','admin')
                   OR EXISTS (
                     SELECT 1 FROM group_budget_allowed a
                     WHERE a.group_id = g.group_id AND a.user_id = $1
                   ))
             ))
         ORDER BY g.created_at DESC`,
        [user.id]
      );
      return res.json({ groups: result.rows });
    }

    // POST /api/spending — neue Gruppe anlegen
    if (segments.length === 0 && req.method === 'POST') {
      const { name } = req.body || {};
      const cleanName = String(name || '').trim().slice(0, 120);
      if (!cleanName) return res.status(400).json({ error: 'Name erforderlich' });

      const result = await pool.query(
        `INSERT INTO spending_groups (name, owner_id) VALUES ($1, $2) RETURNING *`,
        [cleanName, user.id]
      );
      return res.status(201).json({ group: result.rows[0] });
    }

    // GET /api/spending/:id — Detail
    if (segments.length === 1 && req.method === 'GET') {
      const groupId = Number(segments[0]);
      if (!Number.isFinite(groupId)) return res.status(400).json({ error: 'Ungültige ID' });
      const allowed = await isAcceptedMemberOrOwner(pool, groupId, user.id);
      if (!allowed) {
        const pending = await pool.query(
          `SELECT 1 FROM spending_members WHERE spending_group_id = $1 AND user_id = $2 AND status = 'pending'`,
          [groupId, user.id]
        );
        if (pending.rows.length === 0) return res.status(403).json({ error: 'Kein Zugriff' });

        const detail = await loadPendingGroupInfo(pool, groupId, user.id);
        if (!detail) return res.status(404).json({ error: 'Gruppe nicht gefunden' });
        return res.json({ group: detail });
      }
      const detail = await loadGroupDetail(pool, groupId, user.id);
      if (!detail) return res.status(404).json({ error: 'Gruppe nicht gefunden' });
      return res.json({ group: detail });
    }

    // DELETE /api/spending/:id — Owner loescht Gruppe
    if (segments.length === 1 && req.method === 'DELETE') {
      const groupId = Number(segments[0]);
      if (!Number.isFinite(groupId)) return res.status(400).json({ error: 'Ungültige ID' });
      const owner = await isOwner(pool, groupId, user.id);
      if (!owner) return res.status(403).json({ error: 'Nur der Owner darf löschen' });
      await pool.query('DELETE FROM spending_groups WHERE id = $1', [groupId]);
      return res.json({ success: true });
    }

    // POST /api/spending/:id/invite — Freund per E-Mail einladen
    if (segments.length === 2 && segments[1] === 'invite' && req.method === 'POST') {
      const groupId = Number(segments[0]);
      const { email, user_id: targetUserId } = req.body || {};
      if (!Number.isFinite(groupId)) return res.status(400).json({ error: 'Ungültige ID' });

      const owner = await isOwner(pool, groupId, user.id);
      const memberOk = owner || await isAcceptedMemberOrOwner(pool, groupId, user.id);
      if (!memberOk) return res.status(403).json({ error: 'Kein Zugriff' });

      let friend;
      if (targetUserId) {
        const r = await pool.query(
          'SELECT id, name, email, avatar_color, avatar_url FROM users WHERE id = $1',
          [targetUserId]
        );
        friend = r.rows[0];
      } else if (email) {
        const r = await pool.query(
          'SELECT id, name, email, avatar_color, avatar_url FROM users WHERE LOWER(email) = LOWER($1)',
          [String(email).trim()]
        );
        friend = r.rows[0];
      } else {
        return res.status(400).json({ error: 'E-Mail oder user_id erforderlich' });
      }

      if (!friend) return res.status(404).json({ error: 'Kein Nutzer mit dieser E-Mail gefunden' });
      if (friend.id === user.id) return res.status(400).json({ error: 'Du bist bereits dabei' });

      const friendsOk = await areFriends(pool, user.id, friend.id);
      if (!friendsOk) {
        return res.status(400).json({ error: 'Ihr seid noch nicht befreundet — sende erst eine Freundschaftsanfrage' });
      }

      const existing = await pool.query(
        'SELECT id, status FROM spending_members WHERE spending_group_id = $1 AND user_id = $2',
        [groupId, friend.id]
      );
      if (existing.rows.length > 0) {
        const s = existing.rows[0].status;
        if (s === 'accepted') return res.status(400).json({ error: 'Person ist bereits Mitglied' });
        if (s === 'pending') return res.status(400).json({ error: 'Einladung bereits gesendet' });
        // declined → erneut anbieten
        await pool.query(
          `UPDATE spending_members
             SET status = 'pending', invited_by = $1, joined_at = NOW()
             WHERE id = $2`,
          [user.id, existing.rows[0].id]
        );
      } else {
        await pool.query(
          `INSERT INTO spending_members (spending_group_id, user_id, status, invited_by)
           VALUES ($1, $2, 'pending', $3)`,
          [groupId, friend.id, user.id]
        );
      }

      return res.status(201).json({
        invited: {
          id: friend.id,
          name: friend.name,
          email: friend.email,
          avatar_color: friend.avatar_color,
        },
      });
    }

    // PATCH /api/spending/:id/accept — Einladung annehmen
    if (segments.length === 2 && segments[1] === 'accept' && req.method === 'PATCH') {
      const groupId = Number(segments[0]);
      const r = await pool.query(
        `UPDATE spending_members SET status = 'accepted'
         WHERE spending_group_id = $1 AND user_id = $2 AND status = 'pending'
         RETURNING *`,
        [groupId, user.id]
      );
      if (r.rows.length === 0) {
        const existing = await pool.query(
          'SELECT status FROM spending_members WHERE spending_group_id = $1 AND user_id = $2',
          [groupId, user.id]
        );
        if (existing.rows.length > 0) {
          const status = existing.rows[0].status;
          if (status === 'accepted') return res.status(400).json({ error: 'Einladung bereits angenommen' });
          if (status === 'declined') return res.status(400).json({ error: 'Einladung wurde abgelehnt' });
        }
        return res.status(404).json({ error: 'Einladung nicht gefunden' });
      }
      return res.json({ success: true });
    }

    // PATCH /api/spending/:id/decline — Einladung ablehnen
    if (segments.length === 2 && segments[1] === 'decline' && req.method === 'PATCH') {
      const groupId = Number(segments[0]);
      const r = await pool.query(
        `UPDATE spending_members SET status = 'declined'
         WHERE spending_group_id = $1 AND user_id = $2 AND status = 'pending'
         RETURNING *`,
        [groupId, user.id]
      );
      if (r.rows.length === 0) return res.status(404).json({ error: 'Einladung nicht gefunden' });
      return res.json({ success: true });
    }

    // DELETE /api/spending/:id/leave — Gruppe verlassen
    if (segments.length === 2 && segments[1] === 'leave' && req.method === 'DELETE') {
      const groupId = Number(segments[0]);
      const owner = await isOwner(pool, groupId, user.id);
      if (owner) return res.status(400).json({ error: 'Owner muss die Gruppe löschen, nicht verlassen' });
      await pool.query(
        'DELETE FROM spending_members WHERE spending_group_id = $1 AND user_id = $2',
        [groupId, user.id]
      );
      return res.json({ success: true });
    }

    // DELETE /api/spending/:id/members/:userId — Mitglied entfernen (nur Owner)
    if (segments.length === 3 && segments[1] === 'members' && req.method === 'DELETE') {
      const groupId = Number(segments[0]);
      const targetUserId = Number(segments[2]);
      const owner = await isOwner(pool, groupId, user.id);
      if (!owner) return res.status(403).json({ error: 'Nur der Owner darf entfernen' });
      if (targetUserId === user.id) return res.status(400).json({ error: 'Du kannst dich nicht selbst entfernen' });
      await pool.query(
        'DELETE FROM spending_members WHERE spending_group_id = $1 AND user_id = $2',
        [groupId, targetUserId]
      );
      return res.json({ success: true });
    }

    // POST /api/spending/:id/entries — Eintrag hinzufuegen (income | expense)
    // (Alias /expenses bleibt fuer Rueckwaertskompatibilitaet erhalten.)
    if (segments.length === 2 && (segments[1] === 'entries' || segments[1] === 'expenses') && req.method === 'POST') {
      const groupId = Number(segments[0]);
      const {
        kind = 'expense', category, amount, description,
        recurrence = 'none', entry_date, recurrence_end,
        payer_user_id, split_amounts,
      } = req.body || {};
      if (!Number.isFinite(groupId)) return res.status(400).json({ error: 'Ungültige ID' });
      if (!ALLOWED_KINDS.has(String(kind))) return res.status(400).json({ error: 'Art ungültig' });
      const catOk = await validateCategoryForKind(pool, groupId, kind, category);
      if (!catOk) return res.status(400).json({ error: 'Kategorie ungültig' });
      if (!ALLOWED_RECURRENCES.has(String(recurrence))) {
        return res.status(400).json({ error: 'Wiederholung ungültig' });
      }
      const amt = Number(amount);
      if (!Number.isFinite(amt) || amt < 0 || amt > 10_000_000) {
        return res.status(400).json({ error: 'Betrag ungültig' });
      }

      const allowed = await isAcceptedMemberOrOwner(pool, groupId, user.id);
      if (!allowed) return res.status(403).json({ error: 'Kein Zugriff' });

      // Plan-Gate: Budget-Eintraege-Limit. Das Budget gehoert dem Owner, daher
      // richtet sich die Drosselung nach dessen Plan (Free gedrosselt, Pro/Team
      // unbegrenzt). Bestand bleibt, nur das Hinzufuegen ueber dem Limit wird geblockt.
      const ownerRow = await pool.query('SELECT owner_id FROM spending_groups WHERE id = $1', [groupId]);
      const budgetOwnerId = ownerRow.rows[0]?.owner_id;
      if (budgetOwnerId) {
        const ownerPlan = await getUserPlan(pool, budgetOwnerId);
        const maxEntries = getLimit(ownerPlan, 'budgetEntries');
        if (Number.isFinite(maxEntries)) {
          const cnt = await pool.query(
            'SELECT COUNT(*)::int AS c FROM spending_expenses WHERE spending_group_id = $1',
            [groupId]
          );
          if (cnt.rows[0].c >= maxEntries) {
            return paymentRequired(res, {
              feature: 'budgetEntries',
              message: `Im Free-Plan sind max. ${maxEntries} Budget-Einträge pro Budget möglich. Upgrade auf Pro für unbegrenztes Budget.`,
            });
          }
        }
      }

      // Payer: optional, default = caller. Muss Group-Member sein.
      let payerId = user.id;
      if (payer_user_id != null) {
        const pid = Number(payer_user_id);
        if (!Number.isFinite(pid)) return res.status(400).json({ error: 'payer_user_id ungültig' });
        const memOk = await isGroupMember(pool, groupId, pid);
        if (!memOk) return res.status(400).json({ error: 'Payer ist kein Group-Member' });
        payerId = pid;
      }

      // Split validieren (nur bei Ausgaben sinnvoll, bei Einnahmen ignoriert)
      let splitVal = null;
      if (kind === 'expense' && split_amounts) {
        const sv = await validateSplit(pool, groupId, amt, split_amounts, payerId);
        if (!sv.ok) return res.status(400).json({ error: sv.error });
        splitVal = sv.value;
      }

      const entryDate = sanitizeDate(entry_date) || new Date().toISOString().slice(0, 10);
      const recEnd = sanitizeDate(recurrence_end);

      const result = await pool.query(
        `INSERT INTO spending_expenses
           (spending_group_id, user_id, kind, category, amount, description,
            recurrence, entry_date, recurrence_end, split_amounts)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING id, user_id, kind, category, amount, description,
                   recurrence, entry_date, recurrence_end, split_amounts, created_at`,
        [
          groupId, payerId, kind, category, amt,
          String(description || '').slice(0, 500),
          recurrence, entryDate, recEnd,
          splitVal ? JSON.stringify(splitVal) : null,
        ]
      );
      const row = result.rows[0];
      return res.status(201).json({
        entry: { ...row, amount: Number(row.amount), split_amounts: row.split_amounts || null },
      });
    }

    // PUT /api/spending/:id/entries/:id — Eintrag bearbeiten
    if (segments.length === 3 && (segments[1] === 'entries' || segments[1] === 'expenses') && req.method === 'PUT') {
      const groupId = Number(segments[0]);
      const entryId = Number(segments[2]);
      const {
        kind, category, amount, description,
        recurrence, entry_date, recurrence_end,
        payer_user_id, split_amounts,
      } = req.body || {};

      // Gesperrte Mitglieder (Pro-User-Budget-Sperre) duerfen nichts aendern.
      if (await isLinkedBudgetBlocked(pool, groupId, user.id)) {
        return res.status(403).json({ error: 'Kein Budget-Zugriff' });
      }
      // Berechtigung: eigener Eintrag oder Owner
      const owner = await isOwner(pool, groupId, user.id);
      const ownCheck = await pool.query(
        `SELECT user_id FROM spending_expenses WHERE id = $1 AND spending_group_id = $2`,
        [entryId, groupId]
      );
      if (ownCheck.rows.length === 0) return res.status(404).json({ error: 'Eintrag nicht gefunden' });
      if (!owner && ownCheck.rows[0].user_id !== user.id) {
        return res.status(403).json({ error: 'Kein Zugriff' });
      }

      // Validierung
      if (!ALLOWED_KINDS.has(String(kind))) return res.status(400).json({ error: 'Art ungültig' });
      const catOk = await validateCategoryForKind(pool, groupId, kind, category);
      if (!catOk) return res.status(400).json({ error: 'Kategorie ungültig' });
      if (!ALLOWED_RECURRENCES.has(String(recurrence))) return res.status(400).json({ error: 'Wiederholung ungültig' });
      const amt = Number(amount);
      if (!Number.isFinite(amt) || amt < 0 || amt > 10_000_000) return res.status(400).json({ error: 'Betrag ungültig' });

      // Payer (optional ueberschreiben)
      let payerId = ownCheck.rows[0].user_id;
      if (payer_user_id != null) {
        const pid = Number(payer_user_id);
        if (!Number.isFinite(pid)) return res.status(400).json({ error: 'payer_user_id ungültig' });
        const memOk = await isGroupMember(pool, groupId, pid);
        if (!memOk) return res.status(400).json({ error: 'Payer ist kein Group-Member' });
        payerId = pid;
      }

      // Split validieren
      let splitVal = null;
      if (kind === 'expense' && split_amounts) {
        const sv = await validateSplit(pool, groupId, amt, split_amounts, payerId);
        if (!sv.ok) return res.status(400).json({ error: sv.error });
        splitVal = sv.value;
      }

      const entryDate = sanitizeDate(entry_date) || new Date().toISOString().slice(0, 10);
      const recEnd = sanitizeDate(recurrence_end);

      const result = await pool.query(
        `UPDATE spending_expenses
            SET kind = $1, category = $2, amount = $3, description = $4,
                recurrence = $5, entry_date = $6, recurrence_end = $7,
                user_id = $8, split_amounts = $9
          WHERE id = $10 AND spending_group_id = $11
       RETURNING id, user_id, kind, category, amount, description,
                 recurrence, entry_date, recurrence_end, split_amounts, created_at`,
        [
          kind, category, amt, String(description || '').slice(0, 500),
          recurrence, entryDate, recEnd,
          payerId, splitVal ? JSON.stringify(splitVal) : null,
          entryId, groupId,
        ]
      );
      const row = result.rows[0];
      return res.json({
        entry: { ...row, amount: Number(row.amount), split_amounts: row.split_amounts || null },
      });
    }

    // DELETE /api/spending/:id/entries/:id (Alias: /expenses/:id)
    if (segments.length === 3 && (segments[1] === 'entries' || segments[1] === 'expenses') && req.method === 'DELETE') {
      const groupId = Number(segments[0]);
      const expenseId = Number(segments[2]);
      if (await isLinkedBudgetBlocked(pool, groupId, user.id)) {
        return res.status(403).json({ error: 'Kein Budget-Zugriff' });
      }
      const owner = await isOwner(pool, groupId, user.id);
      const where = owner
        ? 'id = $1 AND spending_group_id = $2'
        : 'id = $1 AND spending_group_id = $2 AND user_id = $3';
      const params = owner ? [expenseId, groupId] : [expenseId, groupId, user.id];
      const r = await pool.query(`DELETE FROM spending_expenses WHERE ${where} RETURNING id`, params);
      if (r.rows.length === 0) return res.status(404).json({ error: 'Ausgabe nicht gefunden' });
      return res.json({ success: true });
    }

    // POST /api/spending/:id/entries/:id/override — Skip oder Custom-Amount fuer einen Monat
    if (segments.length === 4 && (segments[1] === 'entries' || segments[1] === 'expenses') && segments[3] === 'override' && req.method === 'POST') {
      const groupId = Number(segments[0]);
      const entryId = Number(segments[2]);
      const { month, kind = 'skip', amount } = req.body || {};

      const monthStr = sanitizeMonth(month);
      if (!monthStr) return res.status(400).json({ error: 'Monat ungültig (Format YYYY-MM)' });
      if (!['skip', 'amount'].includes(kind)) return res.status(400).json({ error: 'Override-Art ungültig' });

      // Eintrag muss zur Gruppe gehoeren + User Berechtigung
      const owner = await isOwner(pool, groupId, user.id);
      const ownCheck = await pool.query(
        `SELECT user_id, recurrence FROM spending_expenses WHERE id = $1 AND spending_group_id = $2`,
        [entryId, groupId]
      );
      if (ownCheck.rows.length === 0) return res.status(404).json({ error: 'Eintrag nicht gefunden' });
      if (!owner && ownCheck.rows[0].user_id !== user.id) return res.status(403).json({ error: 'Kein Zugriff' });
      if (ownCheck.rows[0].recurrence === 'none') {
        return res.status(400).json({ error: 'Overrides nur für wiederkehrende Einträge' });
      }

      let amt = null;
      if (kind === 'amount') {
        amt = Number(amount);
        if (!Number.isFinite(amt) || amt < 0 || amt > 10_000_000) {
          return res.status(400).json({ error: 'Betrag ungültig' });
        }
      }

      const result = await pool.query(
        `INSERT INTO spending_overrides (entry_id, override_month, kind, amount, created_by)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (entry_id, override_month) DO UPDATE
           SET kind = EXCLUDED.kind, amount = EXCLUDED.amount, created_by = EXCLUDED.created_by, created_at = NOW()
         RETURNING id, entry_id, override_month, kind, amount, created_at`,
        [entryId, monthStr, kind, amt, user.id]
      );
      const row = result.rows[0];
      return res.json({ override: { ...row, amount: row.amount != null ? Number(row.amount) : null } });
    }

    // DELETE /api/spending/:id/entries/:id/override?month=YYYY-MM — Override aufheben
    if (segments.length === 4 && (segments[1] === 'entries' || segments[1] === 'expenses') && segments[3] === 'override' && req.method === 'DELETE') {
      const groupId = Number(segments[0]);
      const entryId = Number(segments[2]);
      const monthStr = sanitizeMonth(req.query.month);
      if (!monthStr) return res.status(400).json({ error: 'Monat ungültig' });

      const owner = await isOwner(pool, groupId, user.id);
      const ownCheck = await pool.query(
        `SELECT user_id FROM spending_expenses WHERE id = $1 AND spending_group_id = $2`,
        [entryId, groupId]
      );
      if (ownCheck.rows.length === 0) return res.status(404).json({ error: 'Eintrag nicht gefunden' });
      if (!owner && ownCheck.rows[0].user_id !== user.id) return res.status(403).json({ error: 'Kein Zugriff' });

      await pool.query(
        `DELETE FROM spending_overrides WHERE entry_id = $1 AND override_month = $2`,
        [entryId, monthStr]
      );
      return res.json({ success: true });
    }

    // POST /api/spending/:id/categories — Benutzerdefinierte Kategorie hinzufuegen
    if (segments.length === 2 && segments[1] === 'categories' && req.method === 'POST') {
      const groupId = Number(segments[0]);
      const { kind, label, color } = req.body || {};
      if (!Number.isFinite(groupId)) return res.status(400).json({ error: 'Ungültige ID' });
      if (!['income', 'expense'].includes(String(kind))) return res.status(400).json({ error: 'Kind ungültig' });
      const cleanLabel = String(label || '').trim().slice(0, 80);
      if (!cleanLabel) return res.status(400).json({ error: 'Label erforderlich' });
      const cleanColor = normalizeHexColor(color, '#94A3B8');

      const allowed = await isAcceptedMemberOrOwner(pool, groupId, user.id);
      if (!allowed) return res.status(403).json({ error: 'Kein Zugriff' });

      const result = await pool.query(
        `INSERT INTO spending_custom_categories
           (spending_group_id, kind, label, color, created_by)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, kind, label, color, created_by, created_at`,
        [groupId, kind, cleanLabel, cleanColor, user.id]
      );
      const row = result.rows[0];
      return res.status(201).json({ category: row });
    }

    // PATCH /api/spending/:id/categories/:id — Benutzerdefinierte Kategorie aktualisieren
    if (segments.length === 3 && segments[1] === 'categories' && req.method === 'PATCH') {
      const groupId = Number(segments[0]);
      const categoryId = Number(segments[2]);
      if (!Number.isFinite(groupId) || !Number.isFinite(categoryId)) {
        return res.status(400).json({ error: 'Ungültige ID' });
      }
      const { label, color } = req.body || {};
      const cleanLabel = String(label || '').trim().slice(0, 80);
      if (!cleanLabel) return res.status(400).json({ error: 'Label erforderlich' });
      const cleanColor = normalizeHexColor(color, '#94A3B8');

      const allowed = await isAcceptedMemberOrOwner(pool, groupId, user.id);
      if (!allowed) return res.status(403).json({ error: 'Kein Zugriff' });

      const r = await pool.query(
        `UPDATE spending_custom_categories
            SET label = $1, color = $2
          WHERE id = $3 AND spending_group_id = $4
       RETURNING id, kind, label, color, created_by, created_at`,
        [cleanLabel, cleanColor, categoryId, groupId]
      );
      if (r.rows.length === 0) return res.status(404).json({ error: 'Kategorie nicht gefunden' });
      return res.json({ category: r.rows[0] });
    }

    // DELETE /api/spending/:id/categories/:id — Benutzerdefinierte Kategorie loeschen
    if (segments.length === 3 && segments[1] === 'categories' && req.method === 'DELETE') {
      const groupId = Number(segments[0]);
      const categoryId = Number(segments[2]);
      if (!Number.isFinite(groupId) || !Number.isFinite(categoryId)) {
        return res.status(400).json({ error: 'Ungültige ID' });
      }

      const allowed = await isAcceptedMemberOrOwner(pool, groupId, user.id);
      if (!allowed) return res.status(403).json({ error: 'Kein Zugriff' });

      const r = await pool.query(
        `DELETE FROM spending_custom_categories
         WHERE id = $1 AND spending_group_id = $2
         RETURNING id`,
        [categoryId, groupId]
      );
      if (r.rows.length === 0) return res.status(404).json({ error: 'Kategorie nicht gefunden' });
      return res.json({ success: true });
    }

    return res.status(404).json({ error: 'Route nicht gefunden' });
  } catch (err) {
    console.error('Spending API error:', err);
    return res.status(500).json({ error: 'Serverfehler' });
  }
};
