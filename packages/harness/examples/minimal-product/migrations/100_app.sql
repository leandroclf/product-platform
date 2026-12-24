-- Tables of the reference product. Harness tables live in the harness package.
CREATE TABLE app_tenant (
  tenant_id text PRIMARY KEY,
  api_key_sha256 text NOT NULL UNIQUE,
  customer_id text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE app_report (
  tenant_id text NOT NULL REFERENCES app_tenant,
  report_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, report_id)
);
-- Stands in for an external destination that deduplicates by message identity.
CREATE TABLE app_received_event (
  message_id text PRIMARY KEY,
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE app_worker_heartbeat (
  worker text PRIMARY KEY,
  beat_at timestamptz NOT NULL
);
