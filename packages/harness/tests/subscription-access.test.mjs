import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { applyPaymentEvent, beginPurchase, bindPurchase, resolveAccess, withTransaction } from '../dist/index.js';
import { openDatabase } from './support/database.mjs';

const scope = { productId: 'fixture-product', providerAccountId: 'fixture-account', gateway: 'stripe', environment: 'sandbox' };
let db, pool, sequence = 0;
before(async () => { db = await openDatabase(['002_financial_records.sql', '003_purchase_intents.sql', '007_checkout.sql', '008_invoices.sql', '010_checkout_recovery.sql']); pool = db.pool(); });
after(() => db.destroy());
const run = work => withTransaction(pool, work);
const begin = (intentId, tenantId, planId = 'pro') => run(tx => beginPurchase(tx, scope, { intentId, tenantId, planId }));
const bind = (intentId, resource) => run(tx => bindPurchase(tx, scope, intentId, resource));
const access = (tenantId, graceSeconds = 3600) => run(tx => resolveAccess(tx, scope, tenantId, { graceSeconds }));
const status = (resource, tenantId, value, occurredAt = new Date()) => run(tx => applyPaymentEvent(tx, scope, { idempotencyKey: 'k', gateway: 'stripe', externalEventId: 'evt_' + (++sequence), externalResourceId: resource, type: 'subscription', action: 'customer.subscription.updated', status: value, tenantId, occurredAt: occurredAt.toISOString() }));
const ago = seconds => new Date(Date.now() - seconds * 1000);

test('repeating an intent returns the same provider key; changing it fails', async () => {
  const first = await begin('i-repeat', 't-repeat'), second = await begin('i-repeat', 't-repeat');
  assert.deepEqual([first.created, second.created, first.idempotencyKey === second.idempotencyKey], [true, false, true]);
  const long = await begin('i'.repeat(255), 't-repeat'); assert.ok(long.idempotencyKey.length <= 255);
  const other = await run(tx => beginPurchase(tx, { ...scope, productId: 'other-product' }, { intentId: 'i-repeat', tenantId: 't-repeat', planId: 'pro' }));
  assert.notEqual(other.idempotencyKey, first.idempotencyKey, 'products sharing a provider account must not share keys');
  await assert.rejects(() => begin('i-repeat', 't-other'), /identity collision/);
  await assert.rejects(() => begin('i-repeat', 't-repeat', 'enterprise'), /identity collision/);
});
test('access requires a confirmed subscription', async () => {
  assert.equal((await access('t-flow')).reason, 'no_purchase');
  await begin('i-flow', 't-flow'); assert.equal((await access('t-flow')).reason, 'not_confirmed');
  await bind('i-flow', 'sub_flow'); assert.equal((await access('t-flow')).reason, 'not_confirmed');
  await status('sub_flow', 't-flow', 'pending', ago(10)); assert.equal((await access('t-flow')).allowed, false);
  await status('sub_flow', 't-flow', 'active'); assert.deepEqual(await access('t-flow'), { allowed: true, planId: 'pro', reason: 'active', graceEndsAt: null });
});
test('a webhook that arrives before the binding takes effect once bound', async () => {
  await status('sub_first', 't-first', 'active'); await begin('i-first', 't-first');
  assert.equal((await access('t-first')).allowed, false);
  assert.equal(await bind('i-first', 'sub_first'), 'bound'); assert.equal(await bind('i-first', 'sub_first'), 'unchanged');
  assert.equal((await access('t-first')).allowed, true);
});
test('grace counts from the start of the delinquency', async () => {
  await begin('i-grace', 't-grace'); await bind('i-grace', 'sub_grace');
  await status('sub_grace', 't-grace', 'past_due', ago(100)); await status('sub_grace', 't-grace', 'past_due', ago(1));
  const within = await access('t-grace', 200); assert.equal(within.reason, 'grace_period'); assert.ok(Date.parse(within.graceEndsAt) > Date.now());
  assert.deepEqual(await access('t-grace', 50), { allowed: false, planId: null, reason: 'grace_expired', graceEndsAt: null });
});
test('a subscription cannot be claimed by another tenant', async () => {
  await begin('i-own', 't-own'); await bind('i-own', 'sub_own'); await status('sub_own', 't-own', 'active');
  await begin('i-thief', 't-thief'); await assert.rejects(() => bind('i-thief', 'sub_own'));
  assert.equal((await access('t-thief')).allowed, false);
  await status('sub_unbound', 't-own', 'active'); await bind('i-thief', 'sub_unbound');
  assert.equal((await access('t-thief')).allowed, false, 'state of another tenant grants nothing');
  await assert.rejects(() => bind('i-own', 'sub_else'), /already bound/); await assert.rejects(() => bind('missing', 'sub_z'), /unknown/);
});
test('an active subscription wins over an older canceled one', async () => {
  await begin('i-old', 't-two', 'starter'); await bind('i-old', 'sub_old'); await status('sub_old', 't-two', 'canceled');
  assert.equal((await access('t-two')).reason, 'inactive');
  await begin('i-new', 't-two'); await bind('i-new', 'sub_new'); await status('sub_new', 't-two', 'active');
  assert.equal((await access('t-two')).planId, 'pro');
});
