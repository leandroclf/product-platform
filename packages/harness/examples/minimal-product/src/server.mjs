import http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  applyCheckoutEvent, assertReturnUrl, beginCheckout, commitUsage, countOverdueCheckouts, createProductEvent, ledgerSummary, monthlyPeriod, PostgresOutbox, PostgresPaymentInbox,
  readUsage, recordCheckout, renderMetrics, requireIdentifier, reserveUsage, resolveAccess, StripeAdapter, StripeCheckout, validateProductEvent, withTransaction,
} from '@leandroclf/product-platform-harness';
import { environment, errorCode, eventContext, graceSeconds, log, offers, openPool, outboxScope, paymentScope, plans, publicOrigin, release, secret, verifyAfterSeconds } from './config.mjs';
import { migrations } from './migrations.mjs';
import { Simulator, SimulatorError } from './simulator.mjs';

const pool = openPool(), inbox = new PostgresPaymentInbox(pool), outbox = new PostgresOutbox(pool);
const adminKey = secret('ADMIN_KEY'), receiverKey = secret('RECEIVER_KEY');
const stripe = new StripeAdapter('synthetic-no-remote-calls', secret('WEBHOOK_SECRET')), checkoutEvents = new StripeCheckout('synthetic-no-remote-calls', stripe);
const provider = new Simulator(pool, { webhookSecret: secret('WEBHOOK_SECRET'), webhookUrl: 'http://127.0.0.1:8080/webhooks/stripe', publicOrigin });
const sha256 = value => createHash('sha256').update(value).digest('hex');

class HttpError extends Error { constructor(status, code) { super(code); this.status = status; this.code = code; } }
const reject = (status, code) => { throw new HttpError(status, code); };
const identifier = (value, name) => { try { return requireIdentifier(value, name); } catch { return reject(400, 'invalid_' + name); } };

