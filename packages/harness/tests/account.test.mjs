import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { applyInvoiceEvent, applyPaymentEvent, authenticateApiKey, beginCheckout, closureBlockers, confirmApiKey, consumeRate, exportTenant, issueApiKey, listApiKeys, listAudit, recordAudit, revokeAllApiKeys, revokeApiKey, withTransaction } from '../dist/index.js';
import { openDatabase } from './support/database.mjs';

const scope = { productId: 'fixture-product', environment: 'sandbox' }, payments = { ...scope, providerAccountId: 'fixture-account', gateway: 'stripe' };
let db, pool;
before(async () => { db = await openDatabase(['001_payment_inbox.sql', '002_financial_records.sql', '003_purchase_intents.sql', '004_outbox.sql', '005_usage.sql', '006_refund_reversal.sql', '007_checkout.sql', '008_invoices.sql', '009_account_keys.sql', '010_checkout_recovery.sql', '011_rate_limit.sql', '012_operations.sql', '013_invoice_recovery.sql', '014_recheck_unconfirmed_checkouts.sql']); pool = db.pool(); });
after(() => db.destroy());
const run = work => withTransaction(pool, work);
const issue = (tenantId, role = 'owner', extra = {}) => run(tx => issueApiKey(tx, scope, { tenantId, role, ...extra })), auth = key => run(tx => authenticateApiKey(tx, scope, key)), revoke = (tenantId, keyId) => run(tx => revokeApiKey(tx, scope, tenantId, keyId));

