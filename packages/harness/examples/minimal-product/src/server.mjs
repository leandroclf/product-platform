import http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  beginPurchase, bindPurchase, commitUsage, createProductEvent, ledgerSummary, monthlyPeriod, PostgresOutbox, PostgresPaymentInbox,
  readUsage, renderMetrics, requireIdentifier, reserveUsage, resolveAccess, StripeAdapter, validateProductEvent, withTransaction,
} from '@leandroclf/product-platform-harness';
import { environment, errorCode, eventContext, graceSeconds, log, openPool, outboxScope, paymentScope, plans, release, secret } from './config.mjs';
import { migrations } from './migrations.mjs';

const pool = openPool(), inbox = new PostgresPaymentInbox(pool), outbox = new PostgresOutbox(pool);
const adminKey = secret('ADMIN_KEY'), receiverKey = secret('RECEIVER_KEY');
const stripe = new StripeAdapter('synthetic-no-remote-calls', secret('WEBHOOK_SECRET'));
const sha256 = value => createHash('sha256').update(value).digest('hex');

// Deterministic stand-in for the provider: the same purchase key always yields the same subscription.
const gateway = { createSubscription: async ({ idempotencyKey }) => ({ id: 'sub_local_' + sha256(idempotencyKey).slice(0, 24) }) };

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
  // Disputes carry no customer; they refer to a payment already recorded.
  if (typeof object?.payment_intent === 'string') {
    const { rows } = await pool.query(`SELECT tenant_id FROM product_payment_state_v1
      WHERE product_id=$1 AND gateway=$2 AND provider_account_id=$3 AND environment=$4 AND external_resource_id=$5`,
    [paymentScope.productId, paymentScope.gateway, paymentScope.providerAccountId, environment, object.payment_intent]);
    if (rows[0]) return rows[0].tenant_id;
  }
  return reject(422, 'unknown_customer');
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
  const queue = (name, stats, done) => [
    ...[['pending', stats.pending], ['done', done], ['dead_letter', stats.deadLetter]].map(([state, value]) => ({ name: 'product_queue_messages', help: 'Messages by queue and state', type: 'gauge', value, labels: { ...labels, queue: name, state } })),
    { name: 'product_queue_oldest_pending_age_seconds', help: 'Age of the oldest pending message', type: 'gauge', value: stats.oldestPendingAgeSeconds, labels: { ...labels, queue: name } },
  ];
  return renderMetrics([
    ...queue('payment_inbox', payments, payments.processed), ...queue('outbox', messages, messages.delivered),
    { name: 'product_payment_reconciliation_pending', help: 'Payment resources awaiting reconciliation', type: 'gauge', value: Number(row.reconcile), labels },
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
    const tenantId = identifier((await readJson(request)).tenantId, 'tenant_id'), apiKey = randomBytes(32).toString('hex'), customerId = 'cus_local_' + sha256(tenantId).slice(0, 24);
    const { rows } = await pool.query('INSERT INTO app_tenant (tenant_id,api_key_sha256,customer_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING tenant_id', [tenantId, sha256(apiKey), customerId]);
    return rows.length ? [201, { tenantId, apiKey, customerId }] : reject(409, 'tenant_exists');
  },
  'POST /purchases': async request => {
    const { tenant_id: tenantId } = await requireTenant(request), body = await readJson(request);
    if (!plans.get(body.planId)) reject(400, 'unknown_plan');
    // Intent identities belong to the tenant, so one tenant cannot probe or block another's.
    const intentId = tenantId + ':' + identifier(body.intentId, 'intent_id');
    const intent = await withTransaction(pool, tx => beginPurchase(tx, paymentScope, { intentId: identifier(intentId, 'intent_id'), tenantId, planId: body.planId }))
      .catch(error => /collision/.test(error.message) ? reject(409, 'intent_conflict') : Promise.reject(error));
    if (intent.externalResourceId) return [200, { subscriptionId: intent.externalResourceId }];
    const { id } = await gateway.createSubscription({ idempotencyKey: intent.idempotencyKey });
    await withTransaction(pool, tx => bindPurchase(tx, paymentScope, intentId, id));
    return [201, { subscriptionId: id }];
  },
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
    const tenantId = await webhookTenant(object);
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
