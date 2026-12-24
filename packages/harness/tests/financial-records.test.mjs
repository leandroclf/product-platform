import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { applyPaymentEvent, ledgerSummary, listPendingReconciliation, PostgresPaymentInbox, reconcilePaymentState, recordSettlement, withTransaction } from '../dist/index.js';
import { openDatabase } from './support/database.mjs';

const scope = { productId: 'fixture-product', providerAccountId: 'fixture-account', gateway: 'stripe', environment: 'sandbox' };
const at = second => new Date(Date.UTC(2026, 9, 25, 12, 0, second)).toISOString();
let db, pool, sequence = 0;
before(async () => { db = await openDatabase(['001_payment_inbox.sql', '002_financial_records.sql', '004_outbox.sql', '006_refund_reversal.sql']); pool = db.pool(); });
after(() => db.destroy());

const event = (resource, action, extra = {}) => {
  const id = 'evt_' + (++sequence);
  return { idempotencyKey: 'stripe:' + id, gateway: 'stripe', externalEventId: id, externalResourceId: resource, type: 'payment', action, status: 'paid', amountMinor: 1000, currency: 'BRL', tenantId: 'tenant-a', occurredAt: at(0), ...extra };
};
const subscription = (resource, status, second, extra = {}) => event(resource, 'customer.subscription.updated', { type: 'subscription', status, amountMinor: undefined, currency: undefined, occurredAt: at(second), ...extra });
const apply = (value, sc = scope) => withTransaction(pool, tx => applyPaymentEvent(tx, sc, value));
const entries = async resource => (await db.query('SELECT kind,amount_minor FROM product_ledger_entry_v1 WHERE external_resource_id=$1 ORDER BY recorded_at', [resource])).rows.map(x => [x.kind, Number(x.amount_minor)]);
const state = async resource => (await db.query('SELECT * FROM product_payment_state_v1 WHERE external_resource_id=$1', [resource])).rows[0];
const summary = tenant => withTransaction(pool, tx => ledgerSummary(tx, scope, tenant));

