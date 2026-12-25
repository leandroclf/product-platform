import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { applyPaymentEvent, consumeRate, ledgerSummary, purgeFinished, runReconciliation, withTransaction } from '../dist/index.js';
import { openDatabase } from './support/database.mjs';

const scope = { productId: 'fixture-product', providerAccountId: 'fixture-account', gateway: 'stripe', environment: 'sandbox' };
let db, pool, sequence = 0;
before(async () => { db = await openDatabase(['001_payment_inbox.sql', '002_financial_records.sql', '003_purchase_intents.sql', '004_outbox.sql', '005_usage.sql', '006_refund_reversal.sql', '007_checkout.sql', '008_invoices.sql', '009_account_keys.sql', '010_checkout_recovery.sql', '011_rate_limit.sql', '012_operations.sql', '013_invoice_recovery.sql', '014_recheck_unconfirmed_checkouts.sql']); pool = db.pool(); });
after(() => db.destroy());
const run = work => withTransaction(pool, work);
const event = (id, type, status, occurredAt, extra = {}) => run(tx => applyPaymentEvent(tx, scope, { idempotencyKey: 'k', gateway: 'stripe', externalEventId: 'evt_' + (++sequence), externalResourceId: id, type, action: 'x', status, tenantId: 't1', occurredAt, ...extra }));
const states = async () => Object.fromEntries((await db.query('SELECT external_resource_id,status,needs_reconciliation FROM product_payment_state_v1')).rows.map(x => [x.external_resource_id, [x.status, x.needs_reconciliation]]));
const ago = seconds => new Date(Math.floor(Date.now() / 1000 - seconds) * 1000).toISOString();
const provider = answers => ({ asked: [], async retrieveState(type, id) { this.asked.push(id); if (!answers[id]) throw new Error('unavailable'); return { observedAt: new Date().toISOString(), ...answers[id] }; } });

test('a tie is resolved by the provider, and a failing resource does not block it', async () => {
  for (const id of ['sub_tie', 'sub_down']) { await event(id, 'subscription', 'active', ago(60)); await event(id, 'subscription', 'past_due', ago(50)); }
  await db.query('UPDATE product_payment_state_v1 SET needs_reconciliation=true');
  const source = provider({ sub_tie: { status: 'active' } }), changes = [];
  const result = await runReconciliation(pool, scope, source, { onChange: async (_, x) => { changes.push([x.resourceId, x.status]); } });
  assert.deepEqual([result.checked, result.failed], [2, 1]); assert.deepEqual((await states()).sub_tie, ['active', false]); assert.equal((await states()).sub_down[1], true);
  assert.deepEqual(changes, [['sub_tie', 'active']]); assert.equal((await runReconciliation(pool, scope, source)).checked, 0, 'waits for the next turn');
});
test('a lost cancellation is noticed', async () => {
  await event('sub_silent', 'subscription', 'active', ago(41 * 86_400)); await event('sub_fresh', 'subscription', 'active', ago(60));
  const source = provider({ sub_silent: { status: 'canceled' } }); await runReconciliation(pool, scope, source); assert.deepEqual(source.asked, ['sub_silent']); assert.equal((await states()).sub_silent[0], 'canceled');
});
test('a flagged payment clears only when the refunds match', async () => {
  await event('pi_1', 'payment', 'paid', ago(60), { action: 'payment_intent.succeeded', amountMinor: 1000, currency: 'BRL' }); await event('pi_1', 'payment', 'refunded', ago(50), { action: 'charge.refunded', amountMinor: 1000, currency: 'BRL' });
  await event('pi_1', 'payment', 'paid', ago(40), { action: 'refund.failed', amountMinor: 1000, currency: 'BRL' });
  // Snapshots of the same second never clear a flag, so each one is a little later than the previous.
  let later = 0; const check = async refundedMinor => { await db.query("UPDATE product_payment_state_v1 SET needs_reconciliation=true,next_check_at=NULL WHERE external_resource_id='pi_1'"); await runReconciliation(pool, scope, provider({ pi_1: { observedAt: new Date(Date.now() + 5000 * ++later).toISOString(), status: 'paid', amountMinor: 1000, currency: 'BRL', refundedMinor } })); return (await states()).pi_1[1]; };
  assert.equal(await check(1000), true); assert.equal((await run(tx => ledgerSummary(tx, scope, 't1')))[0].refundedMinor, 0, 'a failed refund is never posted again'); assert.equal(await check(0), false);
});
test('retention removes finished messages only', async () => {
  const inbox = (id, state, days, extra = '') => db.query(`INSERT INTO product_payment_inbox_v1 (product_id,gateway,provider_account_id,environment,external_event_id,tenant_id,external_resource_id,payload,payload_sha256,state,processed_at)
    VALUES ('fixture-product','stripe','fixture-account','sandbox','${id}','t1','r','{}','${'0'.repeat(64)}','${state}',${state === 'processed' ? `clock_timestamp()-interval '${days} days'` : 'NULL'})`);
  await inbox('old', 'processed', 31); await inbox('replayed', 'processed', 31); await inbox('recent', 'processed', 29); await inbox('dead', 'dead_letter', 99); await inbox('waiting', 'pending', 99);
  await db.query("INSERT INTO product_payment_inbox_replay_v1 (replay_id,product_id,gateway,provider_account_id,environment,external_event_id,actor_id,reason_code) VALUES ('r1','fixture-product','stripe','fixture-account','sandbox','replayed','a','b')");
  for (const [id, days] of [['m-old', 31], ['m-new', 1]]) await db.query(`INSERT INTO product_outbox_v1 (product_id,environment,message_id,topic,payload,payload_sha256,state,delivered_at) VALUES ('fixture-product','sandbox','${id}','t','{}','${'0'.repeat(64)}','delivered',clock_timestamp()-interval '${days} days')`);
  await run(tx => consumeRate(tx, scope, { name: 'x', subject: 'y', limit: 1, windowSeconds: 1 })); await db.query("UPDATE product_rate_window_v1 SET expires_at=clock_timestamp()-interval '2 days'");
  await assert.rejects(() => run(tx => purgeFinished(tx, scope, { olderThanDays: 29 })), /retention/);
  assert.deepEqual(await run(tx => purgeFinished(tx, scope, { olderThanDays: 30 })), { inbox: 1, outbox: 1, rateWindows: 1 });
  assert.deepEqual((await db.query('SELECT external_event_id AS id FROM product_payment_inbox_v1 ORDER BY 1')).rows.map(x => x.id), ['dead', 'recent', 'replayed', 'waiting']);
});
