-- Repeats revocations and closures made after the backup. Load them first into restored_audit(tenant_id, action, target).
BEGIN;
UPDATE app_tenant t SET api_key_sha256 = 'revoked:' || gen_random_uuid() FROM product_api_key_v1 k, restored_audit a
WHERE a.action = 'api_key.revoked' AND k.key_id = a.target AND k.tenant_id = a.tenant_id AND t.tenant_id = k.tenant_id AND t.api_key_sha256 = k.secret_sha256;
UPDATE product_api_key_v1 k SET revoked_at = clock_timestamp() FROM restored_audit a
WHERE k.revoked_at IS NULL AND k.tenant_id = a.tenant_id AND ((a.action = 'api_key.revoked' AND k.key_id = a.target) OR a.action = 'account.closed');
-- Labels are free text and closing an account erases them.
UPDATE product_api_key_v1 k SET label = NULL FROM restored_audit a WHERE a.action = 'account.closed' AND k.tenant_id = a.tenant_id;
UPDATE app_tenant t SET api_key_sha256 = 'revoked:' || gen_random_uuid() FROM restored_audit a WHERE a.action = 'account.closed' AND t.tenant_id = a.tenant_id;
INSERT INTO app_tenant_closure (tenant_id) SELECT DISTINCT a.tenant_id FROM restored_audit a JOIN app_tenant t USING (tenant_id) WHERE a.action = 'account.closed' ON CONFLICT DO NOTHING;
COMMIT;
