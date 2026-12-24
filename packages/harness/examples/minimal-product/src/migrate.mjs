import { log, openPool, secret } from './config.mjs';
import { migrations, pending } from './migrations.mjs';

// Long statements are legitimate here; waiting on a lock held by the running version is not.
const pool = openPool('OWNER_PASSWORD', 1, { statement_timeout: 0, lock_timeout: 5_000 }), client = await pool.connect();
try {
  await client.query("SELECT pg_advisory_lock(hashtextextended('minimal-product-migrations',0))");
  await client.exec('CREATE TABLE IF NOT EXISTS app_schema_migration (name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT clock_timestamp())');
  const { rows } = await client.query('SELECT name,sha256 FROM app_schema_migration');
  const todo = pending(rows);
  for (const { name, sql, sha256 } of todo) {
    await client.query('BEGIN');
    await client.exec(sql);
    await client.query('INSERT INTO app_schema_migration (name,sha256) VALUES ($1,$2)', [name, sha256]);
    await client.query('COMMIT');
    log('migration_applied', { name });
  }
  // The runtime role owns nothing and cannot delete. Tables are listed one by one so that a new table starts without
  // write access; ledger and replay audit are append-only.
  const mutable = ['product_payment_inbox_v1', 'product_payment_state_v1', 'product_purchase_intent_v1', 'product_checkout_v1', 'app_sim_object', 'product_outbox_v1', 'product_usage_counter_v1', 'product_usage_reservation_v1', 'app_worker_heartbeat'];
  const appendOnly = ['product_ledger_entry_v1', 'product_ledger_settlement_v1', 'product_payment_inbox_replay_v1', 'product_outbox_replay_v1', 'app_tenant', 'app_report', 'app_received_event', 'app_limit_notice'];
  const password = secret('RUNTIME_PASSWORD');
  if (!/^[0-9a-f]+$/.test(password)) throw new Error('runtime password must be hexadecimal');
  if (!(await client.query("SELECT 1 FROM pg_roles WHERE rolname='app_runtime'")).rows.length) await client.exec('CREATE ROLE app_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE');
  await client.exec(`ALTER ROLE app_runtime PASSWORD '${password}';
    GRANT USAGE ON SCHEMA public TO app_runtime;
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM app_runtime;
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO app_runtime;
    GRANT INSERT,UPDATE ON ${mutable.join(',')} TO app_runtime;
    GRANT INSERT ON ${appendOnly.join(',')} TO app_runtime;`);
  const names = new Set(migrations.map(x => x.name));
  log('migrations_ready', { applied: todo.length, ahead: rows.filter(x => !names.has(x.name)).length });
} finally { client.release(); await pool.end(); }
