-- EXPAND only.
CREATE TABLE product_api_key_v1 (
  product_id text NOT NULL,
  environment text NOT NULL,
  key_id text NOT NULL,
  tenant_id text NOT NULL,
  -- Keys are 256-bit random values, so a plain digest is enough; the key itself is never stored.
  secret_sha256 text NOT NULL CHECK (secret_sha256 ~ '^[0-9a-f]{64}$'),
  role text NOT NULL CHECK (role IN ('owner', 'member')),
  label text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz,
  PRIMARY KEY (product_id, environment, key_id)
);
CREATE INDEX product_api_key_tenant_v1 ON product_api_key_v1 (product_id, environment, tenant_id, created_at);

-- Append-only: grant INSERT and SELECT to the runtime, never UPDATE or DELETE.
CREATE TABLE product_audit_v1 (
  audit_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id text NOT NULL,
  environment text NOT NULL,
  tenant_id text NOT NULL,
  actor text NOT NULL,
  action text NOT NULL,
  target text,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX product_audit_tenant_v1 ON product_audit_v1 (product_id, environment, tenant_id, audit_id DESC);
