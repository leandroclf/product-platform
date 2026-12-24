-- EXPAND only. Apply explicitly with the product's migration system; never at import/startup.
CREATE TABLE product_usage_counter_v1 (
  product_id text NOT NULL,
  environment text NOT NULL,
  tenant_id text NOT NULL,
  capability text NOT NULL,
  period text NOT NULL,
  committed bigint NOT NULL DEFAULT 0 CHECK (committed >= 0),
  reserved bigint NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  PRIMARY KEY (product_id, environment, tenant_id, capability, period)
);
CREATE TABLE product_usage_reservation_v1 (
  product_id text NOT NULL,
  environment text NOT NULL,
  tenant_id text NOT NULL,
  reservation_id text NOT NULL,
  capability text NOT NULL,
  period text NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0),
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved', 'committed', 'released', 'expired')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  settled_at timestamptz,
  PRIMARY KEY (product_id, environment, tenant_id, reservation_id),
  FOREIGN KEY (product_id, environment, tenant_id, capability, period) REFERENCES product_usage_counter_v1,
  CHECK ((state = 'reserved') = (settled_at IS NULL))
);
CREATE INDEX product_usage_open_reservation_v1
  ON product_usage_reservation_v1 (product_id, environment, tenant_id, capability, period, expires_at)
  WHERE state = 'reserved';
