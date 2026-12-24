import { createHash } from 'node:crypto';
import type { PaymentInboxScope } from '../commerce/postgres-inbox.js';
import { requireIdentifier, type SqlTransaction } from './transaction.js';

export interface PurchaseIntent { intentId: string; tenantId: string; planId: string; }
export interface AccessDecision {
  allowed: boolean; planId: string | null;
  reason: 'active' | 'grace_period' | 'grace_expired' | 'not_confirmed' | 'inactive' | 'no_purchase';
  /** Set only during the grace period. */
  graceEndsAt: string | null;
}
const scoped = 'product_id=$1 AND gateway=$2 AND provider_account_id=$3 AND environment=$4';
function parameters(scope: PaymentInboxScope): unknown[] {
  return [requireIdentifier(scope.productId, 'product id'), scope.gateway, requireIdentifier(scope.providerAccountId, 'provider account'), scope.environment];
}

/** Persist before calling the provider and commit first; pass `idempotencyKey` to the gateway. */
export async function beginPurchase(tx: SqlTransaction, scope: PaymentInboxScope, intent: PurchaseIntent): Promise<{ created: boolean; idempotencyKey: string; externalResourceId: string | null }> {
  const args = parameters(scope), values = [requireIdentifier(intent.intentId, 'purchase intent'), requireIdentifier(intent.tenantId, 'tenant id'), requireIdentifier(intent.planId, 'plan id')];
  const inserted = await tx.query(`INSERT INTO product_purchase_intent_v1
    (product_id,gateway,provider_account_id,environment,intent_id,tenant_id,plan_id) VALUES ($1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT DO NOTHING RETURNING intent_id`, [...args, ...values]);
  const row = (await tx.query(`SELECT tenant_id,plan_id,external_resource_id FROM product_purchase_intent_v1 WHERE ${scoped} AND intent_id=$5`, [...args, intent.intentId])).rows[0];
  if (row?.tenant_id !== intent.tenantId || row.plan_id !== intent.planId) throw new Error('purchase intent identity collision');
  return { created: inserted.rows.length > 0, idempotencyKey: 'purchase:' + createHash('sha256').update(JSON.stringify([...args, intent.intentId])).digest('hex'), externalResourceId: row.external_resource_id as string | null };
}

/** Links the provider resource returned for this intent. A resource can never serve two intents. */
export async function bindPurchase(tx: SqlTransaction, scope: PaymentInboxScope, intentId: string, externalResourceId: string): Promise<'bound' | 'unchanged'> {
  const args = [...parameters(scope), requireIdentifier(intentId, 'purchase intent')];
  const row = (await tx.query(`SELECT tenant_id,external_resource_id FROM product_purchase_intent_v1 WHERE ${scoped} AND intent_id=$5 FOR UPDATE`, args)).rows[0];
  if (!row) throw new Error('unknown purchase intent');
  if (row.external_resource_id === externalResourceId) return 'unchanged';
  if (row.external_resource_id !== null) throw new Error('purchase intent is already bound');
  await tx.query(`UPDATE product_purchase_intent_v1 SET external_resource_id=$6,bound_at=clock_timestamp() WHERE ${scoped} AND intent_id=$5`, [...args, requireIdentifier(externalResourceId, 'resource id')]);
  return 'bound';
}

