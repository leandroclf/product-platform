-- EXPAND only. Requires 006, 008, 010 and 012.
-- A refused request must not hold the account forever, and an invoice whose events were lost is checked at the provider.
ALTER TABLE product_invoice_request_v1 ADD COLUMN rejected_at timestamptz;
ALTER TABLE product_invoice_v1 ADD COLUMN next_check_at timestamptz;
CREATE INDEX product_invoice_unsettled_v1
  ON product_invoice_v1 (product_id, gateway, provider_account_id, environment, last_event_at)
  WHERE status IN ('draft', 'open', 'uncollectible');
CREATE INDEX product_invoice_request_tenant_v1
  ON product_invoice_request_v1 (product_id, gateway, provider_account_id, environment, tenant_id) WHERE NOT finalized;
-- Duplicate of product_outbox_dead_letter_v1, from 006.
DROP INDEX product_outbox_dead_v1;
-- Checkouts whose outcome was already known before 010 do not need another provider call.
UPDATE product_checkout_v1 c SET resolved_at = clock_timestamp()
WHERE c.resolved_at IS NULL AND (c.status IN ('expired', 'abandoned') OR c.payment_status = 'failed'
  OR (c.payment_status = 'paid' AND EXISTS (SELECT 1 FROM product_purchase_intent_v1 i JOIN product_payment_state_v1 s
    USING (product_id, gateway, provider_account_id, environment, external_resource_id)
    WHERE i.product_id = c.product_id AND i.gateway = c.gateway AND i.provider_account_id = c.provider_account_id
      AND i.environment = c.environment AND i.intent_id = c.intent_id)));
