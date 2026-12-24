-- EXPAND only. Requires 003_purchase_intents.sql.
CREATE TABLE product_checkout_v1 (
  product_id text NOT NULL,
  gateway text NOT NULL,
  provider_account_id text NOT NULL,
  environment text NOT NULL,
  intent_id text NOT NULL,
  attempt integer NOT NULL CHECK (attempt > 0),
  tenant_id text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('payment', 'subscription')),
  -- Stored because a retry must send exactly the same parameters under the same idempotency key.
  request jsonb NOT NULL CHECK (jsonb_typeof(request) = 'object'),
  expires_at timestamptz NOT NULL,
  session_id text,
  session_url text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'complete', 'expired', 'abandoned')),
  payment_status text NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'failed', 'paid')),
  next_check_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (product_id, gateway, provider_account_id, environment, intent_id, attempt),
  UNIQUE (product_id, gateway, provider_account_id, environment, session_id),
  FOREIGN KEY (product_id, gateway, provider_account_id, environment, intent_id) REFERENCES product_purchase_intent_v1
);
CREATE UNIQUE INDEX product_checkout_single_open_v1
  ON product_checkout_v1 (product_id, gateway, provider_account_id, environment, intent_id) WHERE status = 'open';
CREATE INDEX product_checkout_tenant_v1
  ON product_checkout_v1 (product_id, gateway, provider_account_id, environment, tenant_id);
CREATE INDEX product_checkout_unresolved_v1
  ON product_checkout_v1 (product_id, gateway, provider_account_id, environment, next_check_at)
  WHERE session_id IS NOT NULL AND (status = 'open' OR (status = 'complete' AND payment_status = 'unpaid'));
