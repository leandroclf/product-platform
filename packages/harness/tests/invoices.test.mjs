import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { applyInvoiceEvent, closureBlockers, GatewayError, InvoiceRejected, InvoiceReviewRequired, issueInvoice, listInvoices, reconcileInvoices, rejectInvoiceRequest, withTransaction } from '../dist/index.js';
import { openDatabase } from './support/database.mjs';

const scope = { productId: 'fixture-product', providerAccountId: 'fixture-account', gateway: 'stripe', environment: 'sandbox' };
let db, pool;
before(async () => { db = await openDatabase(['001_payment_inbox.sql', '002_financial_records.sql', '003_purchase_intents.sql', '004_outbox.sql', '005_usage.sql', '006_refund_reversal.sql', '007_checkout.sql', '008_invoices.sql', '009_account_keys.sql', '010_checkout_recovery.sql', '011_rate_limit.sql', '012_operations.sql', '013_invoice_recovery.sql', '014_recheck_unconfirmed_checkouts.sql']); pool = db.pool(); });
after(() => db.destroy());
const at = seconds => new Date(Date.UTC(2026, 0, 1) + seconds * 1000).toISOString();
const apply = (tenantId, invoiceId, status, seconds, extra = {}) => withTransaction(pool, tx => applyInvoiceEvent(tx, scope, tenantId, { gateway: 'stripe', externalEventId: 'evt', action: 'invoice.updated', occurredAt: at(seconds), invoiceId, customerId: 'cus', status, amountDueMinor: 100, amountPaidMinor: status === 'paid' ? 100 : 0, currency: 'BRL', issuedAt: at(0), ...extra }));
const list = (tenantId, page) => withTransaction(pool, tx => listInvoices(tx, scope, tenantId, page));

test('final status survives late events and drafts are hidden', async () => {
  await apply('t1', 'in_1', 'draft', 1); assert.deepEqual(await list('t1'), []);
  await apply('t1', 'in_1', 'paid', 5, { number: 'A-1', hostedUrl: 'https://pay.test/1' });
  assert.equal((await apply('t1', 'in_1', 'open', 9)).applied, false); assert.equal((await apply('t1', 'in_1', 'void', 9)).applied, false);
  const [invoice] = await list('t1'); assert.deepEqual([invoice.status, invoice.number, invoice.amountPaidMinor], ['paid', 'A-1', 100]);
});
test('a failed charge is visible until paid, in any order', async () => {
  const fail = { action: 'invoice.payment_failed' };
  await apply('t2', 'in_2', 'open', 5); await apply('t2', 'in_2', 'open', 3, fail); assert.equal((await list('t2'))[0].paymentFailedAt, at(3));
  await apply('t2', 'in_2', 'open', 6); assert.equal((await list('t2'))[0].paymentFailedAt, at(3));
  await apply('t2', 'in_2', 'paid', 7); await apply('t2', 'in_2', 'open', 8, fail); const [invoice] = await list('t2'); assert.deepEqual([invoice.status, invoice.paymentFailedAt], ['paid', null]);
});
test('an uncollectible invoice may still be paid', async () => { await apply('t3', 'in_3', 'uncollectible', 1); await apply('t3', 'in_3', 'open', 2); assert.equal((await list('t3'))[0].status, 'uncollectible'); await apply('t3', 'in_3', 'paid', 3); assert.equal((await list('t3'))[0].status, 'paid'); });
test('invoices belong to one tenant and currency', async () => {
  await assert.rejects(() => apply('t9', 'in_1', 'paid', 99), /collision/); await assert.rejects(() => apply('t1', 'in_1', 'paid', 99, { currency: 'USD' }), /collision/);
  await assert.rejects(() => apply('t1', 'in_x', 'open', 1, { hostedUrl: 'javascript:alert(1)' }), /url/); assert.deepEqual(await list('t9'), []);
});
test('pages do not repeat or skip', async () => {
  for (let i = 0; i < 5; i++) await apply('t4', 'in_p' + i, 'open', 1);
  const first = await list('t4', { limit: 3 }), second = await list('t4', { limit: 3, after: first[2] }); assert.equal(new Set([...first, ...second].map(x => x.invoiceId)).size, 5);
});