async function readBody(request) {
  const chunks = []; let size = 0;
  for await (const chunk of request) {
    if ((size += chunk.length) > 262_144) reject(413, 'body_too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
async function readJson(request) {
  let value;
  try { value = JSON.parse(await readBody(request)); } catch (error) { if (error instanceof HttpError) throw error; }
  return value && typeof value === 'object' && !Array.isArray(value) ? value : reject(400, 'invalid_json');
}
const bearer = request => /^Bearer ([\x21-\x7e]{1,256})$/.exec(request.headers.authorization ?? '')?.[1] ?? '';
function requireKey(request, key) {
  if (!timingSafeEqual(Buffer.from(sha256(bearer(request))), Buffer.from(sha256(key)))) reject(401, 'unauthorized');
}
async function requireTenant(request) {
  const { rows } = await pool.query('SELECT tenant_id,customer_id FROM app_tenant WHERE api_key_sha256=$1', [sha256(bearer(request))]);
  return rows[0] ?? reject(401, 'unauthorized');
}

/** Tenant comes from local records, never from event metadata. */
async function webhookTenant(object) {
  if (typeof object?.customer === 'string') {
    const { rows } = await pool.query('SELECT tenant_id FROM app_tenant WHERE customer_id=$1', [object.customer]);
    if (rows[0]) return rows[0].tenant_id;
  }
  // Refunds and disputes may carry no customer; they refer to a payment already recorded. Until it is, the provider retries.
  if (typeof object?.payment_intent === 'string') {
    const { rows } = await pool.query(`SELECT tenant_id FROM product_payment_state_v1
      WHERE product_id=$1 AND gateway=$2 AND provider_account_id=$3 AND environment=$4 AND external_resource_id=$5`,
    [paymentScope.productId, paymentScope.gateway, paymentScope.providerAccountId, environment, object.payment_intent]);
    if (rows[0]) return rows[0].tenant_id;
  }
  return reject(422, 'unknown_customer');
}

/** Intent identities belong to the tenant, so one tenant cannot probe or block another's. */
const tenantIntent = (tenantId, value) => 'intent-' + sha256(JSON.stringify([tenantId, identifier(value, 'intent_id')]));
const applyCheckout = (tenantId, event) => withTransaction(pool, tx => applyCheckoutEvent(tx, paymentScope, tenantId, event));

async function startCheckout(tenant, body) {
  let offer;
  try { offer = offers.requireForSale(String(body.planId)); } catch { reject(400, 'offer_unavailable'); }
  const intentId = tenantIntent(tenant.tenant_id, body.intentId), back = outcome => assertReturnUrl(publicOrigin + '/?checkout=' + outcome, [publicOrigin]);
  const begin = () => withTransaction(pool, tx => beginCheckout(tx, paymentScope, { intentId, tenantId: tenant.tenant_id, offer, successUrl: back('success'), cancelUrl: back('canceled') }))
    .catch(error => /collision/.test(error.message) ? reject(409, 'intent_conflict') : Promise.reject(error));
  let decision = await begin();
  if (decision.state === 'checkout_in_progress' && body.replace === true && decision.sessionId) {
    // The provider decides: a session paid in the meantime cannot be expired and stays in force.
    await applyCheckout(tenant.tenant_id, await provider.expireSession(decision.sessionId));
    decision = await begin();
  }
  if (decision.state !== 'create') return [{ open: 200, completed: 200, verifying: 202 }[decision.state] ?? 409, { state: decision.state, ...(decision.state === 'open' || decision.state === 'checkout_in_progress' ? { url: decision.url } : {}) }];
  const { state, attempt, ...request } = decision, session = await provider.createSession({ ...request, intentId, customerExternalId: tenant.customer_id });
  await withTransaction(pool, tx => recordCheckout(tx, paymentScope, { intentId, attempt, sessionId: session.id, url: session.url, verifyAfterSeconds }));
  return [201, { state: 'open', url: session.url }];
}

const reportLimit = planId => {
  const plan = plans.get(planId);
  // A plan removed from the catalog must not become unlimited.
  if (!plan || plan.capabilities.reports === undefined) throw new Error('plan has no report entitlement');
  return plan.capabilities.reports;
};

async function metrics() {
  const labels = { product_id: outboxScope.productId, environment }, [payments, messages] = [await inbox.stats(paymentScope), await outbox.stats(outboxScope)];
  const { rows: [row] } = await pool.query(`SELECT (SELECT COUNT(*) FROM product_payment_state_v1 WHERE needs_reconciliation) AS reconcile,
    (SELECT EXTRACT(EPOCH FROM clock_timestamp()-MAX(beat_at)) FROM app_worker_heartbeat) AS beat`);
  const overdue = await withTransaction(pool, tx => countOverdueCheckouts(tx, paymentScope));
  const queue = (name, stats) => [
    ...[['pending', stats.pending], ['dead_letter', stats.deadLetter]].map(([state, value]) => ({ name: 'product_queue_messages', help: 'Messages by queue and state', type: 'gauge', value, labels: { ...labels, queue: name, state } })),
    { name: 'product_queue_oldest_pending_age_seconds', help: 'Age of the oldest pending message', type: 'gauge', value: stats.oldestPendingAgeSeconds, labels: { ...labels, queue: name } },
  ];
  return renderMetrics([
    ...queue('payment_inbox', payments), ...queue('outbox', messages),
    { name: 'product_payment_reconciliation_pending', help: 'Payment resources awaiting reconciliation', type: 'gauge', value: Number(row.reconcile), labels },
    { name: 'product_checkout_overdue', help: 'Checkout sessions past their deadline without a known outcome', type: 'gauge', value: overdue, labels },
    { name: 'product_worker_heartbeat_age_seconds', help: 'Seconds since the worker last reported', type: 'gauge', value: row.beat === null ? null : Number(row.beat), labels },
    { name: 'product_release_info', help: 'Running release', type: 'gauge', value: 1, labels: { ...labels, release_sha: release.sha } },
  ]);
}

const routes = {
  'GET /metrics': async () => [200, await metrics()],
  'GET /health': async () => [200, { status: 'ok' }],
  'GET /version': async () => [200, { product: outboxScope.productId, environment, sha: release.sha, artifactSha256: release.artifact.sha256, typechecked: release.artifact.typechecked }],
  'GET /ready': async () => {
    const applied = new Set((await pool.query('SELECT name FROM app_schema_migration')).rows.map(x => x.name));
    const missing = migrations.filter(x => !applied.has(x.name)).length;
    return [missing ? 503 : 200, { status: missing ? 'migrations_pending' : 'ready' }];
  },
  'POST /admin/tenants': async request => {
    requireKey(request, adminKey);
    const tenantId = identifier((await readJson(request)).tenantId, 'tenant_id'), apiKey = randomBytes(32).toString('hex');
    const { id: customerId } = await provider.createCustomer({ idempotencyKey: 'customer:' + sha256(tenantId), reference: tenantId });
    const { rows } = await pool.query('INSERT INTO app_tenant (tenant_id,api_key_sha256,customer_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING tenant_id', [tenantId, sha256(apiKey), customerId]);
    return rows.length ? [201, { tenantId, apiKey, customerId }] : reject(409, 'tenant_exists');
  },
  'GET /offers': async () => [200, { offers: offers.forSale().map(({ planId, mode, amountMinor, currency, interval }) => ({ planId, mode, amountMinor, currency, interval, reports: plans.get(planId).capabilities.reports })) }],
  'POST /checkout': async request => startCheckout(await requireTenant(request), await readJson(request)),
  'POST /portal': async request => {
    const { customer_id: customerExternalId } = await requireTenant(request);
    return [201, await provider.createPortalSession({ customerExternalId, returnUrl: publicOrigin + '/', configurationId: 'local' })];
  },
  // The unguessable session id is the credential, as in the provider's hosted pages.
  'POST /simulator/checkout': async request => {
    const { session, outcome, deliver } = await readJson(request), { state } = await provider.get('session', session);
    const offer = offers.byPrice(state.request.priceId);
    return [200, await provider.complete(session, outcome, { amountMinor: offer.amountMinor, currency: offer.currency, deliver: deliver !== false })];
  },
  'POST /simulator/portal/cancel': async request => {
    const { session, subscriptionId, deliver } = await readJson(request);
    return [200, await provider.cancelSubscription(session, subscriptionId, { deliver: deliver !== false })];
  },
  'POST /simulator/portal': async request => [200, await provider.portal((await readJson(request)).session)],
  'GET /access': async request => {
    const { tenant_id: tenantId } = await requireTenant(request);
    return [200, await withTransaction(pool, async tx => {
      const access = await resolveAccess(tx, paymentScope, tenantId, { graceSeconds }), { committed } = await readUsage(tx, { ...outboxScope, tenantId }, 'reports', monthlyPeriod());
      return { ...access, usage: { reports: committed, limit: access.planId === null ? null : reportLimit(access.planId) } };
    })];
  },
  'GET /finance': async request => {
    const { tenant_id: tenantId } = await requireTenant(request);
    return [200, { totals: await withTransaction(pool, tx => ledgerSummary(tx, paymentScope, tenantId)) }];
  },
  'POST /reports': async request => {
    const { tenant_id: tenantId } = await requireTenant(request), reportId = identifier((await readJson(request)).reportId, 'report_id');
    return withTransaction(pool, async tx => {
      const access = await resolveAccess(tx, paymentScope, tenantId, { graceSeconds });
      if (!access.allowed) return [402, { error: 'no_access', reason: access.reason }];
      const { rows } = await tx.query('SELECT 1 FROM app_report WHERE tenant_id=$1 AND report_id=$2', [tenantId, reportId]);
      if (rows.length) return [200, { reportId, created: false }];
      const scope = { ...outboxScope, tenantId }, period = monthlyPeriod();
      const usage = await reserveUsage(tx, scope, { reservationId: 'report:' + sha256(reportId), capability: 'reports', period, amount: 1, plan: access.planId, limit: reportLimit(access.planId), ttlSeconds: 60 });
      if (!usage.allowed) {
        const notice = await tx.query("INSERT INTO app_limit_notice (tenant_id,capability,period) VALUES ($1,'reports',$2) ON CONFLICT DO NOTHING RETURNING period", [tenantId, period]);
        if (notice.rows.length) await outbox.enqueueProductEvent(tx, outboxScope, 'limit:' + sha256(tenantId + '/reports/' + period), createProductEvent(eventContext, 'limit_reached', { account_id: tenantId, plan_id: access.planId, feature: 'reports' }));
        return [429, { error: 'limit_reached', usage: usage.usage, limit: usage.limit }];
      }
      // The counter lock is held from here on, so a concurrent request for the same report waits and then finds it.
      const inserted = await tx.query('INSERT INTO app_report (tenant_id,report_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING report_id', [tenantId, reportId]);
      if (!inserted.rows.length) return [200, { reportId, created: false }];
      await commitUsage(tx, scope, 'report:' + sha256(reportId));
      await outbox.enqueueProductEvent(tx, outboxScope, 'report:' + sha256(tenantId + '/' + reportId), createProductEvent(eventContext, 'feature_used', { account_id: tenantId, plan_id: access.planId, feature: 'reports', outcome: 'created' }));
      return [201, { reportId, created: true }];
    });
  },
  'POST /webhooks/stripe': async request => {
    const rawBody = await readBody(request);
    const input = { rawBody, headers: new Headers({ 'stripe-signature': String(request.headers['stripe-signature'] ?? '') }), url: new URL('http://localhost/webhooks/stripe') };
    if (!await stripe.verifyWebhook(input)) reject(400, 'invalid_signature');
    let object;
    try { object = JSON.parse(rawBody).data.object; } catch { reject(400, 'invalid_event'); }
    const tenantId = await webhookTenant(object), checkout = await checkoutEvents.normalize(input).catch(() => reject(400, 'invalid_event'));
    if (checkout) {
      // Applied before answering: any failure makes the provider deliver again.
      await applyCheckout(tenantId, checkout).catch(error => /unknown checkout/.test(error.message) ? reject(422, 'unknown_checkout') : Promise.reject(error));
      return [200, { result: 'applied' }];
    }
    return [200, { result: await inbox.ingest(paymentScope, tenantId, stripe, input) }];
  },
  // Synthetic external destination for the outbox.
  'POST /receiver/events': async request => {
    requireKey(request, receiverKey);
    const body = await readJson(request), messageId = identifier(body.messageId, 'message_id');
    try { validateProductEvent(body.payload); } catch { reject(400, 'invalid_event'); }
    const { rows } = await pool.query('INSERT INTO app_received_event (message_id,payload) VALUES ($1,$2::jsonb) ON CONFLICT DO NOTHING RETURNING message_id', [messageId, body.payload]);
    return [200, { result: rows.length ? 'accepted' : 'duplicate' }];
  },
  'GET /admin/received': async request => {
    requireKey(request, adminKey);
    const { rows } = await pool.query("SELECT payload->>'account_id' AS account,payload->>'event' AS event,COUNT(*) AS total FROM app_received_event GROUP BY 1,2 ORDER BY 1,2");
    return [200, { events: rows.map(x => ({ ...x, total: Number(x.total) })) }];
  },
};

const server = http.createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (request, response) => {
  const started = performance.now(), route = request.method + ' ' + (request.url ?? '').split('?')[0], handler = Object.hasOwn(routes, route) ? routes[route] : null;
  let status = 404, body = { error: 'not_found' };
  try { if (handler) [status, body] = await handler(request); }
  catch (error) {
    if (error instanceof HttpError) { status = error.status; body = { error: error.code }; }
    else if (error instanceof SimulatorError) { status = 409; body = { error: 'simulator_refused', reason: error.message }; }
    else { status = 500; body = { error: 'internal_error' }; log('request_failed', { route, code: errorCode(error) }); }
  }
  const text = typeof body === 'string';
  response.writeHead(status, { 'content-type': text ? 'text/plain; version=0.0.4' : 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...(request.complete ? {} : { connection: 'close' }) });
  response.end(text ? body : JSON.stringify(body));
  // Unknown paths are not logged verbatim: they are caller-controlled.
  log('request', { route: handler ? route : 'unmatched', status, durationMs: Math.round(performance.now() - started) });
});
server.listen(8080, '0.0.0.0', () => log('api_started'));
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
  log('api_stopping');
  server.close(async () => { await pool.end(); process.exit(0); });
  server.closeIdleConnections();
});
