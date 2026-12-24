import type { PaymentInboxScope } from '../commerce/postgres-inbox.js';
import { lockTenantPurchases } from '../commerce/checkout.js';
import { requireIdentifier, type SqlTransaction } from './transaction.js';

const provider = 'product_id=$1 AND environment=$2 AND tenant_id=$3 AND gateway=$4 AND provider_account_id=$5', account = 'product_id=$1 AND environment=$2 AND tenant_id=$3';
// Columns are listed so that a future one is not exported by accident. Key digests are left out.
const sections: Record<string, [string, string, string]> = {
  purchases: ['intent_id,plan_id,external_resource_id,created_at', 'product_purchase_intent_v1', provider],
  checkouts: ['intent_id,attempt,mode,status,payment_status,session_id,expires_at,created_at', 'product_checkout_v1', provider],
  payments: ['external_resource_id,resource_type,status,last_occurred_at', 'product_payment_state_v1', provider],
  ledger: ['external_resource_id,kind,amount_minor::text AS amount_minor,currency,occurred_at', 'product_ledger_entry_v1', provider],
  invoices: ['invoice_id,subscription_id,number,status,amount_due_minor::text AS amount_due_minor,amount_paid_minor::text AS amount_paid_minor,currency,due_at,issued_at', 'product_invoice_v1', provider],
  apiKeys: ['key_id,role,label,created_at,expires_at,last_used_at,revoked_at', 'product_api_key_v1', account],
  audit: ['actor,action,target,occurred_at', 'product_audit_v1', account],
  usage: ['capability,period,committed::text AS committed', 'product_usage_counter_v1', account],
};
export interface TenantExport { formatVersion: '1.0'; tenantId: string; exportedAt: string; truncated: string[]; sections: Record<string, Record<string, unknown>[]> }

/** Everything the harness keeps about one tenant. The product adds its own tables. Run it in a REPEATABLE READ transaction for one snapshot. */
export async function exportTenant(tx: SqlTransaction, scope: PaymentInboxScope, tenantId: string, options: { maxRowsPerSection?: number } = {}): Promise<TenantExport> {
  const { maxRowsPerSection: max = 10_000 } = options;
  if (!Number.isInteger(max) || max < 1 || max > 100_000) throw new Error('invalid export limit');
  const base = [requireIdentifier(scope.productId, 'product id'), scope.environment, requireIdentifier(tenantId, 'tenant id')];
  const result: TenantExport = { formatVersion: '1.0', tenantId, exportedAt: new Date().toISOString(), truncated: [], sections: {} };
  for (const [name, [columns, table, where]] of Object.entries(sections)) {
    const values = where === provider ? [...base, scope.gateway, requireIdentifier(scope.providerAccountId, 'provider account')] : base;
    const { rows } = await tx.query(`SELECT ${columns} FROM ${table} WHERE ${where} LIMIT ${max + 1}`, values);
    if (rows.length > max) { result.truncated.push(name); rows.length = max; }
    result.sections[name] = rows as Record<string, unknown>[];
  }
  return result;
}

export type ClosureBlocker = 'subscription' | 'open_checkout' | 'pending_payment' | 'unpaid_invoice';
/** Reasons an account could still be charged. Holds the purchase lock, so no checkout starts until the transaction ends. */
export async function closureBlockers(tx: SqlTransaction, scope: PaymentInboxScope, tenantId: string): Promise<ClosureBlocker[]> {
  await lockTenantPurchases(tx, scope, tenantId);
  const { rows } = await tx.query(`SELECT 'subscription' AS reason WHERE EXISTS (SELECT 1 FROM product_payment_state_v1 WHERE ${provider} AND resource_type='subscription' AND status<>'canceled')
      OR EXISTS (SELECT 1 FROM product_checkout_v1 c JOIN product_purchase_intent_v1 i USING (product_id,gateway,provider_account_id,environment,intent_id)
        WHERE c.product_id=$1 AND c.environment=$2 AND c.tenant_id=$3 AND c.gateway=$4 AND c.provider_account_id=$5 AND c.mode='subscription' AND c.status='complete' AND c.payment_status<>'failed'
          AND NOT EXISTS (SELECT 1 FROM product_payment_state_v1 s WHERE s.product_id=$1 AND s.environment=$2 AND s.gateway=$4 AND s.provider_account_id=$5 AND s.external_resource_id=i.external_resource_id))
    UNION ALL SELECT 'open_checkout' WHERE EXISTS (SELECT 1 FROM product_checkout_v1 WHERE ${provider} AND status='open' AND (session_id IS NOT NULL OR expires_at+interval '1 hour'>clock_timestamp()))
    UNION ALL SELECT 'pending_payment' WHERE EXISTS (SELECT 1 FROM product_payment_state_v1 WHERE ${provider} AND resource_type='payment' AND status IN ('pending','authorized'))
      OR EXISTS (SELECT 1 FROM product_checkout_v1 WHERE ${provider} AND mode='payment' AND status='complete' AND payment_status='unpaid')
    UNION ALL SELECT 'unpaid_invoice' WHERE EXISTS (SELECT 1 FROM product_invoice_v1 v WHERE ${provider} AND status NOT IN ('paid','void')
        -- The draft left by a refused request is never finalized.
        AND NOT (status='draft' AND EXISTS (SELECT 1 FROM product_invoice_request_v1 q WHERE q.product_id=$1 AND q.environment=$2 AND q.tenant_id=$3 AND q.gateway=$4 AND q.provider_account_id=$5 AND q.invoice_id=v.invoice_id AND q.rejected_at IS NOT NULL)))
      OR EXISTS (SELECT 1 FROM product_invoice_request_v1 WHERE ${provider} AND NOT finalized AND rejected_at IS NULL)`,
  [requireIdentifier(scope.productId, 'product id'), scope.environment, tenantId, scope.gateway, requireIdentifier(scope.providerAccountId, 'provider account')]);
  return rows.map(x => x.reason as ClosureBlocker);
}
