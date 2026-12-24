-- EXPAND only. Requires 007_checkout.sql.
ALTER TABLE product_checkout_v1
  -- Set when the outcome and its payment are both known, so the provider is not asked again.
  ADD COLUMN resolved_at timestamptz,
  ADD COLUMN payment_failed_at timestamptz;
DROP INDEX product_checkout_unresolved_v1;
CREATE INDEX product_checkout_unresolved_v2
  ON product_checkout_v1 (product_id, gateway, provider_account_id, environment, next_check_at)
  WHERE session_id IS NOT NULL AND resolved_at IS NULL;
CREATE INDEX product_payment_state_tenant_v1
  ON product_payment_state_v1 (product_id, gateway, provider_account_id, environment, tenant_id, resource_type);
