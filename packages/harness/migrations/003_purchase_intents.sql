-- EXPAND only. Requires 002_financial_records.sql.
CREATE TABLE product_purchase_intent_v1 (
  product_id text NOT NULL,
  gateway text NOT NULL CHECK (gateway IN ('stripe', 'mercado_pago')),
  provider_account_id text NOT NULL,
  environment text NOT NULL CHECK (environment IN ('sandbox', 'staging', 'production')),
  intent_id text NOT NULL,
  tenant_id text NOT NULL,
  plan_id text NOT NULL,
  external_resource_id text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  bound_at timestamptz,
  PRIMARY KEY (product_id, gateway, provider_account_id, environment, intent_id),
  UNIQUE (product_id, gateway, provider_account_id, environment, external_resource_id),
  CHECK ((external_resource_id IS NULL) = (bound_at IS NULL))
);
CREATE INDEX product_purchase_intent_tenant_v1
  ON product_purchase_intent_v1 (product_id, gateway, provider_account_id, environment, tenant_id);