/** Requires migrations 002, 003, 007, 008 and 010. Server-side decision derived from confirmed state; nothing is granted by the purchase itself. */
export async function resolveAccess(tx: SqlTransaction, scope: PaymentInboxScope, tenantId: string, policy: { graceSeconds: number }): Promise<AccessDecision> {
  if (!Number.isInteger(policy.graceSeconds) || policy.graceSeconds < 0 || policy.graceSeconds > 7_776_000) throw new Error('invalid grace period');
  // One-off purchases follow the ledger balance: the payment status ignores disputes and may stay refunded after a failed refund.
  const { rows } = await tx.query(`SELECT i.plan_id,COALESCE(c.mode='payment',false) AS one_off,
      CASE WHEN c.mode='payment' THEN CASE WHEN l.balance>0 THEN 'active' WHEN l.balance IS NULL THEN NULL ELSE 'canceled' END
        -- After a failed first payment only a later return to active, or a later paid invoice, proves that the customer paid.
        WHEN (c.payment_status='unpaid' AND s.status IN ('active','past_due')) OR (c.payment_status='failed' AND s.status IN ('active','past_due')
          AND NOT (s.status='active' AND (s.status_since>COALESCE(c.payment_failed_at,'infinity') OR EXISTS (SELECT 1 FROM product_invoice_v1 v
            WHERE v.product_id=i.product_id AND v.gateway=i.gateway AND v.provider_account_id=i.provider_account_id AND v.environment=i.environment AND v.tenant_id=i.tenant_id
              AND v.subscription_id=i.external_resource_id AND v.status='paid' AND v.last_event_at>COALESCE(c.payment_failed_at,'infinity'))))) THEN 'pending'
        ELSE s.status END AS status,
      s.status_since+($6::integer*interval '1 second') AS grace_ends_at,
      clock_timestamp()<s.status_since+($6::integer*interval '1 second') AS in_grace
    FROM product_purchase_intent_v1 i LEFT JOIN product_payment_state_v1 s
      ON s.product_id=i.product_id AND s.gateway=i.gateway AND s.provider_account_id=i.provider_account_id AND s.environment=i.environment
      AND s.external_resource_id=i.external_resource_id AND s.tenant_id=i.tenant_id AND s.resource_type='subscription'
    LEFT JOIN LATERAL (SELECT mode,payment_status,payment_failed_at FROM product_checkout_v1 k WHERE k.product_id=i.product_id AND k.gateway=i.gateway
      AND k.provider_account_id=i.provider_account_id AND k.environment=i.environment AND k.intent_id=i.intent_id ORDER BY k.attempt DESC LIMIT 1) c ON true
    LEFT JOIN LATERAL (SELECT SUM(e.amount_minor) AS balance FROM product_ledger_entry_v1 e WHERE c.mode='payment' AND e.product_id=i.product_id
      AND e.gateway=i.gateway AND e.provider_account_id=i.provider_account_id AND e.environment=i.environment
      AND e.external_resource_id=i.external_resource_id AND e.tenant_id=i.tenant_id) l ON true
    WHERE i.product_id=$1 AND i.gateway=$2 AND i.provider_account_id=$3 AND i.environment=$4 AND i.tenant_id=$5
    -- A subscription wins over one-off purchases: buying a pack must not downgrade a subscriber.
    ORDER BY COALESCE(c.mode='payment',false),i.bound_at DESC NULLS LAST,i.created_at DESC,i.intent_id`, [...parameters(scope), requireIdentifier(tenantId, 'tenant id'), policy.graceSeconds]);
  const oneOff = (x: Record<string, unknown>) => x.one_off === true, active = rows.find(x => x.status === 'active' && !oneOff(x));
  if (active) return { allowed: true, planId: active.plan_id as string, reason: 'active', graceEndsAt: null };
  const grace = rows.find(x => x.status === 'past_due' && x.in_grace === true);
  if (grace) return { allowed: true, planId: grace.plan_id as string, reason: 'grace_period', graceEndsAt: new Date(grace.grace_ends_at as string | Date).toISOString() };
  const pack = rows.find(x => x.status === 'active');
  if (pack) return { allowed: true, planId: pack.plan_id as string, reason: 'active', graceEndsAt: null };
  const status = rows[0]?.status;
  const reason = !rows.length ? 'no_purchase' : status === null || status === 'pending' ? 'not_confirmed' : status === 'past_due' ? 'grace_expired' : 'inactive';
  return { allowed: false, planId: null, reason, graceEndsAt: null };
}
