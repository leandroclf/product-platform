import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { StripeAdapter } from './stripe.js';

const adapter = new StripeAdapter('unused', 'synthetic');
function normalize(type: string, object: Record<string, unknown>) {
  const rawBody = JSON.stringify({ id: 'evt_1', type, created: 1_700_000_000, data: { object } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac('sha256', 'synthetic').update(t + '.' + rawBody).digest('hex');
  return adapter.normalizeWebhook({ rawBody, headers: new Headers({ 'stripe-signature': `t=${t},v1=${v1}` }), url: new URL('https://example.invalid') });
}
const charge = { id: 'ch_1', payment_intent: 'pi_1', status: 'succeeded', amount: 1000, currency: 'brl' };

test('a refund reports the refunded amount on the payment resource, never a new full payment', async () => {
  const partial = await normalize('charge.refunded', { ...charge, amount_refunded: 300, refunded: false });
  assert.deepEqual([partial.externalResourceId, partial.amountMinor, partial.status], ['pi_1', 300, 'paid']);
  const full = await normalize('charge.refunded', { ...charge, amount_refunded: 1000, refunded: true });
  assert.deepEqual([full.externalResourceId, full.amountMinor, full.status], ['pi_1', 1000, 'refunded']);
});
test('a dispute belongs to the disputed payment and does not claim a payment status', async () => {
  const dispute = await normalize('charge.dispute.funds_withdrawn', { id: 'dp_1', charge: 'ch_1', payment_intent: 'pi_1', amount: 1000, currency: 'brl', status: 'needs_response' });
  assert.deepEqual([dispute.externalResourceId, dispute.amountMinor, dispute.status], ['pi_1', 1000, 'unknown']);
});
test('a failed refund refers to the payment whose money came back', async () => {
  const failed = await normalize('refund.failed', { id: 're_1', charge: 'ch_1', payment_intent: 'pi_1', amount: 300, currency: 'brl', status: 'failed' });
  assert.deepEqual([failed.externalResourceId, failed.amountMinor, failed.status, failed.type], ['pi_1', 300, 'paid', 'payment']);
});
test('subscription lifecycle states are not lost', async () => {
  for (const [provider, expected] of [['trialing', 'active'], ['incomplete', 'pending'], ['incomplete_expired', 'canceled'], ['paused', 'paused'], ['past_due', 'past_due'], ['active', 'active'], ['unpaid', 'failed'], ['something_new', 'unknown']]) {
    assert.equal((await normalize('customer.subscription.updated', { id: 'sub_1', status: provider })).status, expected, provider);
  }
});
test('objects that are not payments or subscriptions carry no payment status', async () => {
  for (const [type, status] of [['subscription_schedule.updated', 'active'], ['setup_intent.succeeded', 'succeeded'], ['refund.updated', 'succeeded'], ['charge.refund.updated', 'succeeded'], ['payout.canceled', 'canceled']]) {
    assert.equal((await normalize(type!, { id: 'obj_1', status })).status, 'unknown', type);
  }
  assert.equal((await normalize('charge.succeeded', { id: 'ch_1', status: 'succeeded' })).status, 'paid');
});
test('payment intent behavior is unchanged', async () => {
  const paid = await normalize('payment_intent.succeeded', { id: 'pi_1', status: 'succeeded', amount: 1000, amount_received: 1000, currency: 'brl' });
  assert.deepEqual([paid.externalResourceId, paid.amountMinor, paid.status, paid.currency], ['pi_1', 1000, 'paid', 'BRL']);
});
test('reconciliation snapshots are read-only and bound to the requested resource', async () => {
  const original = globalThis.fetch, calls: [string, RequestInit | undefined][] = [];
  let id = 'sub_1';
  globalThis.fetch = async (url, init) => { calls.push([String(url), init]); return Response.json({ id, status: 'trialing' }); };
  try {
    const snapshot = await adapter.retrieveState('subscription', 'sub_1');
    assert.equal(snapshot.status, 'active');
    assert.equal(calls[0][0], 'https://api.stripe.com/v1/subscriptions/sub_1');
    assert.equal(calls[0][1]?.method, undefined);
    id = 'sub_other';
    await assert.rejects(() => adapter.retrieveState('subscription', 'sub_1'), /different resource/);
  } finally { globalThis.fetch = original; }
});
