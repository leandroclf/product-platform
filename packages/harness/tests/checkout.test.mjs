import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { applyCheckoutEvent, applyPaymentEvent, beginCheckout, claimCheckoutsToVerify, countOverdueCheckouts, recordCheckout, resolveAccess, withTransaction } from '../dist/index.js';
import { openDatabase } from './support/database.mjs';

const scope = { productId: 'fixture-product', providerAccountId: 'fixture-account', gateway: 'stripe', environment: 'sandbox' };
const pro = { planId: 'pro', mode: 'subscription', priceId: 'price_pro' }, pack = { planId: 'pack', mode: 'payment', priceId: 'price_pack' };
let db, pool, sequence = 0;
before(async () => { db = await openDatabase(['002_financial_records.sql', '003_purchase_intents.sql', '004_outbox.sql', '006_refund_reversal.sql', '007_checkout.sql']); pool = db.pool(); });
after(() => db.destroy());
const run = work => withTransaction(pool, work);
const begin = (tenantId, intentId, offer = pro, extra = {}) => run(tx => beginCheckout(tx, scope, { intentId, tenantId, offer, successUrl: 'https://app.test/ok', cancelUrl: 'https://app.test/no', ...extra }));
const record = (intentId, attempt, sessionId) => run(tx => recordCheckout(tx, scope, { intentId, attempt, sessionId, url: 'https://pay.test/' + sessionId }));
const event = (tenantId, intentId, sessionId, patch = {}) => run(tx => applyCheckoutEvent(tx, scope, tenantId, { gateway: 'stripe', externalEventId: 'evt_' + (++sequence), sessionId, intentId, customerId: 'cus', mode: 'subscription', status: 'complete', paymentStatus: 'paid', action: 'x', occurredAt: new Date().toISOString(), ...patch }));
const pay = (tenantId, externalResourceId, action, status, extra = {}) => run(tx => applyPaymentEvent(tx, scope, { idempotencyKey: 'k', gateway: 'stripe', externalEventId: 'evt_' + (++sequence), externalResourceId, type: 'payment', action, status, amountMinor: 1000, currency: 'BRL', tenantId, occurredAt: new Date(Date.now() + ++sequence * 1000).toISOString(), ...extra }));
const subscription = (tenantId, id, status) => pay(tenantId, id, 'customer.subscription.updated', status, { type: 'subscription', amountMinor: undefined, currency: undefined });
const access = tenantId => run(tx => resolveAccess(tx, scope, tenantId, { graceSeconds: 3600 }));
const overdue = (intentId, interval) => db.query(`UPDATE product_checkout_v1 SET expires_at=clock_timestamp()-interval '${interval}' WHERE intent_id='${intentId}'`);

