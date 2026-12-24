import http from 'node:http';
import { randomBytes } from 'node:crypto';
import {
  applyCheckoutEvent, applyInvoiceEvent, assertReturnUrl, beginCheckout, closureBlockers, commitUsage, countOverdueCheckouts, createProductEvent, exportTenant, GatewayError, InvoiceRejected, InvoiceReviewRequired,
  issueApiKey, issueInvoice, ledgerSummary, listApiKeys, listAudit, listInvoices, monthlyPeriod, PostgresOutbox, PostgresPaymentInbox, readUsage, recordAudit, recordCheckout, rejectCheckout, rejectInvoiceRequest,
  renderMetrics, reserveUsage, resolveAccess, revokeAllApiKeys, StripeAdapter, StripeCheckout, StripeInvoices, validateProductEvent, withTransaction,
} from '@leandroclf/product-platform-harness';
import { accounts, sha256 } from './account.mjs';
import { environment, errorCode, eventContext, graceSeconds, log, offers, openPool, outboxScope, paymentScope, plans, publicOrigin, release, secret, verifyAfterSeconds } from './config.mjs';
import { clientAddress, HttpError, identifier, pages, readBody, readJson, reject, securityHeaders } from './http.mjs';
import { migrations } from './migrations.mjs';
import { Simulator, SimulatorError } from './simulator.mjs';

const pool = openPool(), inbox = new PostgresPaymentInbox(pool), outbox = new PostgresOutbox(pool);
const adminKey = secret('ADMIN_KEY'), receiverKey = secret('RECEIVER_KEY');
const stripe = new StripeAdapter('synthetic-no-remote-calls', secret('WEBHOOK_SECRET')), checkoutEvents = new StripeCheckout('synthetic-no-remote-calls', stripe), invoiceEvents = new StripeInvoices('synthetic-no-remote-calls', stripe);
const provider = new Simulator(pool, { webhookSecret: secret('WEBHOOK_SECRET'), webhookUrl: 'http://127.0.0.1:8080/webhooks/stripe', publicOrigin });
const account = accounts(pool, provider), rejectedWebhooks = { signature: 0, unmatched: 0 };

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
  rejectedWebhooks.unmatched++;
  return reject(422, 'unknown_customer');
}

/** Intent identities belong to the tenant, so one tenant cannot probe or block another's. */
const tenantIntent = (tenantId, value) => 'intent-' + sha256(JSON.stringify([tenantId, identifier(value, 'intent_id')]));
const applyCheckout = (tenantId, event) => withTransaction(pool, tx => applyCheckoutEvent(tx, paymentScope, tenantId, event));

