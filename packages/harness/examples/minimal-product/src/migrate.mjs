import { environment, log, openPool, productId, secret } from './config.mjs';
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
  const mutable = ['product_payment_inbox_v1', 'product_payment_state_v1', 'product_purchase_intent_v1', 'product_checkout_v1', 'product_invoice_v1', 'product_invoice_request_v1', 'product_api_key_v1', 'product_rate_window_v1', 'app_sim_object', 'product_outbox_v1', 'product_usage_counter_v1', 'product_usage_reservation_v1', 'app_worker_heartbeat'];
  const appendOnly = ['product_ledger_entry_v1', 'product_ledger_settlement_v1', 'product_payment_inbox_replay_v1', 'product_outbox_replay_v1', 'product_audit_v1', 'app_tenant', 'app_tenant_closure', 'app_report', 'app_received_event', 'app_limit_notice'];
  // Keys created before key management, or by an older version after a rollback, become manageable here.
  await client.query(`INSERT INTO product_api_key_v1 (product_id,environment,key_id,tenant_id,secret_sha256,role,label)
    SELECT $1,$2,'legacy-'||md5(t.tenant_id),t.tenant_id,t.api_key_sha256,'owner','original' FROM app_tenant t
    WHERE t.api_key_sha256 ~ '^[0-9a-f]{64}$' AND NOT EXISTS (SELECT 1 FROM product_api_key_v1 k WHERE k.product_id=$1 AND k.environment=$2 AND k.tenant_id=t.tenant_id AND k.secret_sha256=t.api_key_sha256)
    ON CONFLICT DO NOTHING`, [productId, environment]);
  // Retention is the only task that deletes, and it runs with its own role.
  const deletable = ['product_payment_inbox_v1', 'product_outbox_v1', 'product_rate_window_v1'];
  for (const [role, name] of [['app_runtime', 'RUNTIME_PASSWORD'], ['app_maintenance', 'MAINTENANCE_PASSWORD']]) {
    const password = secret(name);
    if (!/^[0-9a-f]+$/.test(password)) throw new Error('role password must be hexadecimal');
    if (!(await client.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).rows.length) await client.exec(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE`);
    await client.exec(`ALTER ROLE ${role} PASSWORD '${password}'`);
  }
  await client.exec(`GRANT USAGE ON SCHEMA public TO app_maintenance;
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM app_maintenance;
    GRANT SELECT,DELETE ON ${deletable.join(',')} TO app_maintenance;
    GRANT SELECT ON product_payment_inbox_replay_v1,product_outbox_replay_v1 TO app_maintenance;
    GRANT USAGE ON SCHEMA public TO app_runtime;
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM app_runtime;
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO app_runtime;
    GRANT INSERT,UPDATE ON ${mutable.join(',')} TO app_runtime;
    GRANT INSERT ON ${appendOnly.join(',')} TO app_runtime;
    GRANT UPDATE (api_key_sha256) ON app_tenant TO app_runtime;`);
  const names = new Set(migrations.map(x => x.name));
  log('migrations_ready', { applied: todo.length, ahead: rows.filter(x => !names.has(x.name)).length });
} finally { client.release(); await pool.end(); }
