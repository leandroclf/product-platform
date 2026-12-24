import { createHash } from 'node:crypto';
import type { PaymentInboxScope } from './postgres-inbox.js';
import type { CheckoutEvent } from './checkout-event.js';
import type { Offer } from '../core/offers.js';
import { beginPurchase, bindPurchase } from '../core/subscription-access.js';
import { requireIdentifier, safeInteger, type SqlTransaction } from '../core/transaction.js';

const scoped = 'product_id=$1 AND gateway=$2 AND provider_account_id=$3 AND environment=$4';
// Time allowed for the webhook of a payment made just before the deadline of a session we never got an id for.
const abandonAfter = "interval '1 hour'";
const parameters = (scope: PaymentInboxScope): unknown[] =>
  [requireIdentifier(scope.productId, 'product id'), scope.gateway, requireIdentifier(scope.providerAccountId, 'provider account'), scope.environment];
/** Purchases of one tenant are decided one at a time. */
async function lockTenant(tx: SqlTransaction, args: unknown[], tenantId: string): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify(['checkout', ...args, tenantId])]);
}

export interface CheckoutInput {
  intentId: string; tenantId: string; offer: Pick<Offer, 'planId' | 'mode' | 'priceId'>; quantity?: number;
  /** Validate with assertReturnUrl before calling. */
  successUrl: string; cancelUrl: string;
  /** 45 minutes to 24 hours. The provider requires 30 minutes left when it receives the request, retries included. */
  ttlSeconds?: number;
}
export type CheckoutDecision =
  /** Commit, call the provider with exactly these values, then recordCheckout. Safe to repeat. */
  | { state: 'create'; attempt: number; idempotencyKey: string; expiresAt: string; mode: 'payment' | 'subscription'; priceId: string; quantity: number; successUrl: string; cancelUrl: string }
  | { state: 'open'; sessionId: string; url: string }
  /** The deadline passed and only the provider knows the outcome. Nothing may be created until it is verified. */
  | { state: 'verifying' }
  | { state: 'completed'; paymentStatus: 'unpaid' | 'paid' }
  /** The payment failed after checkout. Trying again needs a new intent. */
  | { state: 'failed' }
  | { state: 'subscription_exists' }
  /** Another subscription checkout is open; resume or expire it. */
  | { state: 'checkout_in_progress'; intentId: string; sessionId: string | null; url: string | null };

