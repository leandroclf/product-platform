-- State of the simulated payment provider. A real product does not need this table.
CREATE TABLE app_sim_object (
  id text PRIMARY KEY,
  kind text NOT NULL,
  customer_id text NOT NULL,
  idempotency_key text UNIQUE,
  state jsonb NOT NULL,
  last_event_at bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX app_sim_object_customer ON app_sim_object (customer_id, kind);
