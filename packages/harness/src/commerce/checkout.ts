import { createHash } from 'node:crypto';
import type { PaymentInboxScope } from './postgres-inbox.js';
import type { CheckoutEvent } from './checkout-event.js';
import type { Offer } from '../core/offers.js';
import type { ProviderState } from './types.js';
import { applyProviderState } from '../economics/financial-records.js';
import { beginPurchase, bindPurchase } from '../core/subscription-access.js';
import { requireIdentifier, safeInteger, withTransaction, type SqlPool, type SqlTransaction } from '../core/transaction.js';

const scoped = 'product_id=$1 AND gateway=$2 AND provider_account_id=$3 AND environment=$4';
// Time allowed for the webhook of a payment made just before the deadline of a session we never got an id for.
const abandonAfter = "interval '1 hour'";
const parameters = (scope: PaymentInboxScope): unknown[] =>
  [requireIdentifier(scope.productId, 'product id'), scope.gateway, requireIdentifier(scope.providerAccountId, 'provider account'), scope.environment];
/** Purchases of one tenant are decided one at a time. */
async function lockTenant(tx: SqlTransaction, args: unknown[], tenantId: string): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify(['checkout', ...args, tenantId])]);
}

/** For decisions that must exclude a concurrent purchase, such as closing the account. */
export const lockTenantPurchases = (tx: SqlTransaction, scope: PaymentInboxScope, tenantId: string): Promise<void> => lockTenant(tx, parameters(scope), requireIdentifier(tenantId, 'tenant id'));

export interface CheckoutInput {
  intentId: string; tenantId: string; offer: Pick<Offer, 'planId' | 'mode' | 'priceId'>; quantity?: number;
  /** Validate with assertReturnUrl before calling. */
  successUrl: string; cancelUrl: string;
  /** 45 minutes to 24 hours. The provider requires 30 minutes left when it receives the request, retries included. */
  ttlSeconds?: number;
}
export interface CheckoutAttempt { intentId: string; attempt: number; idempotencyKey: string; expiresAt: string; mode: 'payment' | 'subscription'; priceId: string; quantity: number; successUrl: string; cancelUrl: string }
export type CheckoutDecision =
  /** Commit, call the provider with exactly these values, then recordCheckout (or rejectCheckout on a definitive refusal). Safe to repeat. */
  | ({ state: 'create' } & CheckoutAttempt)
  | { state: 'open'; sessionId: string; url: string }
  /** The deadline passed and only the provider knows the outcome. Nothing may be created until it is verified. */
  | { state: 'verifying' }
  | { state: 'completed'; paymentStatus: 'unpaid' | 'paid' }
  /** The payment failed after checkout. Trying again needs a new intent. */
  | { state: 'failed' }
  | { state: 'subscription_exists' }
  /** Another subscription checkout is open; use or expire it. `pending` is set when its creation never got an answer: repeat it first. */
  | { state: 'checkout_in_progress'; intentId: string; sessionId: string | null; url: string | null; pending: CheckoutAttempt | null };