const request = { requestId: 'r1', tenantId: 't5', customerExternalId: 'cus_5', amountMinor: 5000, currency: 'BRL', description: 'Consultoria', daysUntilDue: 15 };
function fake(failAt) {
  const calls = [], step = name => async input => { calls.push(name); assert.ok(input.idempotencyKey); if (failAt.current === name) { failAt.current = null; throw new Error('lost answer'); } return { id: name === 'create' ? 'in_r' : 'ii_r', url: null }; };
  return { calls, createInvoice: step('create'), addInvoiceItem: step('item'), finalizeInvoice: step('finalize') };
}
test('issuing resumes from the last recorded step and never restarts', async () => {
  const provider = fake({ current: 'finalize' });
  await assert.rejects(() => issueInvoice(pool, scope, provider, request), /lost answer/);
  assert.deepEqual(await issueInvoice(pool, scope, provider, request), { invoiceId: 'in_r' }); await issueInvoice(pool, scope, provider, request);
  assert.deepEqual(provider.calls, ['create', 'item', 'finalize', 'finalize']);
  await assert.rejects(() => issueInvoice(pool, scope, provider, { ...request, amountMinor: 1 }), /collision/); await assert.rejects(() => issueInvoice(pool, scope, provider, { ...request, tenantId: 't6' }), /collision/);
});
test('an old unanswered step is never repeated', async () => {
  const provider = fake({ current: 'item' }), old = { ...request, requestId: 'r2' };
  await assert.rejects(() => issueInvoice(pool, scope, provider, old), /lost answer/);
  await db.query("UPDATE product_invoice_request_v1 SET step_started_at=clock_timestamp()-interval '23 hours 1 minute' WHERE request_id='r2'");
  await assert.rejects(() => issueInvoice(pool, scope, provider, old), InvoiceReviewRequired); assert.deepEqual(provider.calls, ['create', 'item']);
});

const blockers = tenantId => withTransaction(pool, tx => closureBlockers(tx, scope, tenantId));
test('an issued invoice is visible and blocks closing even if its events are lost', async () => {
  assert.deepEqual((await list('t5')).map(x => [x.invoiceId, x.status, x.amountDueMinor]), [['in_r', 'open', 5000]]); 
  const asked = [], provider = { retrieveInvoice: async id => { asked.push(id); return { gateway: 'stripe', externalEventId: 'r', action: 'invoice.retrieved', occurredAt: new Date().toISOString(), invoiceId: id, customerId: 'cus_5', status: 'paid', amountDueMinor: 5000, amountPaidMinor: 5000, currency: 'BRL', issuedAt: at(0) }; } };
  await db.query("UPDATE product_invoice_v1 SET last_event_at=clock_timestamp() WHERE tenant_id<>'t5'"); await db.query("UPDATE product_invoice_v1 SET last_event_at=clock_timestamp()-interval '2 days' WHERE tenant_id='t5'");
  await reconcileInvoices(pool, scope, provider); await reconcileInvoices(pool, scope, provider); assert.deepEqual(asked, ['in_r']); assert.equal((await list('t5'))[0].status, 'paid');
});
test('a refused request ends and an ambiguous one can be ended by the operator', async () => {
  const refused = { ...fake({}), addInvoiceItem: async () => { throw new GatewayError(400); } }, wanted = { ...request, requestId: 'r3', tenantId: 't7' };
  for (let i = 0; i < 2; i++) await assert.rejects(() => issueInvoice(pool, scope, refused, wanted), InvoiceRejected);
  assert.deepEqual(await blockers('t7'), []); assert.deepEqual(await blockers('t5'), ['unpaid_invoice'], 'r2 is still unanswered');
  assert.equal(await withTransaction(pool, tx => rejectInvoiceRequest(tx, scope, 'r2')), true); assert.equal(await withTransaction(pool, tx => rejectInvoiceRequest(tx, scope, 'r1')), false, 'finished requests stay'); assert.deepEqual(await blockers('t5'), []);
});
test('a refused authorization records nothing', async () => {
  await assert.rejects(() => issueInvoice(pool, scope, fake({}), { ...request, requestId: 'r4' }, async () => { throw new Error('closed'); }), /closed/); assert.equal((await db.query("SELECT 1 FROM product_invoice_request_v1 WHERE request_id='r4'")).rows.length, 0);
});
test('the draft of a refused request does not hold the account', async () => {
  const wanted = { ...request, requestId: 'r5', tenantId: 't9' }, made = { ...fake({}), createInvoice: async () => ({ id: 'in_draft' }), addInvoiceItem: async () => { throw new GatewayError(400); } };
  const draft = { gateway: 'stripe', externalEventId: 'e_draft', action: 'invoice.created', occurredAt: at(0), invoiceId: 'in_draft', customerId: 'cus_5', status: 'draft', amountDueMinor: 0, amountPaidMinor: 0, currency: 'BRL', issuedAt: at(0) };
  await withTransaction(pool, tx => applyInvoiceEvent(tx, scope, 't9', draft)); assert.deepEqual(await blockers('t9'), ['unpaid_invoice']);
  await assert.rejects(() => issueInvoice(pool, scope, made, wanted), InvoiceRejected); assert.deepEqual(await blockers('t9'), []);
});
