-- EXPAND only. Requires 013_invoice_recovery.sql.
-- 013 also closed paid checkouts whose only known state was a failed or pending attempt. The worker checks them again.
UPDATE product_checkout_v1 c SET resolved_at = NULL, next_check_at = clock_timestamp()
WHERE c.resolved_at IS NOT NULL AND c.status = 'complete' AND c.payment_status = 'paid'
  AND EXISTS (SELECT 1 FROM product_purchase_intent_v1 i JOIN product_payment_state_v1 s
    USING (product_id, gateway, provider_account_id, environment, external_resource_id)
    WHERE i.product_id = c.product_id AND i.gateway = c.gateway AND i.provider_account_id = c.provider_account_id
      AND i.environment = c.environment AND i.intent_id = c.intent_id
      AND CASE c.mode WHEN 'payment' THEN s.status NOT IN ('paid', 'refunded') ELSE s.status = 'pending' END);