export async function beginCheckout(tx: SqlTransaction, scope: PaymentInboxScope, input: CheckoutInput): Promise<CheckoutDecision> {
  const args = parameters(scope), { offer, quantity = 1, ttlSeconds = 7200 } = input;
  if (scope.gateway !== 'stripe') throw new Error('gateway does not support hosted checkout');
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000) throw new Error('invalid checkout quantity');
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 2700 || ttlSeconds > 86_400) throw new Error('invalid checkout duration');
  await lockTenant(tx, args, requireIdentifier(input.tenantId, 'tenant id'));
  const intent = (await tx.query(`SELECT tenant_id,plan_id,external_resource_id FROM product_purchase_intent_v1 WHERE ${scoped} AND intent_id=$5`, [...args, requireIdentifier(input.intentId, 'purchase intent')])).rows[0];
  if (intent && (intent.tenant_id !== input.tenantId || intent.plan_id !== offer.planId)) throw new Error('purchase intent identity collision');

  const last = (await tx.query(`SELECT *,expires_at<=clock_timestamp() AS overdue,expires_at+${abandonAfter}<=clock_timestamp() AS abandonable
    FROM product_checkout_v1 WHERE ${scoped} AND intent_id=$5 ORDER BY attempt DESC LIMIT 1`, [...args, input.intentId])).rows[0];
  // Bound by another flow: a new session could be paid and never linked.
  if (!last && intent && intent.external_resource_id !== null) throw new Error('purchase intent identity collision');
  if (last && last.mode !== offer.mode) throw new Error('purchase intent identity collision');
  if (last?.status === 'complete') return last.payment_status === 'failed' ? { state: 'failed' } : { state: 'completed', paymentStatus: last.payment_status as 'unpaid' | 'paid' };
  if (last?.status === 'open') {
    if (last.session_id !== null) return last.overdue ? { state: 'verifying' } : { state: 'open', sessionId: last.session_id as string, url: last.session_url as string };
    if (!last.overdue) return { state: 'create', ...attemptOf(args, last) };
    if (!last.abandonable) return { state: 'verifying' };
    await tx.query(`UPDATE product_checkout_v1 SET status='abandoned' WHERE ${scoped} AND intent_id=$5 AND attempt=$6`, [...args, input.intentId, last.attempt]);
  }
  if (offer.mode === 'subscription') {
    const other = (await tx.query(`SELECT *,expires_at<=clock_timestamp() AS overdue FROM product_checkout_v1
      WHERE ${scoped} AND tenant_id=$5 AND intent_id<>$6 AND mode='subscription' AND status='open'
        AND (session_id IS NOT NULL OR expires_at+${abandonAfter}>clock_timestamp()) LIMIT 1`, [...args, input.tenantId, input.intentId])).rows[0];
    if (other) return { state: 'checkout_in_progress', intentId: other.intent_id as string, sessionId: other.session_id as string | null, url: other.session_url as string | null, pending: other.session_id === null && !other.overdue ? attemptOf(args, other) : null };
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
  await beginPurchase(tx, scope, { intentId: input.intentId, tenantId: input.tenantId, planId: offer.planId });
  const row = (await tx.query(`INSERT INTO product_checkout_v1
    (product_id,gateway,provider_account_id,environment,intent_id,attempt,tenant_id,mode,request,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,date_trunc('second',clock_timestamp())+($10::integer*interval '1 second')) RETURNING *`,
  [...args, input.intentId, last ? safeInteger(last.attempt) + 1 : 1, input.tenantId, offer.mode,
    JSON.stringify({ priceId: requireIdentifier(offer.priceId, 'price id'), quantity, successUrl: input.successUrl, cancelUrl: input.cancelUrl }), ttlSeconds])).rows[0];
  return { state: 'create', ...attemptOf(args, row) };
}
function attemptOf(args: unknown[], row: Record<string, unknown>): CheckoutAttempt {
  const request = row.request as { priceId: string; quantity: number; successUrl: string; cancelUrl: string };
  return {
    intentId: row.intent_id as string, attempt: safeInteger(row.attempt), mode: row.mode as 'payment' | 'subscription', ...request,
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

/** After a definitive provider refusal (see GatewayError), so the account is not held until the deadline. */
export async function rejectCheckout(tx: SqlTransaction, scope: PaymentInboxScope, input: { intentId: string; attempt: number }): Promise<void> {
  await tx.query(`UPDATE product_checkout_v1 SET status='abandoned' WHERE ${scoped} AND intent_id=$5 AND attempt=$6 AND session_id IS NULL AND status='open'`,
    [...parameters(scope), requireIdentifier(input.intentId, 'purchase intent'), input.attempt]);
}

/** Applies a verified event or a provider snapshot. `tenantId` comes from the product's own customer mapping. Idempotent and order-independent. */
export async function applyCheckoutEvent(tx: SqlTransaction, scope: PaymentInboxScope, tenantId: string, event: CheckoutEvent): Promise<{ status: string; paymentStatus: string }> {
  const args = parameters(scope), key = [...args, requireIdentifier(event.intentId, 'purchase intent')];
  if (event.gateway !== scope.gateway) throw new Error('checkout provider mismatch');
  await lockTenant(tx, args, requireIdentifier(tenantId, 'tenant id'));
  const sessionId = requireIdentifier(event.sessionId, 'checkout session');
  const row = (await tx.query(`SELECT * FROM product_checkout_v1 WHERE ${scoped} AND intent_id=$5 AND (session_id=$6 OR (session_id IS NULL AND $7::boolean))
    ORDER BY session_id NULLS LAST,attempt DESC LIMIT 1 FOR UPDATE`, [...key, sessionId, event.status !== 'expired'])).rows[0];
  // An expired session we hold no record of changes nothing, and guessing its attempt could end a newer one.
  if (!row && event.status === 'expired') return { status: 'expired', paymentStatus: 'unpaid' };
  if (!row) throw new Error('unknown checkout session');
  if (row.tenant_id !== tenantId) throw new Error('checkout belongs to another tenant');
  if (row.mode !== event.mode) throw new Error('checkout mode mismatch');

  const status = event.status === 'complete' || row.status === 'complete' ? 'complete' : event.status === 'expired' ? 'expired' : row.status as string;
  const rank: Record<string, number> = { unpaid: 1, failed: 2, paid: 3 };
  const paymentStatus = rank[event.paymentStatus] > rank[row.payment_status as string] ? event.paymentStatus : row.payment_status as string;
  await tx.query(`UPDATE product_checkout_v1 SET session_id=$7,status=$8,payment_status=$9::text,
      payment_failed_at=CASE WHEN $9::text='failed' THEN COALESCE(payment_failed_at,$10::timestamptz) END,
      resolved_at=CASE WHEN $8='expired' OR $9::text='failed' THEN COALESCE(resolved_at,clock_timestamp()) ELSE resolved_at END
    WHERE ${scoped} AND intent_id=$5 AND attempt=$6`, [...key, row.attempt, sessionId, status, paymentStatus, event.occurredAt]);
  if (status === 'complete' && event.resourceId !== undefined) await bindPurchase(tx, scope, event.intentId, event.resourceId);
  return { status, paymentStatus };
}

/** Claims sessions without an outcome so a worker can ask the provider. A claimed session returns after `retrySeconds`. */
export async function claimCheckoutsToVerify(tx: SqlTransaction, scope: PaymentInboxScope, options: { limit?: number; retrySeconds?: number } = {}): Promise<{ intentId: string; sessionId: string; tenantId: string }[]> {
  const { limit = 20, retrySeconds = 600 } = options;
  if (!Number.isInteger(limit) || limit < 1 || limit > 500 || !Number.isInteger(retrySeconds) || retrySeconds < 1) throw new Error('invalid checkout verification policy');
  const { rows } = await tx.query(`WITH due AS MATERIALIZED (SELECT intent_id,attempt FROM product_checkout_v1
      WHERE ${scoped} AND session_id IS NOT NULL AND resolved_at IS NULL AND next_check_at<=statement_timestamp()
      ORDER BY next_check_at LIMIT $5 FOR UPDATE SKIP LOCKED)
    UPDATE product_checkout_v1 c SET next_check_at=clock_timestamp()+($6::integer*interval '1 second') FROM due
    WHERE c.product_id=$1 AND c.gateway=$2 AND c.provider_account_id=$3 AND c.environment=$4 AND c.intent_id=due.intent_id AND c.attempt=due.attempt
    RETURNING c.intent_id,c.session_id,c.tenant_id`, [...parameters(scope), limit, retrySeconds]);
  return rows.map(x => ({ intentId: x.intent_id as string, sessionId: x.session_id as string, tenantId: x.tenant_id as string }));
}
/** Runs in the same transaction when a check changed the status, e.g. to enqueue a product event. */
export type ReconciliationChange = (tx: SqlTransaction, resource: { resourceId: string; type: 'payment' | 'subscription'; tenantId: string; status: string }) => Promise<void>;
export interface CheckoutProvider {
  retrieveSession(sessionId: string): Promise<CheckoutEvent>;
  retrieveState(type: 'payment' | 'subscription', id: string): Promise<ProviderState>;
}
/**
 * Asks the provider about one claimed session and applies the answer: the session, and the payment or subscription behind it.
 * A paid customer gets access even if no webhook ever arrives. Calls the provider outside the transaction.
 */
export async function verifyCheckout(pool: SqlPool, scope: PaymentInboxScope, provider: CheckoutProvider, claimed: { sessionId: string; tenantId: string }, options: { onChange?: ReconciliationChange } = {}): Promise<{ status: string; paymentStatus: string; resolved: boolean }> {
  let event = await provider.retrieveSession(claimed.sessionId);
  const type = event.mode, resourceId = event.status === 'complete' ? event.resourceId : undefined;
  const state = resourceId === undefined ? null : await provider.retrieveState(type, resourceId);
  // The session object never reports a failed asynchronous payment; its resource does.
  if (state && event.paymentStatus === 'unpaid' && (state.status === 'canceled' || (type === 'payment' && state.status === 'failed'))) event = { ...event, paymentStatus: 'failed' };
  return withTransaction(pool, async tx => {
    const result = await applyCheckoutEvent(tx, scope, claimed.tenantId, event);
    if (state && resourceId !== undefined) {
      const outcome = await applyProviderState(tx, scope, { resourceId, type, tenantId: claimed.tenantId }, state);
      if (outcome === 'applied') await options.onChange?.(tx, { resourceId, type, tenantId: claimed.tenantId, status: state.status });
    }
    const resolved = result.status === 'expired' || result.paymentStatus === 'failed' || (result.paymentStatus === 'paid' && state !== null && (type === 'subscription' ? state.status !== 'unknown' : state.status === 'paid'));
    if (resolved) await tx.query(`UPDATE product_checkout_v1 SET resolved_at=COALESCE(resolved_at,clock_timestamp()) WHERE ${scoped} AND session_id=$5`, [...parameters(scope), claimed.sessionId]);
    return { ...result, resolved };
  });
}
/** Sessions past their deadline that nobody could resolve. The expected value is zero. */
export async function countOverdueCheckouts(tx: SqlTransaction, scope: PaymentInboxScope): Promise<number> {
  return safeInteger((await tx.query(`SELECT COUNT(*) AS total FROM product_checkout_v1
    WHERE ${scoped} AND session_id IS NOT NULL AND resolved_at IS NULL
      AND (status='open' OR (status='complete' AND payment_status='paid')) AND expires_at+${abandonAfter}<=statement_timestamp()`, parameters(scope))).rows[0].total);
}
