// End-to-end check through the published port, using only synthetic data.
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export async function client(localDir, port) {
  const secret = name => readFileSync(join(localDir, 'secrets', name), 'utf8').trim(), origin = 'http://127.0.0.1:' + port;
  const call = async (method, path, options = {}, patience = 2) => {
    const { key, body, headers = {}, wait = true } = options;
    const response = await fetch(origin + path, { method, signal: AbortSignal.timeout(10_000), headers: { ...(key ? { authorization: 'Bearer ' + key } : {}), ...headers }, body: typeof body === 'string' ? body : body && JSON.stringify(body) });
    const text = await response.text();
    // An earlier run may have used up a limit in the same minute.
    if (response.status === 429 && wait && patience > 0 && response.headers.has('retry-after')) { await new Promise(resolve => setTimeout(resolve, Number(response.headers.get('retry-after')) * 1000 + 100)); return call(method, path, options, patience - 1); }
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
  let key, customer, subscriptionId, revoked;
  const access = async () => (await call('GET', '/access', { key })).body;
  const totals = async () => (await call('GET', '/finance', { key })).body.totals[0];
  const received = async event => (await call('GET', '/admin/received', { key: admin })).body.events.find(x => x.account === tenantId && x.event === event)?.total ?? 0;

  await step('unauthenticated calls are refused', async () => {
    for (const [method, path] of [['GET', '/access'], ['GET', '/finance'], ['POST', '/reports'], ['POST', '/checkout'], ['POST', '/portal'], ['POST', '/admin/tenants'], ['POST', '/receiver/events'], ['GET', '/admin/received']]) assert.equal((await call(method, path, { body: method === 'POST' ? {} : undefined })).status, 401, path);
  });
  await step('tenant is created once', async () => {
    const created = await call('POST', '/admin/tenants', { key: admin, body: { tenantId } });
    assert.equal(created.status, 201); ({ apiKey: key, customerId: customer } = created.body);
    assert.equal((await call('POST', '/admin/tenants', { key: admin, body: { tenantId } })).status, 409);
  });
  const buy = async (as, intentId, planId, extra = {}) => { const r = await call('POST', '/checkout', { key: as, body: { intentId, planId, ...extra } }); return { ...r, session: r.body.url && new URL(r.body.url).searchParams.get('session') }; };
  const finish = (session, outcome, extra = {}) => call('POST', '/simulator/checkout', { body: { session, outcome, ...extra } });
  const newTenant = async name => (await call('POST', '/admin/tenants', { key: admin, body: { tenantId: name + '-' + run } })).body.apiKey;
  const accessOf = async as => (await call('GET', '/access', { key: as })).body;
  let session;
  await step('checkout is idempotent and grants nothing by itself', async () => {
    assert.deepEqual((await call('GET', '/offers')).body.offers.map(x => x.planId), ['starter', 'pro', 'pack']);
    const first = await buy(key, 'p1', 'starter'), second = await buy(key, 'p1', 'starter');
    assert.deepEqual([first.status, second.status], [201, 200]); assert.equal(first.session, second.session); session = first.session;
    assert.equal((await buy(key, 'p1', 'pro')).status, 409); assert.equal((await buy(key, 'p2', 'nope')).body.error, 'offer_unavailable');
    assert.equal((await access()).reason, 'not_confirmed'); assert.equal((await call('POST', '/reports', { key, body: { reportId: 'r0' } })).status, 402);
  });
  await step('an open checkout can be replaced but never doubled', async () => {
    assert.equal((await buy(key, 'p3', 'pro')).body.state, 'checkout_in_progress');
    const replaced = await buy(key, 'p3', 'pro', { replace: true }); assert.equal(replaced.status, 201);
    assert.equal((await finish(session, 'paid')).status, 409, 'expired session cannot be paid');
    session = (await buy(key, 'p4', 'starter', { replace: true })).session;
  });
  await step('paying grants access once and blocks a second subscription', async () => {
    const paid = await finish(session, 'paid'); assert.equal(paid.status, 200); assert.ok(paid.body.delivered.every(x => x.status === 200), JSON.stringify(paid.body));
    assert.equal((await finish(session, 'paid')).status, 409); assert.equal((await buy(key, 'p5', 'pro')).body.state, 'subscription_exists');
    await eventually(async () => (await access()).allowed, 'access'); assert.equal((await access()).planId, 'starter');
    const portal = await call('POST', '/portal', { key }); subscriptionId = (await call('POST', '/simulator/portal', { body: { session: new URL(portal.body.url).searchParams.get('session') } })).body.subscriptions[0].id;
    await eventually(async () => (await totals())?.paidMinor === 4900, 'subscription payment');
  });
  await step('forged and unknown webhooks are refused', async () => {
    const object = { id: subscriptionId, customer, status: 'active' };
    assert.equal((await webhook('evt_forged_' + run, 'customer.subscription.updated', object, { key: 'x'.repeat(64) })).status, 400);
    assert.equal((await webhook('evt_unknown_' + run, 'customer.subscription.updated', { ...object, customer: 'cus_other' })).status, 422);
    assert.equal((await webhook('evt_cs_' + run, 'checkout.session.completed', { id: 'cs_x', client_reference_id: 'intent-x', customer, mode: 'payment', status: 'complete', payment_status: 'paid', payment_intent: 'pi_x' })).status, 422);
  });
  await step('a purchase whose webhook was lost is recovered', async () => {
    const other = await newTenant('lost'), { session: lost } = await buy(other, 'p1', 'pack');
    await finish(lost, 'paid', { deliver: false, deliverPayment: false }); assert.equal((await accessOf(other)).allowed, false);
    await eventually(async () => (await accessOf(other)).allowed, 'checkout verification'); assert.equal((await accessOf(other)).planId, 'pack');
    assert.equal((await call('GET', '/finance', { key: other })).body.totals[0].paidMinor, 1900);
    const silent = await newTenant('silent'), { session: unseen } = await buy(silent, 'p1', 'pro'); await finish(unseen, 'paid', { deliver: false, deliverPayment: false });
    assert.equal((await buy(silent, 'p2', 'starter', { replace: true })).body.state, 'subscription_exists', 'replacing a session that was already paid');
    await eventually(async () => (await accessOf(silent)).planId === 'pro', 'subscription verification'); await eventually(async () => (await call('GET', '/admin/received', { key: admin })).body.events.some(x => x.account === 'silent-' + run && x.event === 'subscription_changed'), 'event of a recovered subscription');
  });
  await step('an asynchronous payment grants access only when confirmed', async () => {
    const other = await newTenant('async'), { session: slow } = await buy(other, 'p1', 'pro');
    await finish(slow, 'pending'); assert.deepEqual((await buy(other, 'p1', 'pro')).body, { state: 'completed', paymentStatus: 'unpaid' }); await new Promise(resolve => setTimeout(resolve, 1500)); assert.equal((await accessOf(other)).reason, 'not_confirmed');
    await finish(slow, 'confirm'); await eventually(async () => (await accessOf(other)).allowed, 'asynchronous payment');
    const failed = await newTenant('fail'), { session: bad } = await buy(failed, 'p1', 'pack');
    await finish(bad, 'pending'); await finish(bad, 'fail'); assert.equal((await buy(failed, 'p1', 'pack')).body.state, 'failed'); assert.equal((await accessOf(failed)).allowed, false);
  });
  await step('payment and out-of-order refunds reach the ledger exactly', async () => {
    const pi = 'pi_' + run, charge = { id: 'ch_' + run, customer, payment_intent: pi, status: 'succeeded', amount: 9900, currency: 'brl' };
    await webhook('evt_pay_' + run, 'payment_intent.succeeded', { id: pi, customer, status: 'succeeded', amount: 9900, amount_received: 9900, currency: 'brl' });
    await webhook('evt_ref2_' + run, 'charge.refunded', { ...charge, amount_refunded: 2500, refunded: false }); await webhook('evt_ref1_' + run, 'charge.refunded', { ...charge, amount_refunded: 1000, refunded: false });
    await eventually(async () => { const t = await totals(); return t?.paidMinor === 14800 && t.refundedMinor === 2500; }, 'ledger');
    const total = await totals(); assert.equal(total.confirmedNetMinor, 12300); assert.equal(total.feeMinor, null); assert.equal(total.coverage, 'partial');
  });
  await step('refund failures and disputes without a customer reach the tenant of the payment', async () => {
    const pi = 'pi_' + run, movement = { payment_intent: pi, charge: 'ch_' + run, currency: 'brl' };
    assert.equal((await webhook('evt_reffail_' + run, 'refund.failed', { ...movement, id: 're_' + run, status: 'failed', amount: 500 })).status, 200);
    assert.equal((await webhook('evt_disp_' + run, 'charge.dispute.funds_withdrawn', { ...movement, id: 'dp_' + run, status: 'needs_response', amount: 700 })).status, 200);
    await eventually(async () => { const t = await totals(); return t.refundedMinor === 2000 && t.disputedMinor === 700; }, 'refund failure and dispute');
    assert.equal((await totals()).confirmedNetMinor, 12100);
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
    await webhook('evt_cancel_' + run, 'customer.subscription.deleted', { id: subscriptionId, customer, status: 'canceled' }, { created: now + 60 });
    await eventually(async () => !(await access()).allowed, 'cancellation');
    await webhook('evt_late_' + run, 'customer.subscription.updated', { id: subscriptionId, customer, status: 'active' }, { created: now - 30 });
    await new Promise(resolve => setTimeout(resolve, 1500)); assert.equal((await access()).reason, 'inactive');
  });
  await step('a business invoice is issued once, listed and paid', async () => {
    const other = await newTenant('b2b'), body = { requestId: 'inv-' + run, tenantId: 'b2b-' + run, amountMinor: 250000, currency: 'BRL', description: 'Consultoria', daysUntilDue: 15 };
    const issued = await call('POST', '/admin/invoices', { key: admin, body }); assert.equal(issued.status, 201, JSON.stringify(issued.body)); assert.deepEqual((await call('POST', '/admin/invoices', { key: admin, body })).body, issued.body);
    const list = async () => (await call('GET', '/invoices', { key: other })).body.invoices; assert.deepEqual((await list()).map(x => [x.status, x.amountDueMinor]), [['open', 250000]]);
    assert.equal((await call('POST', '/account/close', { key: other, body: { confirm: 'b2b-' + run } })).body.blockers[0], 'unpaid_invoice');
    await call('POST', '/simulator/invoice', { body: { id: issued.body.invoiceId, pay: true } }); assert.equal((await list())[0].status, 'paid');
    assert.deepEqual((await call('GET', '/invoices', { key })).body.invoices.map(x => x.amountDueMinor), [4900], 'another account sees only its own');
  });
  const origin = 'http://127.0.0.1:' + port;
  await step('keys rotate, roles hold and sessions end with the key', async () => {
    const first = await newTenant('keys'), member = (await call('POST', '/keys', { key: first, body: { role: 'member', label: 'uso' } })).body, second = (await call('POST', '/keys', { key: first, body: { role: 'owner', label: 'nova' } })).body;
    for (const [method, path] of [['GET', '/keys'], ['GET', '/export'], ['POST', '/checkout'], ['POST', '/account/close']]) assert.equal((await call(method, path, { key: member.key, body: method === 'POST' ? {} : undefined })).status, 403, path);
    assert.equal((await call('GET', '/access', { key: member.key })).status, 200);
    const login = await fetch(origin + '/session', { method: 'POST', headers: { origin }, body: JSON.stringify({ key: first }) }), cookie = login.headers.get('set-cookie').split(';')[0]; assert.match(login.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/); assert.ok(!cookie.includes(first));
    assert.equal((await call('GET', '/access', { headers: { cookie } })).status, 200); assert.equal((await call('POST', '/portal', { body: {}, headers: { cookie, origin: 'https://evil.test' } })).status, 403); assert.equal((await call('POST', '/portal', { body: {}, headers: { cookie } })).status, 403);
    const old = (await call('GET', '/keys', { key: second.key })).body.keys.find(x => x.label === 'original'); assert.equal((await call('POST', '/keys/revoke', { key: second.key, body: { keyId: old.keyId } })).body.result, 'revoked');
    assert.equal((await call('GET', '/access', { key: first })).status, 401); assert.equal((await call('GET', '/access', { headers: { cookie } })).status, 401); assert.equal((await call('POST', '/keys/revoke', { key: second.key, body: { keyId: second.keyId } })).body.result, 'last_owner');
    assert.deepEqual((await call('GET', '/audit', { key: second.key })).body.entries.map(x => x.action), ['api_key.revoked', 'api_key.issued', 'api_key.issued', 'account.created']);
    revoked = first;
  });
  await step('export is complete and a closed account is out but still accountable', async () => {
    const other = await newTenant('bye'), { session: last } = await buy(other, 'p1', 'pack'); await finish(last, 'paid'); await eventually(async () => (await accessOf(other)).allowed, 'pack');
    const data = (await call('GET', '/export', { key: other })).body; assert.ok(data.sections.ledger.length === 1 && data.sections.checkouts.length === 1); assert.ok(!JSON.stringify(data).includes(other) && !JSON.stringify(data).includes('sha256'));
    assert.equal((await call('POST', '/account/close', { key: other, body: { confirm: 'x' } })).status, 400); assert.equal((await call('POST', '/account/close', { key: other, body: { confirm: 'bye-' + run } })).body.closed, true);
    assert.equal((await call('GET', '/access', { key: other })).status, 401); const pi = data.sections.ledger[0].external_resource_id, customerId = data.sections.purchases.length && 'cus_local_' + createHash('sha256').update('bye-' + run).digest('hex').slice(0, 24);
    assert.equal((await webhook('evt_bye_' + run, 'charge.refunded', { id: 'ch_bye', customer: customerId, payment_intent: pi, status: 'succeeded', amount: 1900, amount_refunded: 1900, refunded: true, currency: 'brl' })).status, 200, 'late refund is still recorded');
  });
  await step('pages are served with a strict policy', async () => {
    for (const path of ['/', '/app.js', '/ui.js', '/style.css', '/simulator/checkout']) { const page = await fetch(origin + path); assert.equal(page.status, 200, path); assert.match(page.headers.get('content-security-policy'), /default-src 'none'; script-src 'self'/); await page.body.cancel(); }
  });
  await step('abuse is limited without blocking the provider or other accounts', async () => {
    let limited = 0; for (let i = 0; i < 70; i++) if ((await call('GET', '/access', { key: 'guess-' + i, wait: false })).status === 429) limited++;
    assert.equal((await call('GET', '/account', { wait: false })).status, 401, 'a visitor without credentials is not an attacker');
    assert.ok(limited > 0); assert.equal((await call('GET', '/access', { key })).status, 200);
    assert.equal((await webhook('evt_burst_' + run, 'customer.subscription.updated', { id: subscriptionId, customer, status: 'active' }, { created: now - 31 })).status, 200);
  });
  // Kept so that later runs can prove the data survived recreation and rollback.
  writeFileSync(join(localDir, 'smoke.json'), JSON.stringify({ key, revoked, totals: await totals() }), { mode: 0o600 });
  return steps;
}

export async function verifyPersisted(localDir, port) {
  const file = join(localDir, 'smoke.json');
  if (!existsSync(file)) return null;
  const { key, revoked, totals } = JSON.parse(readFileSync(file, 'utf8')), { call } = await client(localDir, port);
  const current = await call('GET', '/finance', { key });
  assert.equal(current.status, 200); assert.deepEqual(current.body.totals[0], totals, 'financial records changed across versions');
  // Also true after a rollback to a version without key management.
  if (revoked) assert.equal((await call('GET', '/access', { key: revoked })).status, 401, 'a revoked key works again');
  return 'financial records preserved';
}