test('a retry sends identical parameters and an open session is reused', async () => {
  const first = await begin('t-retry', 'i-retry'), second = await begin('t-retry', 'i-retry', pro, { successUrl: 'https://app.test/changed' });
  assert.equal(first.state, 'create'); assert.deepEqual(second, first);
  await record('i-retry', 1, 'cs_retry'); await record('i-retry', 1, 'cs_retry');
  assert.deepEqual(await begin('t-retry', 'i-retry'), { state: 'open', sessionId: 'cs_retry', url: 'https://pay.test/cs_retry' });
  await assert.rejects(() => record('i-retry', 1, 'cs_other'), /another session/);
  await assert.rejects(() => begin('t-thief', 'i-retry'), /identity collision/);
});
test('the local clock never opens a second payable session', async () => {
  await begin('t-late', 'i-late'); await record('i-late', 1, 'cs_late'); await overdue('i-late', '3 hours');
  assert.deepEqual(await begin('t-late', 'i-late'), { state: 'verifying' });
  assert.equal(await run(tx => countOverdueCheckouts(tx, scope)), 1);
  await event('t-late', 'i-late', 'cs_late', { status: 'expired', paymentStatus: 'unpaid' });
  const next = await begin('t-late', 'i-late'); assert.deepEqual([next.state, next.attempt], ['create', 2]);
  assert.equal(await run(tx => countOverdueCheckouts(tx, scope)), 0);
});
test('a session we never learned about blocks until its webhook could no longer come', async () => {
  await begin('t-lost', 'i-lost'); await overdue('i-lost', '10 minutes'); assert.equal((await begin('t-lost', 'i-lost')).state, 'verifying');
  await overdue('i-lost', '61 minutes'); assert.equal((await begin('t-lost', 'i-lost')).attempt, 2);
});
test('an account has one subscription at a time', async () => {
  await begin('t-one', 'i-a'); assert.equal((await begin('t-one', 'i-b')).state, 'checkout_in_progress');
  await record('i-a', 1, 'cs_a'); await event('t-one', 'i-a', 'cs_a', { resourceId: 'sub_a' });
  assert.equal((await begin('t-one', 'i-b')).state, 'subscription_exists', 'before the subscription event arrives');
  await subscription('t-one', 'sub_a', 'active'); assert.equal((await begin('t-one', 'i-b')).state, 'subscription_exists');
  assert.equal((await begin('t-one', 'i-pack', pack)).state, 'create', 'one-off purchases are independent');
  await subscription('t-one', 'sub_a', 'canceled'); assert.equal((await begin('t-one', 'i-b')).state, 'create');
});
test('simultaneous subscription purchases open one session', { skip: !process.env.TEST_DATABASE_URL && 'requires independent PostgreSQL sessions' }, async () => {
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => begin('t-race', 'i-race' + i)));
  assert.equal(results.filter(x => x.state === 'create').length, 1);
});
test('a completed session with a pending payment grants nothing until confirmed', async () => {
  await begin('t-async', 'i-async'); await record('i-async', 1, 'cs_async');
  await event('t-async', 'i-async', 'cs_async', { resourceId: 'sub_async', paymentStatus: 'unpaid' }); await subscription('t-async', 'sub_async', 'active');
  assert.equal((await access('t-async')).reason, 'not_confirmed');
  await event('t-async', 'i-async', 'cs_async', { resourceId: 'sub_async', paymentStatus: 'paid' }); assert.equal((await access('t-async')).allowed, true);
  await event('t-async', 'i-async', 'cs_async', { resourceId: 'sub_async', paymentStatus: 'unpaid' }); assert.equal((await access('t-async')).allowed, true, 'a redelivery does not regress');
});
test('a failed asynchronous payment ends the purchase', async () => {
  await begin('t-fail', 'i-fail', pack); await record('i-fail', 1, 'cs_fail');
  await event('t-fail', 'i-fail', 'cs_fail', { mode: 'payment', resourceId: 'pi_fail', paymentStatus: 'failed' });
  assert.equal((await begin('t-fail', 'i-fail', pack)).state, 'failed'); assert.equal((await access('t-fail')).allowed, false);
});
test('the webhook may arrive before the session is recorded', async () => {
  await begin('t-fast', 'i-fast'); await event('t-fast', 'i-fast', 'cs_fast', { resourceId: 'sub_fast' }); await record('i-fast', 1, 'cs_fast');
  assert.deepEqual(await begin('t-fast', 'i-fast'), { state: 'completed', paymentStatus: 'paid' });
});
test('an event cannot bind a purchase of another tenant, mode or session', async () => {
  await begin('t-own', 'i-own'); await record('i-own', 1, 'cs_own');
  await assert.rejects(() => event('t-thief', 'i-own', 'cs_own', { resourceId: 'sub_x' }), /another tenant/);
  await assert.rejects(() => event('t-own', 'i-own', 'cs_own', { mode: 'payment', resourceId: 'pi_x' }), /mode mismatch/);
  await assert.rejects(() => event('t-own', 'i-own', 'cs_else', { resourceId: 'sub_x' }), /unknown checkout/);
  assert.equal((await begin('t-own', 'i-own')).state, 'open');
});
test('one-off access follows the money', async () => {
  const tenant = 't-pack', allowed = async () => (await access(tenant)).allowed;
  await begin(tenant, 'i-p', pack); await record('i-p', 1, 'cs_p'); await event(tenant, 'i-p', 'cs_p', { mode: 'payment', resourceId: 'pi_p' });
  assert.equal((await access(tenant)).reason, 'not_confirmed', 'a paid session without the payment event is not money');
  await pay(tenant, 'pi_p', 'payment_intent.succeeded', 'paid'); assert.equal((await access(tenant)).planId, 'pack');
  await pay(tenant, 'pi_p', 'charge.refunded', 'paid', { amountMinor: 300 }); assert.equal(await allowed(), true, 'partial refund');
  await pay(tenant, 'pi_p', 'charge.refunded', 'refunded'); assert.equal((await access(tenant)).reason, 'inactive');
  await pay(tenant, 'pi_p', 'refund.failed', 'paid', { amountMinor: 700 }); assert.equal(await allowed(), true, 'failed refund');
  await pay(tenant, 'pi_p', 'charge.dispute.funds_withdrawn', 'unknown', { amountMinor: 700 }); assert.equal(await allowed(), false, 'dispute');
  await pay(tenant, 'pi_p', 'charge.dispute.funds_reinstated', 'unknown', { amountMinor: 700 }); assert.equal(await allowed(), true);
});
test('sessions without an outcome are claimed once per interval', async () => {
  await db.query("UPDATE product_checkout_v1 SET next_check_at=clock_timestamp()+interval '1 day'");
  await begin('t-claim', 'i-claim'); await record('i-claim', 1, 'cs_claim');
  const claim = () => run(tx => claimCheckoutsToVerify(tx, scope));
  assert.deepEqual(await claim(), [], 'too recent'); await db.query("UPDATE product_checkout_v1 SET next_check_at=clock_timestamp()-interval '1 second' WHERE session_id='cs_claim'");
  assert.deepEqual(await claim(), [{ intentId: 'i-claim', sessionId: 'cs_claim', tenantId: 't-claim' }]); assert.deepEqual(await claim(), []);
});