test('keys authenticate their tenant only and are never stored', async () => {
  const { key, keyId } = await issue('t1'); assert.deepEqual(await auth(key), { tenantId: 't1', keyId, role: 'owner' });
  for (const bad of ['', key.slice(0, -1), key.slice(0, -1) + (key.endsWith('0') ? '1' : '0'), key.replace(keyId, '0'.repeat(18))]) assert.equal(await auth(bad), null);
  assert.equal(await run(tx => authenticateApiKey(tx, { ...scope, environment: 'production' }, key)), null);
  assert.ok(!JSON.stringify((await db.query('SELECT * FROM product_api_key_v1')).rows).includes(key.split('_')[2]));
  const [listed] = await run(tx => listApiKeys(tx, scope, 't1')); assert.ok(listed.lastUsedAt); assert.ok(!JSON.stringify(listed).includes('sha256'));
});
test('rotation works and the account never loses its last owner', async () => {
  const a = await issue('t2'), member = await issue('t2', 'member'), temporary = await issue('t2', 'owner', { expiresInSeconds: 3600 });
  assert.equal(await revoke('t2', a.keyId), 'last_owner', 'an expiring owner does not count'); const b = await issue('t2');
  assert.equal(await revoke('t1', a.keyId), 'not_found', 'another tenant'); assert.equal(await revoke('t2', a.keyId), 'revoked'); assert.equal(await revoke('t2', a.keyId), 'already_revoked');
  assert.equal(await auth(a.key), null); assert.ok(await auth(b.key)); assert.equal(await revoke('t2', member.keyId), 'revoked');
  await db.query('UPDATE product_api_key_v1 SET expires_at=clock_timestamp() WHERE key_id=$1', [temporary.keyId]); assert.equal(await auth(temporary.key), null);
});
test('two owners revoking each other leave one', { skip: !process.env.TEST_DATABASE_URL && 'requires independent PostgreSQL sessions' }, async () => {
  const a = await issue('t3'), b = await issue('t3'); assert.deepEqual((await Promise.all([revoke('t3', a.keyId), revoke('t3', b.keyId)])).sort(), ['last_owner', 'revoked']);
});
test('active keys are bounded and labels are limited', async () => { await issue('t4', 'owner', { maxActive: 1 }); await assert.rejects(() => issue('t4', 'member', { maxActive: 1 }), /too many/); await assert.rejects(() => issue('t4', 'member', { label: 'x'.repeat(81) }), /label/); });
test('audit rolls back with its change and accepts identifiers only', async () => {
  const entry = { tenantId: 't5', actor: 'key-1', action: 'api_key.revoked', target: 'k2' };
  await run(tx => recordAudit(tx, scope, entry)); await assert.rejects(() => run(async tx => { await recordAudit(tx, scope, entry); throw new Error('undo'); }), /undo/); await run(tx => recordAudit(tx, scope, { ...entry, target: undefined }));
  await assert.rejects(() => run(tx => recordAudit(tx, scope, { ...entry, target: 'person@example.test' })), /audit target/);
  const page = await run(tx => listAudit(tx, scope, 't5', { limit: 1 })); assert.equal(page[0].target, null);
  assert.deepEqual((await run(tx => listAudit(tx, scope, 't5', { before: page[0].auditId }))).map(x => x.target), ['k2']);
});
test('rate windows count per subject and refuse above the limit', async () => {
  const hit = subject => run(tx => consumeRate(tx, scope, { name: 'api', subject, limit: 2, windowSeconds: 86_400 }));
  assert.deepEqual([(await hit('a')).allowed, (await hit('a')).allowed, (await hit('a')).allowed, (await hit('b')).allowed], [true, true, false, true]);
  assert.ok((await hit('a')).retryAfterSeconds > 0); assert.ok(!JSON.stringify((await db.query('SELECT bucket FROM product_rate_window_v1')).rows).includes('"a"'));
});
test('simultaneous hits never exceed the limit', { skip: !process.env.TEST_DATABASE_URL && 'requires independent PostgreSQL sessions' }, async () => {
  const hits = await Promise.all(Array.from({ length: 20 }, () => run(tx => consumeRate(tx, scope, { name: 'race', subject: 'x', limit: 7, windowSeconds: 86_400 })))); assert.equal(hits.filter(x => x.allowed).length, 7);
});
const event = (tenantId, id, type, status, extra = {}) => run(tx => applyPaymentEvent(tx, payments, { idempotencyKey: 'k', gateway: 'stripe', externalEventId: 'evt_' + id + status, externalResourceId: id, type, action: type === 'payment' && status === 'paid' ? 'payment_intent.succeeded' : 'x', status, amountMinor: 100, currency: 'BRL', tenantId, occurredAt: new Date(Date.now() + (status === 'canceled' ? 5000 : 0)).toISOString(), ...extra }));
test('an export covers one tenant and no secret', async () => {
  const { key } = await issue('t6', 'owner', { label: 'only-t6' }); await issue('t7', 'owner', { label: 'only-t7' }); await event('t6', 'pi_6', 'payment', 'paid'); await event('t7', 'pi_7', 'payment', 'paid');
  const data = await run(tx => exportTenant(tx, payments, 't6')), text = JSON.stringify(data);
  assert.ok(text.includes('only-t6') && text.includes('pi_6')); assert.ok(!text.includes('t7') && !text.includes('pi_7') && !text.includes('sha256') && !text.includes(key)); assert.equal(data.sections.ledger[0].amount_minor, '100');
  assert.deepEqual((await run(tx => exportTenant(tx, payments, 't2', { maxRowsPerSection: 1 }))).truncated, ['apiKeys']);
});
test('an account that can still be charged cannot be closed', async () => {
  const blockers = tenantId => run(tx => closureBlockers(tx, payments, tenantId)); assert.deepEqual(await blockers('t8'), []);
  await event('t8', 'sub_8', 'subscription', 'past_due'); await event('t8', 'pi_8', 'payment', 'pending');
  await run(tx => beginCheckout(tx, payments, { intentId: 'i8', tenantId: 't8', offer: { planId: 'pack', mode: 'payment', priceId: 'price' }, successUrl: 'https://a.test', cancelUrl: 'https://a.test' }));
  await run(tx => applyInvoiceEvent(tx, payments, 't8', { gateway: 'stripe', externalEventId: 'e', action: 'invoice.updated', occurredAt: new Date().toISOString(), invoiceId: 'in_8', customerId: 'c', status: 'uncollectible', amountDueMinor: 1, amountPaidMinor: 0, currency: 'BRL', issuedAt: new Date().toISOString() }));
  assert.deepEqual((await blockers('t8')).sort(), ['open_checkout', 'pending_payment', 'subscription', 'unpaid_invoice']);
  await db.query("UPDATE product_checkout_v1 SET expires_at=clock_timestamp()-interval '61 minutes' WHERE tenant_id='t8'"); assert.ok(!(await blockers('t8')).includes('open_checkout'), 'a session never created does not hold the account');
  await event('t9', 'sub_9', 'subscription', 'active'); await event('t9', 'sub_9', 'subscription', 'canceled'); assert.deepEqual(await blockers('t9'), []);
  const { key } = await issue('t9', 'owner', { label: 'name' }); await run(tx => revokeAllApiKeys(tx, scope, 't9')); assert.equal(await auth(key), null); assert.equal((await run(tx => listApiKeys(tx, scope, 't9')))[0].label, null);
});
test('a revocation in progress is seen by a request that authenticated before it', async () => {
  const first = await issue('t-race'), second = await issue('t-race'), order = []; let release; const held = new Promise(resolve => { release = resolve; });
  const revoking = run(async tx => { await revokeApiKey(tx, scope, 't-race', first.keyId); order.push('revoked'); setTimeout(release, 0); await held; });
  while (!order.length) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(await run(tx => confirmApiKey(tx, scope, 't-race', first.keyId)), false); await revoking; assert.equal(await run(tx => confirmApiKey(tx, scope, 't-race', second.keyId)), true);
  assert.equal(await run(tx => confirmApiKey(tx, scope, 'someone-else', second.keyId)), false);
});
