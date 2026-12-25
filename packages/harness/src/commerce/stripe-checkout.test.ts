import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { StripeAdapter } from './stripe.js';
import { assertReturnUrl, StripeCheckout } from './stripe-checkout.js';
import { validateCheckoutEventWire } from './checkout-event.js';
import { StaticOfferCatalog } from '../core/offers.js';

const secret = 'whsec_test', adapter = new StripeAdapter('sk_test', secret), checkout = new StripeCheckout('sk_test', adapter);
const session = { id: 'cs_1', client_reference_id: 'intent-1', customer: 'cus_1', mode: 'subscription', status: 'complete', payment_status: 'paid', subscription: 'sub_1', payment_intent: null };
function signed(type: string, object: object) {
  const rawBody = JSON.stringify({ id: 'evt_1', type, created: 1_798_000_000, data: { object } }), t = Math.floor(Date.now() / 1000);
  return { rawBody, url: new URL('https://app.test'), headers: new Headers({ 'stripe-signature': `t=${t},v1=${createHmac('sha256', secret).update(t + '.' + rawBody).digest('hex')}` }) };
}
async function mocked<T>(replies: Record<string, unknown>[], work: () => Promise<T>): Promise<{ result: T; calls: { url: string; init: RequestInit }[] }> {
  const original = globalThis.fetch, calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init: init ?? {} }); return Response.json(replies.shift()); };
  try { return { result: await work(), calls }; } finally { globalThis.fetch = original; }
}
test('the checkout corpus of the kit is honored', () => {
  const corpus = JSON.parse(readFileSync(new URL('../../../kit/contracts/checkout-event/fixtures/compatibility-cases.json', import.meta.url), 'utf8')) as { name: string; valid: boolean; event: unknown }[];
  for (const item of corpus) if (item.valid) validateCheckoutEventWire(item.event); else assert.throws(() => validateCheckoutEventWire(item.event), Error, item.name);
});
test('session events are normalized and unrelated ones ignored', async () => {
  const paid = await checkout.normalize(signed('checkout.session.completed', session));
  assert.deepEqual([paid?.intentId, paid?.resourceId, paid?.paymentStatus], ['intent-1', 'sub_1', 'paid']);
  const one = { ...session, mode: 'payment', payment_intent: 'pi_1', payment_status: 'unpaid' };
  assert.deepEqual([(await checkout.normalize(signed('checkout.session.completed', one)))?.paymentStatus, (await checkout.normalize(signed('checkout.session.async_payment_failed', one)))?.paymentStatus], ['unpaid', 'failed']);
  assert.equal((await checkout.normalize(signed('checkout.session.completed', { ...session, payment_status: 'no_payment_required' })))?.paymentStatus, 'paid');
  assert.equal(await checkout.normalize(signed('invoice.paid', session)), null);
  assert.equal(await checkout.normalize(signed('checkout.session.completed', { ...session, client_reference_id: null })), null);
  const forged = signed('checkout.session.completed', session); forged.rawBody += ' ';
  await assert.rejects(() => checkout.normalize(forged), /signature/);
});
test('creation sends the server price, a pinned version and the idempotency key', async () => {
  const { result, calls } = await mocked([{ id: 'cs_1', url: 'https://checkout.stripe.com/x' }], () => checkout.createSession({ idempotencyKey: 'key-1', intentId: 'intent-1', mode: 'subscription', priceId: 'price_1', quantity: 1, customerExternalId: 'cus_1', successUrl: 'https://app.test/ok?s={CHECKOUT_SESSION_ID}', cancelUrl: 'https://app.test/no', expiresAt: '2026-12-24T12:00:00.000Z' }));
  assert.equal(result.id, 'cs_1'); const body = new URLSearchParams(String(calls[0]!.init.body)), headers = new Headers(calls[0]!.init.headers);
  assert.deepEqual([body.get('line_items[0][price]'), body.get('client_reference_id'), body.get('expires_at'), body.get('success_url')], ['price_1', 'intent-1', '1798113600', 'https://app.test/ok?s={CHECKOUT_SESSION_ID}']);
  assert.deepEqual([headers.get('idempotency-key'), headers.get('stripe-version')], ['key-1', '2026-12-16.endive']);
  assert.ok(![...body.keys()].some(key => /amount|price_data|automatic_tax/.test(key)));
});
test('the portal is refused when it lets customers change plans', async () => {
  const open = () => checkout.createPortalSession({ customerExternalId: 'cus_1', returnUrl: 'https://app.test', configurationId: 'bpc_1' });
  await assert.rejects(() => mocked([{ active: true, features: { subscription_update: { enabled: true } } }], open), /forbid plan changes/);
  await assert.rejects(() => mocked([{ active: true, features: {} }], open), /forbid plan changes/);
  assert.equal((await mocked([{ active: true, features: { subscription_update: { enabled: false } } }, { url: 'https://billing.stripe.com/p' }], open)).result.url, 'https://billing.stripe.com/p');
});
test('a provider answer about another session is refused', async () => {
  await assert.rejects(() => mocked([{ ...session, id: 'cs_2' }], () => checkout.retrieveSession('cs_1')), /different checkout session/);
});
test('return urls stay on configured origins', () => {
  assert.equal(assertReturnUrl('https://app.test/x', ['https://app.test']), 'https://app.test/x');
  for (const url of ['https://app.test.evil.com', 'https://user@app.test/', 'javascript:alert(1)', '//app.test', 'http://app.test']) assert.throws(() => assertReturnUrl(url, ['https://app.test']), Error, url);
});
test('withdrawn offers cannot be bought', () => {
  const offers = new StaticOfferCatalog([{ planId: 'pro', mode: 'subscription', priceId: 'price_1', amountMinor: 100, currency: 'BRL', interval: 'month', onSale: true }, { planId: 'old', mode: 'payment', priceId: 'price_2', amountMinor: 100, currency: 'BRL', onSale: false }]);
  assert.deepEqual(offers.forSale().map(x => x.planId), ['pro']); assert.throws(() => offers.requireForSale('old'), /not for sale/); assert.throws(() => offers.requireForSale('nope'), /not for sale/);
  assert.throws(() => new StaticOfferCatalog([{ planId: 'x', mode: 'subscription', priceId: 'p', amountMinor: 1, currency: 'BRL', onSale: true }]), /interval/);
});

