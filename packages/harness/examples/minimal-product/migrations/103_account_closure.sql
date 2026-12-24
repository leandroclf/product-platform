-- Closed accounts keep their provider customer id, so that a late refund still reaches the ledger.
CREATE TABLE app_tenant_closure (
  tenant_id text PRIMARY KEY REFERENCES app_tenant,
  closed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