export async function beginCheckout(tx: SqlTransaction, scope: PaymentInboxScope, input: CheckoutInput): Promise<CheckoutDecision> {
  const args = parameters(scope), { offer, quantity = 1, ttlSeconds = 7200 } = input;
  if (scope.gateway !== 'stripe') throw new Error('gateway does not support hosted checkout');
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000) throw new Error('invalid checkout quantity');
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 2700 || ttlSeconds > 86_400) throw new Error('invalid checkout duration');
  await lockTenant(tx, args, requireIdentifier(input.tenantId, 'tenant id'));
  await beginPurchase(tx, scope, { intentId: input.intentId, tenantId: input.tenantId, planId: offer.planId });

  const last = (await tx.query(`SELECT *,expires_at<=clock_timestamp() AS overdue,expires_at+${abandonAfter}<=clock_timestamp() AS abandonable
    FROM product_checkout_v1 WHERE ${scoped} AND intent_id=$5 ORDER BY attempt DESC LIMIT 1`, [...args, input.intentId])).rows[0];
  if (last && last.mode !== offer.mode) throw new Error('purchase intent identity collision');
  if (last?.status === 'complete') return last.payment_status === 'failed' ? { state: 'failed' } : { state: 'completed', paymentStatus: last.payment_status as 'unpaid' | 'paid' };
  if (last?.status === 'open') {
    if (last.session_id !== null) return last.overdue ? { state: 'verifying' } : { state: 'open', sessionId: last.session_id as string, url: last.session_url as string };
    if (!last.overdue) return create(args, last);
    if (!last.abandonable) return { state: 'verifying' };
    await tx.query(`UPDATE product_checkout_v1 SET status='abandoned' WHERE ${scoped} AND intent_id=$5 AND attempt=$6`, [...args, input.intentId, last.attempt]);
  }
  if (offer.mode === 'subscription') {
    const other = (await tx.query(`SELECT intent_id,session_id,session_url FROM product_checkout_v1
      WHERE ${scoped} AND tenant_id=$5 AND intent_id<>$6 AND mode='subscription' AND status='open'
        AND (session_id IS NOT NULL OR expires_at+${abandonAfter}>clock_timestamp()) LIMIT 1`, [...args, input.tenantId, input.intentId])).rows[0];
    if (other) return { state: 'checkout_in_progress', intentId: other.intent_id as string, sessionId: other.session_id as string | null, url: other.session_url as string | null };
    // A completed checkout counts before the subscription event arrives. Only a canceled subscription frees the account.
    const { rows } = await tx.query(`SELECT 1 FROM product_payment_state_v1
        WHERE ${scoped} AND tenant_id=$5 AND resource_type='subscription' AND status<>'canceled'
      UNION ALL SELECT 1 FROM product_checkout_v1 c JOIN product_purchase_intent_v1 i USING (product_id,gateway,provider_account_id,environment,intent_id)
        WHERE c.product_id=$1 AND c.gateway=$2 AND c.provider_account_id=$3 AND c.environment=$4 AND c.tenant_id=$5
          AND c.mode='subscription' AND c.status='complete' AND c.payment_status<>'failed'
          AND NOT EXISTS (SELECT 1 FROM product_payment_state_v1 s WHERE s.product_id=$1 AND s.gateway=$2 AND s.provider_account_id=$3
            AND s.environment=$4 AND s.external_resource_id=i.external_resource_id AND s.status='canceled') LIMIT 1`, [...args, input.tenantId]);
    if (rows.length) return { state: 'subscription_exists' };
  }
  const row = (await tx.query(`INSERT INTO product_checkout_v1
    (product_id,gateway,provider_account_id,environment,intent_id,attempt,tenant_id,mode,request,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,date_trunc('second',clock_timestamp())+($10::integer*interval '1 second')) RETURNING *`,
  [...args, input.intentId, last ? safeInteger(last.attempt) + 1 : 1, input.tenantId, offer.mode,
    JSON.stringify({ priceId: requireIdentifier(offer.priceId, 'price id'), quantity, successUrl: input.successUrl, cancelUrl: input.cancelUrl }), ttlSeconds])).rows[0];
  return create(args, row);
}
function create(args: unknown[], row: Record<string, unknown>): CheckoutDecision {
  const request = row.request as { priceId: string; quantity: number; successUrl: string; cancelUrl: string };
  return {
    state: 'create', attempt: safeInteger(row.attempt), mode: row.mode as 'payment' | 'subscription', ...request,
    expiresAt: new Date(row.expires_at as string | Date).toISOString(),
    idempotencyKey: 'checkout:' + createHash('sha256').update(JSON.stringify([...args, row.intent_id, row.attempt])).digest('hex'),
  };
}

/** Commit this before giving the url to the customer: an attempt without a session is assumed never to have been payable. */
export async function recordCheckout(tx: SqlTransaction, scope: PaymentInboxScope, input: { intentId: string; attempt: number; sessionId: string; url: string; verifyAfterSeconds?: number }): Promise<void> {
  const { verifyAfterSeconds = 600 } = input;
  if (!Number.isInteger(verifyAfterSeconds) || verifyAfterSeconds < 1 || verifyAfterSeconds > 86_400) throw new Error('invalid checkout verification delay');
  // The webhook may have recorded the same session first.
  const { rows } = await tx.query(`UPDATE product_checkout_v1 SET session_id=$7,session_url=$8,next_check_at=clock_timestamp()+($9::integer*interval '1 second')
    WHERE ${scoped} AND intent_id=$5 AND attempt=$6 AND (session_id IS NULL OR session_id=$7) RETURNING attempt`,
  [...parameters(scope), requireIdentifier(input.intentId, 'purchase intent'), input.attempt, requireIdentifier(input.sessionId, 'checkout session'), input.url, verifyAfterSeconds]);
  if (!rows.length) throw new Error('checkout attempt already has another session');
}

