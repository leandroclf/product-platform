import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const migrations = new URL('../../migrations/', import.meta.url);

/** Real server when TEST_DATABASE_URL is set; otherwise PGlite, which has a single backend.
 * Tests that need independent sessions must skip when `concurrent` is false. */
export async function openDatabase(files) {
  const database = process.env.TEST_DATABASE_URL ? await server() : await embedded();
  try { for (const file of files) await database.exec(await readFile(new URL(file, migrations), 'utf8')); }
  // An open pool would keep the test process alive and hide the failure.
  catch (error) { await database.destroy(); throw error; }
  return database;
}

function wrap(pool, loseCommit) {
  return { async connect() {
    const client = await pool.connect();
    return { release: () => client.release(), query: async (sql, values) => {
      const result = await client.query(sql, values);
      if (sql === 'COMMIT' && loseCommit()) throw new Error('synthetic lost acknowledgement');
      return result;
    } };
  } };
}

async function server() {
  const { Pool, parseDatabaseUrl } = await import('../../examples/minimal-product/src/pg-wire.mjs');
  const options = parseDatabaseUrl(process.env.TEST_DATABASE_URL), name = 'test_' + randomBytes(6).toString('hex');
  const admin = new Pool({ ...options, max: 1 });
  await admin.query(`CREATE DATABASE ${name}`);
  const open = () => new Pool({ ...options, database: name, max: 20 });
  let pool = open();
  return {
    concurrent: true,
    pool: (loseCommit = () => false) => wrap({ connect: () => pool.connect() }, loseCommit),
    query: (sql, values) => pool.query(sql, values),
    async exec(sql) { const client = await pool.connect(); try { await client.exec(sql); } finally { client.release(); } },
    async reopen() { await pool.end(); pool = open(); },
    async destroy() { await pool.end(); await admin.query(`DROP DATABASE ${name} WITH (FORCE)`); await admin.end(); },
  };
}

async function embedded() {
  const { PGlite } = await import('@electric-sql/pglite');
  const dir = await mkdtemp(join(tmpdir(), 'harness-'));
  let db = new PGlite(dir); await db.waitReady;
  let tail = Promise.resolve();
  // Serializing leases models a one-connection pool, not multi-host locking.
  const single = { async connect() {
    const previous = tail; let unlock; tail = new Promise(resolve => { unlock = resolve; });
    await previous;
    return { query: (sql, values) => db.query(sql, values), release: unlock };
  } };
  return {
    concurrent: false,
    pool: (loseCommit = () => false) => wrap(single, loseCommit),
    query: (sql, values) => db.query(sql, values),
    exec: sql => db.exec(sql),
    async reopen() { await db.close(); db = new PGlite(dir); await db.waitReady; },
    async destroy() { await db.close(); await rm(dir, { recursive: true, force: true }); },
  };
}
