-- EXPAND only. Apply explicitly with the product's migration system; never at import/startup.
CREATE TABLE product_payment_state_v1 (
  product_id text NOT NULL,
  gateway text NOT NULL CHECK (gateway IN ('stripe', 'mercado_pago')),
  provider_account_id text NOT NULL,
  environment text NOT NULL CHECK (environment IN ('sandbox', 'staging', 'production')),
  external_resource_id text NOT NULL,
  tenant_id text NOT NULL,
  resource_type text NOT NULL CHECK (resource_type IN ('payment', 'subscription')),
  status text NOT NULL,
  -- status_since moves only when the status changes; last_occurred_at follows every accepted event.
  status_since timestamptz NOT NULL,
  last_occurred_at timestamptz NOT NULL,
  needs_reconciliation boolean NOT NULL DEFAULT false,
  reconciled_at timestamptz,
  PRIMARY KEY (product_id, gateway, provider_account_id, environment, external_resource_id)
);
CREATE INDEX product_payment_state_reconcile_v1
  ON product_payment_state_v1 (product_id, gateway, provider_account_id, environment)
  WHERE needs_reconciliation;

CREATE TABLE product_ledger_entry_v1 (
  product_id text NOT NULL,
  gateway text NOT NULL,
  provider_account_id text NOT NULL,
  environment text NOT NULL CHECK (environment IN ('sandbox', 'staging', 'production')),
  source_event_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('payment', 'refund', 'dispute', 'dispute_reversal')),
  tenant_id text NOT NULL,
  external_resource_id text NOT NULL,
  amount_minor bigint NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (product_id, gateway, provider_account_id, environment, source_event_id, kind),
  CHECK (CASE WHEN kind IN ('payment', 'dispute_reversal') THEN amount_minor >= 0 ELSE amount_minor < 0 END)
);
CREATE UNIQUE INDEX product_ledger_single_payment_v1
  ON product_ledger_entry_v1 (product_id, gateway, provider_account_id, environment, external_resource_id)
  WHERE kind = 'payment';
CREATE INDEX product_ledger_resource_v1
  ON product_ledger_entry_v1 (product_id, gateway, provider_account_id, environment, external_resource_id);
CREATE INDEX product_ledger_tenant_v1
  ON product_ledger_entry_v1 (product_id, gateway, provider_account_id, environment, tenant_id, currency);

-- Provider balance transactions: what was actually settled, separate from what was confirmed.
CREATE TABLE product_ledger_settlement_v1 (
  product_id text NOT NULL,
  gateway text NOT NULL,
  provider_account_id text NOT NULL,
  environment text NOT NULL CHECK (environment IN ('sandbox', 'staging', 'production')),
  balance_transaction_id text NOT NULL,
  external_resource_id text NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  gross_minor bigint NOT NULL,
  fee_minor bigint NOT NULL,
  tax_minor bigint NOT NULL,
  net_minor bigint NOT NULL,
  available_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (product_id, gateway, provider_account_id, environment, balance_transaction_id),
  CHECK (gross_minor - fee_minor - tax_minor = net_minor)
);
CREATE INDEX product_ledger_settlement_resource_v1
  ON product_ledger_settlement_v1 (product_id, gateway, provider_account_id, environment, external_resource_id);

CREATE FUNCTION product_ledger_append_only_v1() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ledger records are append-only';
END $$;
CREATE TRIGGER product_ledger_entry_append_only_v1 BEFORE UPDATE OR DELETE OR TRUNCATE ON product_ledger_entry_v1
  FOR EACH STATEMENT EXECUTE FUNCTION product_ledger_append_only_v1();
CREATE TRIGGER product_ledger_settlement_append_only_v1 BEFORE UPDATE OR DELETE OR TRUNCATE ON product_ledger_settlement_v1
  FOR EACH STATEMENT EXECUTE FUNCTION product_ledger_append_only_v1();
