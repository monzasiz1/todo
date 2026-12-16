// Schema-Hilfen fuer Serverless-Cold-Starts.
//
// Problem: Viele Endpoints haben ihr Schema "lazy" per CREATE/ALTER ... IF NOT
// EXISTS angelegt — pro Function-Instanz, teils alle 5-10 Minuten, teils bei
// JEDEM Request. ALTER TABLE holt sich auch dann einen ACCESS-EXCLUSIVE-Lock,
// wenn die Spalte schon existiert. Bei vielen gleichzeitigen Instanzen (1000+
// Nutzer) stauen sich dadurch Anfragen auf users/tasks/notes, und PostgREST/
// Realtime laden bei jeder DDL ihren Schema-Cache neu.
//
// Loesung: Jede Migration bekommt einen festen Schluessel. Ausgefuehrte
// Schluessel stehen in app_schema_marks. Eine Instanz liest die Liste beim
// ersten Bedarf EINMAL (ein billiges SELECT) und ueberspringt danach alles,
// was schon gelaufen ist. Neue Spalten => neuen Schluessel vergeben (z. B.
// "...v2"), sonst laeuft die Aenderung nie.

const MARK_TABLE = 'app_schema_marks';

let marksPromise = null;
const inflight = new Map();

async function loadMarks(pool) {
  try {
    const { rows } = await pool.query(`SELECT key FROM ${MARK_TABLE}`);
    return new Set(rows.map((r) => r.key));
  } catch (err) {
    if (err && err.code === '42P01') {
      await pool.query(
        `CREATE TABLE IF NOT EXISTS ${MARK_TABLE} (
           key TEXT PRIMARY KEY,
           applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
         )`
      );
      return new Set();
    }
    throw err;
  }
}

function getMarks(pool) {
  if (!marksPromise) {
    marksPromise = loadMarks(pool).catch((err) => {
      marksPromise = null;
      throw err;
    });
  }
  return marksPromise;
}

// Fuehrt fn() genau einmal pro Datenbank aus (nicht pro Instanz).
// Wirft, wenn fn() wirft — der Schluessel wird dann nicht gesetzt und der
// naechste Aufruf versucht es erneut.
async function ensureSchemaOnce(pool, key, fn) {
  const marks = await getMarks(pool);
  if (marks.has(key)) return;
  if (!inflight.has(key)) {
    const run = (async () => {
      try {
        await fn();
        await pool.query(
          `INSERT INTO ${MARK_TABLE} (key) VALUES ($1) ON CONFLICT (key) DO NOTHING`,
          [key]
        );
        marks.add(key);
      } finally {
        inflight.delete(key);
      }
    })();
    inflight.set(key, run);
  }
  return inflight.get(key);
}

// Fuer bestehende ensure*-Funktionen mit eigenem try/catch:
//   if (await isSchemaMarked(pool, KEY)) return;  ...DDL...  await markSchema(pool, KEY);
async function isSchemaMarked(pool, key) {
  const marks = await getMarks(pool);
  return marks.has(key);
}

async function markSchema(pool, key) {
  await pool.query(
    `INSERT INTO ${MARK_TABLE} (key) VALUES ($1) ON CONFLICT (key) DO NOTHING`,
    [key]
  );
  const marks = await getMarks(pool);
  marks.add(key);
}

// ── Existenz-Pruefungen (statt information_schema bei jedem Request) ──────
// Ein "ja" gilt fuer die Lebensdauer der Instanz (Tabellen/Spalten werden in
// Prod nicht geloescht), ein "nein" wird nach 10 Minuten neu geprueft.
const NEGATIVE_TTL_MS = 10 * 60 * 1000;
const existsCache = new Map();

async function cachedExists(pool, cacheKey, sql, params) {
  const hit = existsCache.get(cacheKey);
  if (hit && (hit.value || Date.now() - hit.at < NEGATIVE_TTL_MS)) return hit.value;
  const { rows } = await pool.query(sql, params);
  const value = !!rows[0]?.ok;
  existsCache.set(cacheKey, { value, at: Date.now() });
  return value;
}

function hasTable(pool, table) {
  return cachedExists(
    pool,
    `t:${table}`,
    `SELECT to_regclass($1) IS NOT NULL AS ok`,
    [`public.${table}`]
  );
}

function hasColumn(pool, table, column) {
  return cachedExists(
    pool,
    `c:${table}.${column}`,
    `SELECT EXISTS (
       SELECT 1 FROM pg_attribute
        WHERE attrelid = to_regclass($1)
          AND attname = $2
          AND NOT attisdropped
          AND attnum > 0
     ) AS ok`,
    [`public.${table}`, column]
  );
}

module.exports = { ensureSchemaOnce, isSchemaMarked, markSchema, hasTable, hasColumn };
