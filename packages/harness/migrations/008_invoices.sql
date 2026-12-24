-- EXPAND only. Invoices are a projection for display; money stays in the ledger of 002_financial_records.sql.
CREATE TABLE product_invoice_v1 (
  product_id text NOT NULL,
  gateway text NOT NULL,
  provider_account_id text NOT NULL,
  environment text NOT NULL,
  invoice_id text NOT NULL,
  tenant_id text NOT NULL,
  subscription_id text,
  number text,
  status text NOT NULL CHECK (status IN ('draft', 'open', 'paid', 'uncollectible', 'void')),
  amount_due_minor bigint NOT NULL CHECK (amount_due_minor >= 0),
  amount_paid_minor bigint NOT NULL CHECK (amount_paid_minor >= 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  hosted_url text,
  due_at timestamptz,
  issued_at timestamptz NOT NULL,
  payment_failed_at timestamptz,
  last_event_at timestamptz NOT NULL,
  PRIMARY KEY (product_id, gateway, provider_account_id, environment, invoice_id)
);
CREATE INDEX product_invoice_tenant_v1
  ON product_invoice_v1 (product_id, gateway, provider_account_id, environment, tenant_id, issued_at DESC, invoice_id DESC);

-- One row per invoice the product asked for. Each provider step is recorded before the next one starts.
CREATE TABLE product_invoice_request_v1 (
  product_id text NOT NULL,
  gateway text NOT NULL,
  provider_account_id text NOT NULL,
  environment text NOT NULL,
  request_id text NOT NULL,
  tenant_id text NOT NULL,
  request jsonb NOT NULL CHECK (jsonb_typeof(request) = 'object'),
  invoice_id text,
  item_id text,
  finalized boolean NOT NULL DEFAULT false,
  step_started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (product_id, gateway, provider_account_id, environment, request_id)
);