/** Applies a verified event or a provider snapshot. `tenantId` comes from the product's own customer mapping. Idempotent and order-independent. */
export async function applyCheckoutEvent(tx: SqlTransaction, scope: PaymentInboxScope, tenantId: string, event: CheckoutEvent): Promise<{ status: string; paymentStatus: string }> {
  const args = parameters(scope), key = [...args, requireIdentifier(event.intentId, 'purchase intent')];
  if (event.gateway !== scope.gateway) throw new Error('checkout provider mismatch');
  await lockTenant(tx, args, requireIdentifier(tenantId, 'tenant id'));
  const sessionId = requireIdentifier(event.sessionId, 'checkout session');
  const row = (await tx.query(`SELECT * FROM product_checkout_v1 WHERE ${scoped} AND intent_id=$5 AND (session_id=$6 OR session_id IS NULL)
    ORDER BY session_id NULLS LAST,attempt DESC LIMIT 1 FOR UPDATE`, [...key, sessionId])).rows[0];
  if (!row) throw new Error('unknown checkout session');
  if (row.tenant_id !== tenantId) throw new Error('checkout belongs to another tenant');
  if (row.mode !== event.mode) throw new Error('checkout mode mismatch');

  const status = event.status === 'complete' || row.status === 'complete' ? 'complete' : event.status === 'expired' ? 'expired' : row.status as string;
  const rank: Record<string, number> = { unpaid: 1, failed: 2, paid: 3 };
  const paymentStatus = rank[event.paymentStatus] > rank[row.payment_status as string] ? event.paymentStatus : row.payment_status as string;
  await tx.query(`UPDATE product_checkout_v1 SET session_id=$7,status=$8,payment_status=$9 WHERE ${scoped} AND intent_id=$5 AND attempt=$6`,
    [...key, row.attempt, sessionId, status, paymentStatus]);
  if (status === 'complete' && event.resourceId !== undefined) await bindPurchase(tx, scope, event.intentId, event.resourceId);
  return { status, paymentStatus };
}

/** Claims sessions without an outcome so a worker can ask the provider. A claimed session returns after `retrySeconds`. */
export async function claimCheckoutsToVerify(tx: SqlTransaction, scope: PaymentInboxScope, options: { limit?: number; retrySeconds?: number } = {}): Promise<{ intentId: string; sessionId: string; tenantId: string }[]> {
  const { limit = 20, retrySeconds = 600 } = options;
  if (!Number.isInteger(limit) || limit < 1 || limit > 500 || !Number.isInteger(retrySeconds) || retrySeconds < 1) throw new Error('invalid checkout verification policy');
  const { rows } = await tx.query(`UPDATE product_checkout_v1 SET next_check_at=clock_timestamp()+($6::integer*interval '1 second')
    WHERE ${scoped} AND (intent_id,attempt) IN (SELECT intent_id,attempt FROM product_checkout_v1
      WHERE ${scoped} AND session_id IS NOT NULL AND (status='open' OR (status='complete' AND payment_status='unpaid')) AND next_check_at<=statement_timestamp()
      ORDER BY next_check_at LIMIT $5 FOR UPDATE SKIP LOCKED)
    RETURNING intent_id,session_id,tenant_id`, [...parameters(scope), limit, retrySeconds]);
  return rows.map(x => ({ intentId: x.intent_id as string, sessionId: x.session_id as string, tenantId: x.tenant_id as string }));
}
/** Sessions past their deadline that nobody could resolve. The expected value is zero. */
export async function countOverdueCheckouts(tx: SqlTransaction, scope: PaymentInboxScope): Promise<number> {
  return safeInteger((await tx.query(`SELECT COUNT(*) AS total FROM product_checkout_v1
    WHERE ${scoped} AND session_id IS NOT NULL AND status='open' AND expires_at+${abandonAfter}<=statement_timestamp()`, parameters(scope))).rows[0].total);
}