test('one payment is posted once even when distinct events report it', async () => {
  const first = event('pi_once', 'payment_intent.succeeded');
  assert.deepEqual(await apply(first), { state: 'applied', statusChanged: true, posted: { kind: 'payment', amountMinor: 1000 } });
  assert.equal((await apply(first)).posted, null);
  assert.equal((await apply(event('pi_once', 'payment_intent.succeeded'))).posted, null);
  assert.equal((await apply(event('pi_once', 'invoice.paid'))).posted, null);
  await assert.rejects(() => apply(event('pi_once', 'payment_intent.succeeded', { amountMinor: 999 })), /conflicts with the ledger/);
  assert.deepEqual(await entries('pi_once'), [['payment', 1000]]);
});
test('cumulative refunds add up in any arrival order', async () => {
  await apply(event('pi_order', 'payment_intent.succeeded'));
  assert.equal((await apply(event('pi_order', 'charge.refunded', { amountMinor: 300 }))).posted.amountMinor, -300);
  assert.equal((await apply(event('pi_order', 'charge.refunded', { amountMinor: 100 }))).posted, null);
  assert.equal((await state('pi_order')).status, 'paid');
  assert.equal((await apply(event('pi_order', 'charge.refunded', { amountMinor: 1000, status: 'refunded' }))).posted.amountMinor, -700);
  assert.equal((await state('pi_order')).status, 'refunded');
});
test('a refund that arrives before its payment does not lose either movement', async () => {
  await apply(event('pi_early', 'charge.refunded', { amountMinor: 1000, status: 'refunded' }));
  assert.equal((await apply(event('pi_early', 'payment_intent.succeeded'))).state, 'stale');
  assert.deepEqual(await entries('pi_early'), [['refund', -1000], ['payment', 1000]]);
  assert.equal((await state('pi_early')).status, 'refunded');
});
test('a dispute and its reversal keep the payment status', async () => {
  await apply(event('pi_dispute', 'payment_intent.succeeded', { tenantId: 'tenant-dispute' }));
  await apply(event('pi_dispute', 'charge.dispute.funds_withdrawn', { status: 'unknown', tenantId: 'tenant-dispute' }));
  assert.equal((await summary('tenant-dispute'))[0].disputedMinor, 1000);
  await apply(event('pi_dispute', 'charge.dispute.funds_reinstated', { status: 'unknown', tenantId: 'tenant-dispute' }));
  const [total] = await summary('tenant-dispute');
  assert.deepEqual([total.disputedMinor, total.confirmedNetMinor], [0, 1000]);
  assert.equal((await state('pi_dispute')).status, 'paid');
});
test('currency, tenant and gateway mismatches fail closed', async () => {
  await apply(event('pi_guard', 'payment_intent.succeeded'));
  await assert.rejects(() => apply(event('pi_guard', 'charge.refunded', { amountMinor: 10, currency: 'USD' })), /currency/);
  await assert.rejects(() => apply(event('pi_guard', 'charge.refunded', { amountMinor: 10, tenantId: 'tenant-b' })), /another tenant/);
  await assert.rejects(() => apply(event('pi_guard', 'charge.refunded', { gateway: 'mercado_pago' })), /provider mismatch/);
  await assert.rejects(() => apply(event('pi_x', 'payment_intent.succeeded', { tenantId: undefined })), /tenant/);
  assert.deepEqual(await entries('pi_guard'), [['payment', 1000]]);
});
test('ledger records cannot be changed or removed', async () => {
  await apply(event('pi_immutable', 'payment_intent.succeeded'));
  for (const sql of ['UPDATE product_ledger_entry_v1 SET amount_minor=1', 'DELETE FROM product_ledger_entry_v1', 'TRUNCATE product_ledger_entry_v1', 'DELETE FROM product_ledger_settlement_v1']) {
    await assert.rejects(() => db.query(sql), /append-only/, sql);
  }
});
test('subscription state follows event time, not arrival order', async () => {
  await apply(subscription('sub_time', 'active', 10));
  assert.equal((await apply(subscription('sub_time', 'past_due', 5))).state, 'stale');
  assert.equal((await state('sub_time')).status, 'active');
  assert.equal((await apply(subscription('sub_time', 'canceled', 20))).state, 'applied');
  assert.equal((await apply(subscription('sub_time', 'active', 30))).state, 'stale');
  assert.equal((await state('sub_time')).status, 'canceled');
});
test('repeated past_due events do not move the start of the delinquency', async () => {
  await apply(subscription('sub_since', 'active', 0));
  await apply(subscription('sub_since', 'past_due', 10));
  assert.equal((await apply(subscription('sub_since', 'past_due', 40))).state, 'unchanged');
  assert.equal(new Date((await state('sub_since')).status_since).toISOString(), at(10));
});
test('a same-second conflict keeps the restrictive status until reconciled', async () => {
  await apply(subscription('sub_tie', 'past_due', 10));
  assert.equal((await apply(subscription('sub_tie', 'active', 10))).state, 'conflict');
  assert.equal((await state('sub_tie')).status, 'past_due');
  const pending = await withTransaction(pool, tx => listPendingReconciliation(tx, scope));
  assert.deepEqual(pending, [{ resourceId: 'sub_tie', type: 'subscription', tenantId: 'tenant-a', lastOccurredAt: at(10) }]);
  await withTransaction(pool, tx => reconcilePaymentState(tx, scope, 'sub_tie', { type: 'subscription', tenantId: 'tenant-a', status: 'active', observedAt: at(11) }));
  const row = await state('sub_tie');
  assert.deepEqual([row.status, row.needs_reconciliation], ['active', false]);
  assert.ok(row.reconciled_at);
});
test('a snapshot older than the last event does not clear the pending reconciliation', async () => {
  await apply(subscription('sub_old', 'past_due', 10)); await apply(subscription('sub_old', 'active', 10));
  await withTransaction(pool, tx => reconcilePaymentState(tx, scope, 'sub_old', { type: 'subscription', tenantId: 'tenant-a', status: 'active', observedAt: at(5) }));
  const row = await state('sub_old');
  assert.deepEqual([row.status, row.needs_reconciliation], ['past_due', true]);
});
test('reconciling a refunded payment does not turn it back into paid', async () => {
  await apply(event('pi_rec', 'payment_intent.succeeded'));
  await apply(event('pi_rec', 'charge.refunded', { status: 'refunded' }));
  await withTransaction(pool, tx => reconcilePaymentState(tx, scope, 'pi_rec', { type: 'payment', tenantId: 'tenant-a', status: 'paid', observedAt: at(59) }));
  assert.equal((await state('pi_rec')).status, 'refunded');
});
test('settlement is separate from confirmation and unknown fees stay null', async () => {
  const tenantId = 'tenant-settle';
  await apply(event('pi_s1', 'payment_intent.succeeded', { tenantId })); await apply(event('pi_s2', 'payment_intent.succeeded', { tenantId, amountMinor: 500 }));
  const settle = (id, resource, gross, fee, availableAt = '2026-01-01T00:00:00Z') => withTransaction(pool, tx => recordSettlement(tx, scope, { balanceTransactionId: id, externalResourceId: resource, currency: 'BRL', grossMinor: gross, feeMinor: fee, taxMinor: 0, netMinor: gross - fee, availableAt }));
  assert.equal(await settle('txn_1', 'pi_s1', 1000, 50), 'recorded');
  assert.equal(await settle('txn_1', 'pi_s1', 1000, 50), 'duplicate');
  await assert.rejects(() => settle('txn_1', 'pi_s1', 1000, 51), /identity collision/);
  let [total] = await summary(tenantId);
  assert.deepEqual([total.paidMinor, total.coverage, total.feeMinor, total.settledNetMinor], [1500, 'partial', null, null]);
  await settle('txn_2', 'pi_s2', 500, 25, '2999-01-01T00:00:00Z');
  [total] = await summary(tenantId);
  assert.deepEqual([total.coverage, total.feeMinor, total.settledNetMinor, total.availableNetMinor], ['complete', 75, 1425, 950]);
});
test('a settled payment with an unsettled refund is partial, not overstated', async () => {
  const tenantId = 'tenant-refund';
  await apply(event('pi_ru', 'payment_intent.succeeded', { tenantId })); await apply(event('pi_ru', 'charge.refunded', { tenantId, amountMinor: 400 }));
  const settle = (id, gross, fee) => withTransaction(pool, tx => recordSettlement(tx, scope, { balanceTransactionId: id, externalResourceId: 'pi_ru', currency: 'BRL', grossMinor: gross, feeMinor: fee, taxMinor: 0, netMinor: gross - fee, availableAt: '2026-01-01T00:00:00Z' }));
  await settle('txn_pay', 1000, 50);
  let [total] = await summary(tenantId);
  assert.deepEqual([total.coverage, total.settledNetMinor], ['partial', null]);
  await settle('txn_ref', -400, 0);
  [total] = await summary(tenantId);
  assert.deepEqual([total.coverage, total.confirmedNetMinor, total.settledNetMinor], ['complete', 600, 550]);
});
test('summaries never add currencies or other tenants together', async () => {
  const tenantId = 'tenant-fx';
  await apply(event('pi_brl', 'payment_intent.succeeded', { tenantId })); await apply(event('pi_usd', 'payment_intent.succeeded', { tenantId, currency: 'USD', amountMinor: 7 }));
  assert.deepEqual((await summary(tenantId)).map(x => [x.currency, x.paidMinor]), [['BRL', 1000], ['USD', 7]]);
  assert.deepEqual(await summary('tenant-empty'), []);
});
const reconcile = (resource, status, observedAt, extra = {}) => withTransaction(pool, tx => reconcilePaymentState(tx, scope, resource, { type: 'subscription', tenantId: 'tenant-a', status, observedAt, ...extra }));
test('a cancellation in the same second as the snapshot is not lost', async () => {
  await apply(subscription('sub_ms', 'past_due', 1));
  await reconcile('sub_ms', 'active', '2026-10-25T12:00:10.500Z');
  assert.deepEqual(await apply(subscription('sub_ms', 'canceled', 10)), { state: 'conflict', statusChanged: true, posted: null });
  assert.equal((await state('sub_ms')).status, 'canceled');
});
test('a divergent event slightly older than a snapshot asks for reconciliation', async () => {
  // A local clock ahead of the provider makes a newer event look older.
  await apply(subscription('sub_skew', 'past_due', 1)); await reconcile('sub_skew', 'active', at(40));
  assert.equal((await apply(subscription('sub_skew', 'canceled', 20))).state, 'stale');
  assert.equal((await state('sub_skew')).needs_reconciliation, true);
});
test('a snapshot from the same second as a divergent event decides nothing', async () => {
  await apply(subscription('sub_same', 'past_due', 10)); await apply(subscription('sub_same', 'active', 10));
  await reconcile('sub_same', 'active', '2026-10-25T12:00:10.900Z');
  const row = await state('sub_same');
  assert.deepEqual([row.status, row.needs_reconciliation], ['past_due', true]);
});
test('activation in the same second as creation grants access in any order', async () => {
  await apply(subscription('sub_new1', 'pending', 10)); await apply(subscription('sub_new1', 'active', 10));
  await apply(subscription('sub_new2', 'active', 10)); await apply(subscription('sub_new2', 'pending', 10));
  for (const resource of ['sub_new1', 'sub_new2']) { const row = await state(resource); assert.deepEqual([row.status, row.needs_reconciliation], ['active', false], resource); }
});
test('a failed refund returns the money and the paid status in any arrival order', async () => {
  const refund = resource => event(resource, 'charge.refunded', { status: 'refunded', occurredAt: at(10) });
  const failed = resource => event(resource, 'refund.failed', { status: 'paid', occurredAt: at(20) });
  await apply(event('pi_f1', 'payment_intent.succeeded')); await apply(refund('pi_f1'));
  assert.deepEqual((await apply(failed('pi_f1'))).posted, { kind: 'refund_reversal', amountMinor: 1000 });
  await apply(event('pi_f2', 'payment_intent.succeeded')); await apply(failed('pi_f2')); await apply(refund('pi_f2'));
  for (const resource of ['pi_f1', 'pi_f2']) {
    assert.equal((await entries(resource)).reduce((sum, [, amount]) => sum + amount, 0), 1000, resource);
    const row = await state(resource); assert.deepEqual([row.status, row.needs_reconciliation], ['paid', false], resource);
  }
});
test('a late refund failure does not reopen a payment refunded again', async () => {
  await apply(event('pi_f4', 'payment_intent.succeeded'));
  for (const second of [10, 30]) await apply(event('pi_f4', 'charge.refunded', { status: 'refunded', occurredAt: at(second) }));
  await apply(event('pi_f4', 'refund.failed', { status: 'paid', occurredAt: at(20) }));
  const row = await state('pi_f4'); assert.deepEqual([row.status, row.needs_reconciliation], ['refunded', true]);
});
test('a refund after a failed one is flagged because the cumulative amount is ambiguous', async () => {
  await apply(event('pi_f3', 'payment_intent.succeeded')); await apply(event('pi_f3', 'charge.refunded', { amountMinor: 300, occurredAt: at(10) }));
  await apply(event('pi_f3', 'refund.failed', { amountMinor: 300, occurredAt: at(20) })); await apply(event('pi_f3', 'charge.refunded', { amountMinor: 300, occurredAt: at(30) }));
  assert.equal((await state('pi_f3')).needs_reconciliation, true);
  const confirm = (second, extra) => withTransaction(pool, tx => reconcilePaymentState(tx, scope, 'pi_f3', { type: 'payment', tenantId: 'tenant-a', status: 'paid', observedAt: at(second), ...extra }));
  await confirm(40); assert.equal((await state('pi_f3')).needs_reconciliation, true, 'a status alone says nothing about amounts');
  const refunded = -(await entries('pi_f3')).filter(([kind]) => kind.startsWith('refund')).reduce((sum, [, amount]) => sum + amount, 0);
  await confirm(41, { refundedMinor: refunded + 300 }); assert.equal((await state('pi_f3')).needs_reconciliation, true, 'the ledger disagrees with the provider');
  await confirm(42, { refundedMinor: refunded }); assert.equal((await state('pi_f3')).needs_reconciliation, false);
});
test('a snapshot from the same second does not clear a tie', async () => {
  await apply(subscription('sub_keep', 'past_due', 10)); await apply(subscription('sub_keep', 'active', 10));
  await reconcile('sub_keep', 'past_due', '2026-10-25T12:00:10.300Z'); assert.equal((await state('sub_keep')).needs_reconciliation, true);
  await reconcile('sub_keep', 'active', at(11)); const row = await state('sub_keep'); assert.deepEqual([row.status, row.needs_reconciliation], ['active', false]);
});
test('opposite unsettled movements do not look settled', async () => {
  const tenantId = 'tenant-offset', move = (action, extra) => apply(event('pi_offset', action, { tenantId, ...extra }));
  await move('payment_intent.succeeded'); await move('charge.dispute.funds_withdrawn', { status: 'unknown' }); await move('charge.dispute.funds_reinstated', { status: 'unknown' });
  await withTransaction(pool, tx => recordSettlement(tx, scope, { balanceTransactionId: 'txn_offset', externalResourceId: 'pi_offset', currency: 'BRL', grossMinor: 1000, feeMinor: 50, taxMinor: 0, netMinor: 950, availableAt: at(0) }));
  const [total] = await summary(tenantId);
  assert.deepEqual([total.coverage, total.feeMinor], ['partial', null]);
});
test('a settlement in another currency does not enter this currency total', async () => {
  const tenantId = 'tenant-convert', settle = (id, resource, gross) => withTransaction(pool, tx => recordSettlement(tx, scope, { balanceTransactionId: id, externalResourceId: resource, currency: 'BRL', grossMinor: gross, feeMinor: 10, taxMinor: 0, netMinor: gross - 10, availableAt: at(0) }));
  await apply(event('pi_c1', 'payment_intent.succeeded', { tenantId })); await apply(event('pi_c2', 'payment_intent.succeeded', { tenantId, currency: 'USD' }));
  await settle('txn_c1', 'pi_c1', 1000); await settle('txn_c2', 'pi_c2', 5000);
  const [brl, usd] = await summary(tenantId);
  assert.deepEqual([brl.coverage, brl.feeMinor, brl.settledNetMinor], ['complete', 10, 990]); assert.deepEqual([usd.coverage, usd.feeMinor], ['partial', null]);
});
test('a ledger resource never mixes tenants, even without a state row', async () => {
  await apply(event('pi_mix', 'charge.dispute.funds_withdrawn', { status: 'unknown' }));
  await assert.rejects(() => apply(event('pi_mix', 'payment_intent.succeeded', { tenantId: 'tenant-b' })), /another tenant/);
});
test('raw provider statuses are refused', async () => {
  await assert.rejects(() => reconcile('sub_raw', 'trialing', at(1)), /invalid subscription status/);
  await assert.rejects(() => db.query("INSERT INTO product_payment_state_v1 SELECT product_id,gateway,provider_account_id,environment,'sub_raw2',tenant_id,'subscription','trialing',now(),now() FROM product_payment_state_v1 LIMIT 1"));
});
test('pending reconciliation can be paged past resources that stay pending', async () => {
  const list = options => withTransaction(pool, tx => listPendingReconciliation(tx, scope, options)), all = await list();
  assert.ok(all.length >= 3); const [first] = await list({ limit: 1 });
  assert.deepEqual([first, ...await list({ after: first })], all);
});
const gateway = value => ({ name: 'stripe', verifyWebhook: async () => true, normalizeWebhook: async () => value });
const input = { rawBody: 'synthetic', headers: new Headers(), url: new URL('https://example.invalid') };
test('a handler failure after posting leaves no entry and the retry posts once', async () => {
  const inbox = new PostgresPaymentInbox(pool, { retryDelaySeconds: 0 }), value = event('pi_retry', 'payment_intent.succeeded');
  await inbox.ingest(scope, 'tenant-a', gateway(value), input);
  assert.equal(await inbox.processNext(scope, async (tx, e) => { await applyPaymentEvent(tx, scope, e); throw new Error('later failure'); }), 'retry');
  assert.deepEqual(await entries('pi_retry'), []);
  assert.equal(await inbox.processNext(scope, async (tx, e) => { await applyPaymentEvent(tx, scope, e); }), 'processed');
  assert.deepEqual(await entries('pi_retry'), [['payment', 1000]]);
});
test('concurrent sessions reporting one payment and its refunds post exact totals', async t => {
  if (!db.concurrent) return t.skip('requires independent PostgreSQL sessions');
  const values = [...Array.from({ length: 6 }, () => event('pi_race', 'payment_intent.succeeded')), ...[100, 400, 250, 600].map(amountMinor => event('pi_race', 'charge.refunded', { amountMinor }))];
  await Promise.all(values.map(value => apply(value)));
  const rows = await entries('pi_race');
  assert.equal(rows.filter(([kind]) => kind === 'payment').length, 1);
  assert.equal(rows.filter(([kind]) => kind === 'refund').reduce((sum, [, amount]) => sum + amount, 0), -600);
});