test('invoice events are normalized from both API shapes and never carry taxes or drafts of other objects', async () => {
  const { StripeInvoices } = await import('./stripe-invoices.js'), invoices = new StripeInvoices('sk_test', adapter);
  const invoice = { id: 'in_1', customer: 'cus_1', status: 'open', currency: 'brl', amount_due: 100, amount_paid: 0, created: 1_798_000_000, hosted_invoice_url: 'https://invoice.stripe.com/x' };
  assert.equal((await invoices.normalize(signed('invoice.finalized', { ...invoice, parent: { subscription_details: { subscription: 'sub_1' } } })))?.subscriptionId, 'sub_1');
  assert.equal((await invoices.normalize(signed('invoice.payment_failed', { ...invoice, subscription: 'sub_2' })))?.subscriptionId, 'sub_2');
  assert.equal(await invoices.normalize(signed('customer.created', invoice)), null);
  await assert.rejects(() => invoices.normalize(signed('invoice.paid', { ...invoice, status: null })), /invalid stripe invoice/);
  const { calls } = await mocked([{ id: 'in_1' }], () => invoices.createInvoice({ idempotencyKey: 'k', customerExternalId: 'cus_1', currency: 'BRL', daysUntilDue: 15 }));
  const body = new URLSearchParams(String(calls[0]!.init.body)); assert.deepEqual([body.get('collection_method'), body.get('pending_invoice_items_behavior'), body.has('automatic_tax[enabled]')], ['send_invoice', 'exclude', false]);
});
test('a payment snapshot brings amounts and only definitive refusals are final', async () => {
  const { result } = await mocked([{ id: 'pi_1', status: 'succeeded', amount_received: 1000, currency: 'brl', latest_charge: { amount_refunded: 300 } }], () => adapter.retrieveState('payment', 'pi_1'));
  assert.deepEqual([result.status, result.amountMinor, result.currency, result.refundedMinor], ['paid', 1000, 'BRL', 300]);
  const { GatewayError } = await import('./http.js'); assert.deepEqual([400, 404, 402, 409, 429, 500].map(x => new GatewayError(x).definitive), [true, true, false, false, false, false]);
});