/** Read under the lock that the closure also takes: a request authenticated before it must not take effect after it. */
async function requireOpenAccount(tx, tenantId, keyId) {
  if ((await tx.query('SELECT 1 FROM app_tenant_closure WHERE tenant_id=$1', [tenantId])).rows.length) reject(403, 'account_closed');
  if (keyId && !(await tx.query('SELECT 1 FROM product_api_key_v1 WHERE product_id=$1 AND environment=$2 AND key_id=$3 AND revoked_at IS NULL', [outboxScope.productId, environment, keyId])).rows.length) reject(401, 'unauthorized');
}
async function createSession(customer, { state, intentId, attempt, ...request }) {
  const session = await provider.createSession({ ...request, intentId, customerExternalId: customer.customerId }).catch(async error => {
    if (error instanceof GatewayError && error.definitive) await withTransaction(pool, tx => rejectCheckout(tx, paymentScope, { intentId, attempt }));
    throw error;
  });
  await withTransaction(pool, tx => recordCheckout(tx, paymentScope, { intentId, attempt, sessionId: session.id, url: session.url, verifyAfterSeconds }));
  return session;
}
async function startCheckout(customer, body) {
  let offer;
  try { offer = offers.requireForSale(String(body.planId)); } catch { reject(400, 'offer_unavailable'); }
  const { tenantId } = customer, intentId = tenantIntent(tenantId, body.intentId), back = outcome => assertReturnUrl(publicOrigin + '/?checkout=' + outcome, [publicOrigin]);
  const begin = () => withTransaction(pool, async tx => {
    const decision = await beginCheckout(tx, paymentScope, { intentId, tenantId, offer, successUrl: back('success'), cancelUrl: back('canceled') });
    await requireOpenAccount(tx, tenantId);
    if (decision.state === 'create') await recordAudit(tx, outboxScope, { tenantId, actor: customer.actor, action: 'checkout.started', target: offer.planId });
    return decision;
  }).catch(error => /collision/.test(error.message) ? reject(409, 'intent_conflict') : Promise.reject(error));
  let decision = await begin();
  if (decision.state === 'checkout_in_progress' && body.replace === true && (decision.sessionId || decision.pending)) {
    // A creation that never got an answer is repeated first: only then there is a session to end.
    const sessionId = decision.sessionId ?? (await createSession(customer, decision.pending)).id;
    // The provider decides: a session paid in the meantime cannot be expired and stays in force.
    await applyCheckout(tenantId, await provider.expireSession(sessionId).catch(() => provider.retrieveSession(sessionId)));
    decision = await begin();
  }
  if (decision.state === 'create') return [201, { state: 'open', url: (await createSession(customer, decision)).url }];
  return [{ open: 200, completed: 200, verifying: 202 }[decision.state] ?? 409, { state: decision.state, ...(decision.url ? { url: decision.url } : {}), ...(decision.paymentStatus ? { paymentStatus: decision.paymentStatus } : {}) }];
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
    ...Object.entries(rejectedWebhooks).map(([reason, value]) => ({ name: 'product_webhook_rejected_total', help: 'Webhooks refused since the process started', type: 'counter', value, labels: { ...labels, state: reason } })),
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
    await account.requireOperator(request, adminKey);
    return [201, await account.create(identifier((await readJson(request)).tenantId, 'tenant_id'), 'operator')];
  },
  // Recovery for an account that lost its keys. The operator must confirm who is asking by other means.
  'POST /admin/keys': async request => {
    await account.requireOperator(request, adminKey);
    const tenantId = identifier((await readJson(request)).tenantId, 'tenant_id');
    return [201, await withTransaction(pool, async tx => {
      if (!(await tx.query('SELECT 1 FROM app_tenant t WHERE tenant_id=$1 AND NOT EXISTS (SELECT 1 FROM app_tenant_closure c WHERE c.tenant_id=t.tenant_id)', [tenantId])).rows.length) reject(404, 'unknown_tenant');
      const issued = await issueApiKey(tx, outboxScope, { tenantId, role: 'owner', label: 'recovery' });
      await requireOpenAccount(tx, tenantId);
      await recordAudit(tx, outboxScope, { tenantId, actor: 'operator', action: 'api_key.issued', target: issued.keyId });
      return issued;
    })];
  },
  'POST /admin/invoices': async request => {
    await account.requireOperator(request, adminKey);
    const { requestId, tenantId, amountMinor, currency, description, daysUntilDue } = await readJson(request);
    const { rows } = await pool.query('SELECT customer_id FROM app_tenant t WHERE tenant_id=$1 AND NOT EXISTS (SELECT 1 FROM app_tenant_closure c WHERE c.tenant_id=t.tenant_id)', [identifier(tenantId, 'tenant_id')]);
    if (!rows.length) reject(404, 'unknown_tenant');
    try { return [201, await issueInvoice(pool, paymentScope, provider, { requestId: identifier(requestId, 'request_id'), tenantId, customerExternalId: rows[0].customer_id, amountMinor, currency, description: String(description ?? ''), daysUntilDue }, tx => requireOpenAccount(tx, tenantId))]; }
    catch (error) { if (error instanceof InvoiceRejected) reject(409, 'request_rejected'); if (error instanceof InvoiceReviewRequired) reject(409, 'review_required'); if (/^invalid invoice/.test(error.message)) reject(400, 'invalid_invoice'); if (/collision/.test(error.message)) reject(409, 'request_conflict'); throw error; }
  },
  // For a request with an unknown outcome, after checking in the provider that no invoice was issued.
  'POST /admin/invoices/reject': async request => {
    await account.requireOperator(request, adminKey);
    const requestId = identifier((await readJson(request)).requestId, 'request_id');
    return withTransaction(pool, async tx => {
      const { rows } = await tx.query('SELECT tenant_id FROM product_invoice_request_v1 WHERE product_id=$1 AND gateway=$2 AND provider_account_id=$3 AND environment=$4 AND request_id=$5', [paymentScope.productId, paymentScope.gateway, paymentScope.providerAccountId, environment, requestId]);
      if (!rows.length || !await rejectInvoiceRequest(tx, paymentScope, requestId)) return [409, { error: 'request_not_pending' }];
      await recordAudit(tx, outboxScope, { tenantId: rows[0].tenant_id, actor: 'operator', action: 'invoice_request.rejected', target: requestId });
      return [200, { rejected: true }];
    });
  },
  'POST /accounts': async request => {
    await account.limit('signup', clientAddress(request), 20, 3600);
    const { tenantId, apiKey } = await account.create('acct-' + randomBytes(12).toString('hex'), 'signup');
    return [201, { tenantId, apiKey }];
  },
  'POST /session': async request => {
    if (request.headers.origin !== publicOrigin) reject(403, 'invalid_origin');
    const known = await account.byKey(String((await readJson(request)).key ?? '')) ?? await account.refuse(request);
    return [200, { tenantId: known.tenantId, role: known.role }, { 'set-cookie': account.sessionCookie(known.keyId) }];
  },
  'POST /session/end': async () => [200, { ended: true }, { 'set-cookie': account.endedCookie }],
  'GET /account': async request => { const { tenantId, keyId, role } = await account.require(request); return [200, { tenantId, keyId, role }]; },
  'GET /keys': async request => { const { tenantId } = await account.require(request, 'owner'); return [200, { keys: await withTransaction(pool, tx => listApiKeys(tx, outboxScope, tenantId)) }]; },
  'POST /keys': async request => {
    const { tenantId, actor, keyId } = await account.require(request, 'owner'), { role, label, expiresInDays } = await readJson(request);
    return [201, await withTransaction(pool, async tx => {
      const issued = await issueApiKey(tx, outboxScope, { tenantId, role, ...(label === undefined ? {} : { label: String(label) }), ...(expiresInDays === undefined ? {} : { expiresInSeconds: Number(expiresInDays) * 86_400 }) })
        .catch(error => /^invalid api key/.test(error.message) ? reject(400, 'invalid_key_request') : /too many/.test(error.message) ? reject(409, 'too_many_keys') : Promise.reject(error));
      await requireOpenAccount(tx, tenantId, keyId);
      await recordAudit(tx, outboxScope, { tenantId, actor, action: 'api_key.issued', target: issued.keyId });
      return issued;
    })];
  },
  'POST /keys/revoke': async request => {
    const owner = await account.require(request, 'owner'), result = await account.revoke(owner, identifier((await readJson(request)).keyId, 'key_id'));
    return [{ revoked: 200, already_revoked: 200, not_found: 404 }[result] ?? 409, { result }];
  },
  'GET /audit': async request => { const { tenantId } = await account.require(request, 'owner'); return [200, { entries: await withTransaction(pool, tx => listAudit(tx, outboxScope, tenantId)) }]; },
  'GET /invoices': async request => { const { tenantId } = await account.require(request); return [200, { invoices: await withTransaction(pool, tx => listInvoices(tx, paymentScope, tenantId)) }]; },
  'GET /export': async request => {
    const { tenantId, actor } = await account.require(request, 'owner');
    return [200, await withTransaction(pool, async tx => {
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      const data = await exportTenant(tx, paymentScope, tenantId), { rows } = await tx.query('SELECT report_id,created_at FROM app_report WHERE tenant_id=$1 ORDER BY created_at LIMIT 10001', [tenantId]);
      if (rows.length > 10_000) { rows.length = 10_000; data.truncated.push('reports'); }
      await recordAudit(tx, outboxScope, { tenantId, actor, action: 'account.exported' });
      return { ...data, sections: { ...data.sections, reports: rows } };
    }), { 'content-disposition': 'attachment; filename="dados-da-conta.json"' }];
  },
  'POST /account/close': async request => {
    const { tenantId, actor } = await account.require(request, 'owner');
    if ((await readJson(request)).confirm !== tenantId) reject(400, 'confirmation_required');
    return withTransaction(pool, async tx => {
      const blockers = await closureBlockers(tx, paymentScope, tenantId);
      if (blockers.length) return [409, { error: 'account_has_charges', blockers }];
      await revokeAllApiKeys(tx, outboxScope, tenantId);
      await tx.query('UPDATE app_tenant SET api_key_sha256=$2 WHERE tenant_id=$1', [tenantId, 'revoked:' + randomBytes(16).toString('hex')]);
      await tx.query('INSERT INTO app_tenant_closure (tenant_id) VALUES ($1) ON CONFLICT DO NOTHING', [tenantId]);
      await recordAudit(tx, outboxScope, { tenantId, actor, action: 'account.closed' });
      return [200, { closed: true }, { 'set-cookie': account.endedCookie }];
    });
  },
  'GET /offers': async () => [200, { offers: offers.forSale().map(({ planId, mode, amountMinor, currency, interval }) => ({ planId, mode, amountMinor, currency, interval, reports: plans.get(planId).capabilities.reports })) }],
  'POST /checkout': async request => startCheckout(await account.require(request, 'owner'), await readJson(request)),
  'POST /portal': async request => {
    const { tenantId, actor, customerId: customerExternalId } = await account.require(request, 'owner');
    await withTransaction(pool, tx => recordAudit(tx, outboxScope, { tenantId, actor, action: 'portal.opened' }));
    return [201, await provider.createPortalSession({ customerExternalId, returnUrl: publicOrigin + '/', configurationId: 'local' })];
  },
  // The unguessable session id is the credential, as in the provider's hosted pages.
  'POST /simulator/checkout': async request => {
    const { session, outcome, deliver, deliverPayment } = await readJson(request), { state } = await provider.get('session', session), offer = offers.byPrice(state.request.priceId);
    if (outcome === undefined) return [200, { planId: offer.planId, mode: offer.mode, amountMinor: offer.amountMinor, currency: offer.currency, status: state.status, paymentStatus: state.payment_status, failed: state.failed === true, successUrl: state.request.successUrl, cancelUrl: state.request.cancelUrl }];
    return [200, await provider.complete(session, outcome, { amountMinor: offer.amountMinor, currency: offer.currency, deliver: deliver !== false, deliverPayment: deliverPayment !== false })];
  },
  'POST /simulator/invoice': async request => {
    const { id, pay } = await readJson(request);
    if (pay === true) return [200, await provider.payInvoice(id)];
    const { state } = await provider.get('invoice', id);
    return [200, { status: state.status, amountMinor: state.amount, currency: state.currency, description: state.description ?? 'Assinatura' }];
  },
  'POST /simulator/portal/cancel': async request => {
    const { session, subscriptionId, deliver } = await readJson(request);
    return [200, await provider.cancelSubscription(session, subscriptionId, { deliver: deliver !== false })];
  },
  'POST /simulator/portal': async request => [200, await provider.portal((await readJson(request)).session)],
  'GET /access': async request => {
    const { tenantId } = await account.require(request);
    return [200, await withTransaction(pool, async tx => {
      const access = await resolveAccess(tx, paymentScope, tenantId, { graceSeconds }), { committed } = await readUsage(tx, { ...outboxScope, tenantId }, 'reports', monthlyPeriod());
      return { ...access, usage: { reports: committed, limit: access.planId === null ? null : reportLimit(access.planId) } };
    })];
  },
  'GET /finance': async request => {
    const { tenantId } = await account.require(request, 'owner');
    return [200, { totals: await withTransaction(pool, tx => ledgerSummary(tx, paymentScope, tenantId)) }];
  },
  'POST /reports': async request => {
    const { tenantId } = await account.require(request), reportId = identifier((await readJson(request)).reportId, 'report_id');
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
    // Valid provider traffic is never rate limited; only failures count against the address.
    if (!await stripe.verifyWebhook(input)) { rejectedWebhooks.signature++; await account.limit('webhook-failure', clientAddress(request), 60); reject(400, 'invalid_signature'); }
    let object;
    try { object = JSON.parse(rawBody).data.object; } catch { reject(400, 'invalid_event'); }
    const tenantId = await webhookTenant(object), checkout = await checkoutEvents.normalize(input).catch(() => reject(400, 'invalid_event'));
    if (checkout) {
      // Applied before answering: any failure makes the provider deliver again.
      await applyCheckout(tenantId, checkout).catch(error => /unknown checkout/.test(error.message) ? (rejectedWebhooks.unmatched++, reject(422, 'unknown_checkout')) : Promise.reject(error));
      return [200, { result: 'applied' }];
    }
    const invoice = await invoiceEvents.normalize(input).catch(() => reject(400, 'invalid_event'));
    if (invoice) return [200, { result: (await withTransaction(pool, tx => applyInvoiceEvent(tx, paymentScope, tenantId, invoice))).applied ? 'applied' : 'ignored' }];
    return [200, { result: await inbox.ingest(paymentScope, tenantId, stripe, input) }];
  },
  // Synthetic external destination for the outbox.
  'POST /receiver/events': async request => {
    await account.requireOperator(request, receiverKey);
    const body = await readJson(request), messageId = identifier(body.messageId, 'message_id');
    try { validateProductEvent(body.payload); } catch { reject(400, 'invalid_event'); }
    const { rows } = await pool.query('INSERT INTO app_received_event (message_id,payload) VALUES ($1,$2::jsonb) ON CONFLICT DO NOTHING RETURNING message_id', [messageId, body.payload]);
    return [200, { result: rows.length ? 'accepted' : 'duplicate' }];
  },
  'GET /admin/received': async request => {
    await account.requireOperator(request, adminKey);
    const { rows } = await pool.query("SELECT payload->>'account_id' AS account,payload->>'event' AS event,COUNT(*) AS total FROM app_received_event GROUP BY 1,2 ORDER BY 1,2");
    return [200, { events: rows.map(x => ({ ...x, total: Number(x.total) })) }];
  },
};

const server = http.createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (request, response) => {
  const path = (request.url ?? '').split('?')[0];
  if (request.method === 'GET' && Object.hasOwn(pages, path)) { response.writeHead(200, { ...securityHeaders, 'content-type': pages[path].type }); response.end(pages[path].body); return; }
  const started = performance.now(), route = request.method + ' ' + path, handler = Object.hasOwn(routes, route) ? routes[route] : null;
  let status = 404, body = { error: 'not_found' }, headers = {};
  try { if (handler) [status, body, headers = {}] = await handler(request); }
  catch (error) {
    if (error instanceof HttpError) { status = error.status; body = { error: error.code }; headers = error.headers; }
    else if (error instanceof SimulatorError) { status = 409; body = { error: 'simulator_refused', reason: error.message }; }
    else { status = 500; body = { error: 'internal_error' }; log('request_failed', { route, code: errorCode(error) }); }
  }
  const text = typeof body === 'string';
  response.writeHead(status, { ...securityHeaders, 'content-type': text ? 'text/plain; version=0.0.4' : 'application/json', ...headers, ...(request.complete ? {} : { connection: 'close' }) });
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
