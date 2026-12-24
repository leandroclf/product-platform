// End-to-end check through the published port, using only synthetic data.
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export async function client(localDir, port) {
  const secret = name => readFileSync(join(localDir, 'secrets', name), 'utf8').trim(), origin = 'http://127.0.0.1:' + port;
  const call = async (method, path, { key, body, headers = {} } = {}) => {
    const response = await fetch(origin + path, { method, signal: AbortSignal.timeout(10_000), headers: { ...(key ? { authorization: 'Bearer ' + key } : {}), ...headers }, body: typeof body === 'string' ? body : body && JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, body: response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
  };
  const webhook = (id, type, object, { created = Math.floor(Date.now() / 1000), key = secret('webhook_secret') } = {}) => {
    const body = JSON.stringify({ id, type, created, data: { object } }), t = Math.floor(Date.now() / 1000);
    return call('POST', '/webhooks/stripe', { body, headers: { 'stripe-signature': `t=${t},v1=${createHmac('sha256', key).update(t + '.' + body).digest('hex')}` } });
  };
  return { call, webhook, admin: secret('admin_key') };
}
async function eventually(check, what) {
  for (let attempt = 0; attempt < 60; attempt++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 250)); }
  throw new Error('timed out waiting for ' + what);
}

export async function smoke(localDir, port) {
  const { call, webhook, admin } = await client(localDir, port), run = randomBytes(5).toString('hex'), steps = [];
  const step = async (name, work) => { await work(); steps.push(name); };
  const tenantId = 'smoke-' + run, now = Math.floor(Date.now() / 1000);
  let key, customer, subscriptionId;
  const access = async () => (await call('GET', '/access', { key })).body;
  const totals = async () => (await call('GET', '/finance', { key })).body.totals[0];
  const received = async event => (await call('GET', '/admin/received', { key: admin })).body.events.find(x => x.account === tenantId && x.event === event)?.total ?? 0;

  await step('unauthenticated calls are refused', async () => {
    for (const [method, path] of [['GET', '/access'], ['GET', '/finance'], ['POST', '/reports'], ['POST', '/admin/tenants'], ['POST', '/receiver/events'], ['GET', '/admin/received']]) assert.equal((await call(method, path, { body: method === 'POST' ? {} : undefined })).status, 401, path);
  });
  await step('tenant is created once', async () => {
    const created = await call('POST', '/admin/tenants', { key: admin, body: { tenantId } });
    assert.equal(created.status, 201); ({ apiKey: key, customerId: customer } = created.body);
    assert.equal((await call('POST', '/admin/tenants', { key: admin, body: { tenantId } })).status, 409);
  });
  await step('purchase is idempotent and grants nothing by itself', async () => {
    const first = await call('POST', '/purchases', { key, body: { intentId: 'p1', planId: 'starter' } }), second = await call('POST', '/purchases', { key, body: { intentId: 'p1', planId: 'starter' } });
    assert.deepEqual([first.status, second.status], [201, 200]); assert.equal(first.body.subscriptionId, second.body.subscriptionId);
    subscriptionId = first.body.subscriptionId;
    assert.equal((await call('POST', '/purchases', { key, body: { intentId: 'p1', planId: 'pro' } })).status, 409);
    assert.equal((await access()).reason, 'not_confirmed'); assert.equal((await call('POST', '/reports', { key, body: { reportId: 'r0' } })).status, 402);
  });
  await step('forged and unknown webhooks are refused', async () => {
    const object = { id: subscriptionId, customer, status: 'active' };
    assert.equal((await webhook('evt_forged_' + run, 'customer.subscription.updated', object, { key: 'x'.repeat(64) })).status, 400);
    assert.equal((await webhook('evt_unknown_' + run, 'customer.subscription.updated', { ...object, customer: 'cus_other' })).status, 422);
  });
  await step('confirmed subscription grants access once', async () => {
    const send = () => webhook('evt_sub_' + run, 'customer.subscription.updated', { id: subscriptionId, customer, status: 'active' }, { created: now - 60 });
    assert.equal((await send()).body.result, 'accepted'); assert.equal((await send()).body.result, 'duplicate');
    await eventually(async () => (await access()).allowed, 'access'); assert.equal((await access()).planId, 'starter');
  });
  await step('payment and out-of-order refunds reach the ledger exactly', async () => {
    const pi = 'pi_' + run, charge = { id: 'ch_' + run, customer, payment_intent: pi, status: 'succeeded', amount: 9900, currency: 'brl' };
    await webhook('evt_pay_' + run, 'payment_intent.succeeded', { id: pi, customer, status: 'succeeded', amount: 9900, amount_received: 9900, currency: 'brl' });
    await webhook('evt_ref2_' + run, 'charge.refunded', { ...charge, amount_refunded: 2500, refunded: false }); await webhook('evt_ref1_' + run, 'charge.refunded', { ...charge, amount_refunded: 1000, refunded: false });
    await eventually(async () => { const t = await totals(); return t?.paidMinor === 9900 && t.refundedMinor === 2500; }, 'ledger');
    const total = await totals(); assert.equal(total.confirmedNetMinor, 7400); assert.equal(total.feeMinor, null); assert.equal(total.coverage, 'partial');
  });
  await step('refund failures and disputes without a customer reach the tenant of the payment', async () => {
    const pi = 'pi_' + run, movement = { payment_intent: pi, charge: 'ch_' + run, currency: 'brl' };
    assert.equal((await webhook('evt_reffail_' + run, 'refund.failed', { ...movement, id: 're_' + run, status: 'failed', amount: 500 })).status, 200);
    assert.equal((await webhook('evt_disp_' + run, 'charge.dispute.funds_withdrawn', { ...movement, id: 'dp_' + run, status: 'needs_response', amount: 700 })).status, 200);
    await eventually(async () => { const t = await totals(); return t.refundedMinor === 2000 && t.disputedMinor === 700; }, 'refund failure and dispute');
    assert.equal((await totals()).confirmedNetMinor, 7200);
    assert.equal((await webhook('evt_nopay_' + run, 'refund.failed', { ...movement, payment_intent: 'pi_other_' + run, id: 're_x' + run, amount: 1 })).status, 422);
  });
  await step('report is created once and its event is delivered once', async () => {
    assert.equal((await call('POST', '/reports', { key, body: { reportId: 'r1' } })).status, 201); assert.equal((await call('POST', '/reports', { key, body: { reportId: 'r1' } })).body.created, false);
    await eventually(async () => await received('feature_used') === 1 && await received('subscription_changed') === 1, 'outbox delivery');
  });
  await step('usage limit holds under simultaneous requests', async () => {
    // Plan starter allows 3 reports and r1 already used one.
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => call('POST', '/reports', { key, body: { reportId: 'c' + i } })));
    assert.deepEqual([201, 429].map(status => results.filter(x => x.status === status).length), [2, 10]);
    assert.deepEqual((await access()).usage, { reports: 3, limit: 3 });
    assert.equal((await call('POST', '/reports', { key, body: { reportId: 'r1' } })).status, 200);
    await eventually(async () => await received('limit_reached') === 1 && await received('feature_used') === 3, 'limit event');
  });
  await step('metrics expose queues and release without identities', async () => {
    const { status, body } = await call('GET', '/metrics');
    assert.equal(status, 200); assert.match(body, /product_queue_messages\{[^}]*queue="outbox"[^}]*state="dead_letter"\} 0/); assert.match(body, /product_release_info\{/);
    assert.ok(!body.includes(run), 'metrics leaked an identity');
  });
  await step('cancellation removes access and an older event does not restore it', async () => {
    await webhook('evt_cancel_' + run, 'customer.subscription.deleted', { id: subscriptionId, customer, status: 'canceled' }, { created: now - 10 });
    await eventually(async () => !(await access()).allowed, 'cancellation');
    await webhook('evt_late_' + run, 'customer.subscription.updated', { id: subscriptionId, customer, status: 'active' }, { created: now - 30 });
    await new Promise(resolve => setTimeout(resolve, 1500)); assert.equal((await access()).reason, 'inactive');
  });
  // Kept so that later runs can prove the data survived recreation and rollback.
  writeFileSync(join(localDir, 'smoke.json'), JSON.stringify({ key, totals: await totals() }), { mode: 0o600 });
  return steps;
}

export async function verifyPersisted(localDir, port) {
  const file = join(localDir, 'smoke.json');
  if (!existsSync(file)) return null;
  const { key, totals } = JSON.parse(readFileSync(file, 'utf8')), { call } = await client(localDir, port);
  const current = await call('GET', '/finance', { key });
  assert.equal(current.status, 200); assert.deepEqual(current.body.totals[0], totals, 'financial records changed across versions');
  return 'financial records preserved';
}
