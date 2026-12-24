// Local stand-in for the payment provider. It keeps the provider's own truth and calls the product back with signed
// webhooks, so lost and late deliveries can be exercised. It must never run next to a real provider key.
import { createHash, createHmac, randomBytes } from 'node:crypto';

if (process.env.PAYMENT_SIMULATOR !== 'on') throw new Error('this product only has a simulated provider: set PAYMENT_SIMULATOR=on');
if (process.env.STRIPE_SECRET_KEY || process.env.STRIPE_SECRET_KEY_FILE) throw new Error('the payment simulator cannot run with a provider key');

export class SimulatorError extends Error {}
const id = prefix => prefix + '_sim_' + randomBytes(16).toString('hex');
const seconds = () => Math.floor(Date.now() / 1000);

export class Simulator {
  constructor(pool, { webhookSecret, webhookUrl, publicOrigin = '' } = {}) { Object.assign(this, { pool, webhookSecret, webhookUrl, publicOrigin }); }

  async createCustomer({ reference }) { return { id: 'cus_local_' + createHash('sha256').update(reference).digest('hex').slice(0, 24) }; }
  async #insert(kind, prefix, customerId, state, idempotencyKey = null) {
    const { rows } = await this.pool.query(`INSERT INTO app_sim_object (id,kind,customer_id,idempotency_key,state) VALUES ($1,$2,$3,$4,$5::jsonb)
      ON CONFLICT (idempotency_key) DO NOTHING RETURNING id,state`, [id(prefix), kind, customerId, idempotencyKey, JSON.stringify(state)]);
    if (rows[0]) return rows[0];
    const known = (await this.pool.query('SELECT id,state FROM app_sim_object WHERE idempotency_key=$1', [idempotencyKey])).rows[0];
    // Same rule as the provider: one key, one set of parameters.
    if (canonical(known.state.request) !== canonical(state.request)) throw new SimulatorError('idempotency key reused with other parameters');
    return known;
  }
  async get(kind, objectId) {
    const { rows } = await this.pool.query('SELECT id,customer_id,state FROM app_sim_object WHERE kind=$1 AND id=$2', [kind, String(objectId)]);
    if (!rows[0]) throw new SimulatorError('unknown ' + kind);
    return rows[0];
  }
  /** Changes state only from the expected one, so two clicks have one effect. */
  async #move(objectId, field, from, patch) {
    const { rows } = await this.pool.query(`UPDATE app_sim_object SET state=state||$4::jsonb WHERE id=$1 AND state->>$2::text=ANY(string_to_array($3,',')) RETURNING id,customer_id,state`, [objectId, field, from.join(','), JSON.stringify(patch)]);
    return rows[0] ?? null;
  }

  async createSession(request) {
    const { idempotencyKey, customerExternalId, ...rest } = request;
    const { id: sessionId } = await this.#insert('session', 'cs', customerExternalId, { request: rest, status: 'open', payment_status: 'unpaid', resource: null }, idempotencyKey);
    return { id: sessionId, url: this.publicOrigin + '/simulator/checkout?session=' + sessionId };
  }
  #wire({ id: sessionId, customer_id: customer, state }) {
    const subscription = state.request.mode === 'subscription';
    return { id: sessionId, customer, client_reference_id: state.request.intentId, mode: state.request.mode, status: state.status, payment_status: state.payment_status, subscription: subscription ? state.resource : null, payment_intent: subscription ? null : state.resource };
  }
  #snapshot(row, action) {
    const x = this.#wire(row), resourceId = x.subscription ?? x.payment_intent;
    return { gateway: 'stripe', externalEventId: action + ':' + x.id, sessionId: x.id, intentId: x.client_reference_id, customerId: x.customer, mode: x.mode, status: x.status, paymentStatus: row.state.failed ? 'failed' : x.payment_status, ...(resourceId ? { resourceId } : {}), action: 'checkout.session.' + action, occurredAt: new Date().toISOString() };
  }
  async retrieveSession(sessionId) {
    const row = await this.get('session', sessionId);
    if (row.state.status === 'open' && Date.parse(row.state.request.expiresAt) <= Date.now()) return this.expireSession(sessionId);
    return this.#snapshot(row, 'retrieved');
  }
  async expireSession(sessionId) {
    await this.#move(sessionId, 'status', ['open'], { status: 'expired' });
    const row = await this.get('session', sessionId);
    if (row.state.status !== 'expired') throw new SimulatorError('session is already complete');
    return this.#snapshot(row, 'expired');
  }
  async retrieveState(type, objectId) {
    const observedAt = new Date().toISOString(), { state } = await this.get(type, objectId);
    if (type === 'subscription') return { status: state.status, observedAt };
    const status = { succeeded: 'paid', processing: 'pending', canceled: 'canceled' }[state.status] ?? 'unknown';
    return status === 'paid' ? { status, observedAt, amountMinor: state.amount, currency: state.currency, refundedMinor: state.refunded } : { status, observedAt };
  }
  async createPortalSession({ customerExternalId, returnUrl }) {
    const { id: portalId } = await this.#insert('portal', 'bps', customerExternalId, { returnUrl, expiresAt: Date.now() + 600_000 });
    return { url: this.publicOrigin + '/simulator/portal?session=' + portalId };
  }

  async #emit(objectId, type, object) {
    // Strictly increasing per object, because the provider clock has one-second resolution and ties would be ambiguous.
    const { rows: [row] } = await this.pool.query('UPDATE app_sim_object SET last_event_at=GREATEST(last_event_at+1,$2) WHERE id=$1 RETURNING last_event_at', [objectId, seconds()]);
    const body = JSON.stringify({ id: id('evt'), type, created: Number(row.last_event_at), data: { object } }), t = seconds();
    const signature = `t=${t},v1=${createHmac('sha256', this.webhookSecret).update(t + '.' + body).digest('hex')}`;
    const response = await fetch(this.webhookUrl, { method: 'POST', body, headers: { 'stripe-signature': signature }, signal: AbortSignal.timeout(10_000) });
    await response.body?.cancel();
    return { type, status: response.status };
  }
  /** outcome: paid, pending (asynchronous method), confirm or fail (a pending one). `deliver` and `deliverPayment` set to false lose webhooks. */
  async complete(sessionId, outcome, { amountMinor, currency, deliver = true, deliverPayment = true }) {
    const session = await this.get('session', sessionId), subscription = session.state.request.mode === 'subscription', delivered = [];
    if ((outcome === 'paid' || outcome === 'pending') && session.state.status !== 'open') throw new SimulatorError('session is no longer open');
    if (session.state.status === 'open' && Date.parse(session.state.request.expiresAt) <= Date.now()) throw new SimulatorError('session expired');
    let row, type;
    if (outcome === 'paid' || outcome === 'pending') {
      const resource = (await this.#insert(subscription ? 'subscription' : 'payment', subscription ? 'sub' : 'pi', session.customer_id, { request: {}, status: subscription ? 'active' : outcome === 'paid' ? 'succeeded' : 'processing', amount: amountMinor, currency, refunded: 0 }, 'resource:' + sessionId)).id;
      row = await this.#move(sessionId, 'status', ['open'], { status: 'complete', payment_status: outcome === 'paid' ? 'paid' : 'unpaid', resource });
      type = 'checkout.session.completed';
    } else if (outcome === 'confirm' || outcome === 'fail') {
      if (session.state.status !== 'complete' || session.state.failed) throw new SimulatorError('session is not awaiting payment');
      row = await this.#move(sessionId, 'payment_status', ['unpaid'], outcome === 'confirm' ? { payment_status: 'paid' } : { failed: true });
      if (!subscription && row) await this.#move(row.state.resource, 'status', ['processing'], { status: outcome === 'confirm' ? 'succeeded' : 'canceled' });
      if (subscription && row && outcome === 'fail') await this.#move(row.state.resource, 'status', ['active'], { status: 'canceled' });
      type = outcome === 'confirm' ? 'checkout.session.async_payment_succeeded' : 'checkout.session.async_payment_failed';
    } else throw new SimulatorError('unknown outcome');
    if (!row) throw new SimulatorError('session was already used');
    if (deliver) delivered.push(await this.#emit(sessionId, type, this.#wire(row)));
    if (!deliverPayment) return { delivered };
    if (subscription && outcome !== 'confirm') delivered.push(await this.#subscriptionEvent(row.state.resource));
    if (row.state.payment_status === 'paid') {
      const payment = subscription ? (await this.#insert('payment', 'pi', session.customer_id, { request: {}, status: 'succeeded', amount: amountMinor, currency, refunded: 0 }, 'payment:' + sessionId)).id : row.state.resource;
      delivered.push(await this.#emit(payment, 'payment_intent.succeeded', { id: payment, customer: session.customer_id, status: 'succeeded', amount: amountMinor, amount_received: amountMinor, currency: currency.toLowerCase() }));
      if (subscription) {
        const invoice = await this.#insert('invoice', 'in', session.customer_id, { request: {}, status: 'paid', amount: amountMinor, currency, number: null }, 'invoice:' + sessionId);
        delivered.push(await this.#invoiceEvent(invoice.id, 'invoice.paid', row.state.resource));
      }
    }
    return { delivered };
  }
  async #subscriptionEvent(subscriptionId) {
    const { customer_id: customer, state } = await this.get('subscription', subscriptionId);
    return this.#emit(subscriptionId, state.status === 'canceled' ? 'customer.subscription.deleted' : 'customer.subscription.updated', { id: subscriptionId, customer, status: state.status });
  }
  async #invoiceEvent(invoiceId, type, subscription) {
    const { customer_id: customer, state } = await this.get('invoice', invoiceId), now = seconds();
    return this.#emit(invoiceId, type, {
      id: invoiceId, customer, status: state.status, number: 'SIM-' + invoiceId.slice(-8).toUpperCase(), currency: state.currency.toLowerCase(), created: state.createdAt ?? now,
      amount_due: state.amount, amount_paid: state.status === 'paid' ? state.amount : 0, hosted_invoice_url: this.publicOrigin + '/simulator/invoice?id=' + invoiceId,
      ...(state.dueAt ? { due_date: state.dueAt } : {}), ...(subscription ? { parent: { subscription_details: { subscription } } } : {}),
    });
  }
  async createInvoice({ idempotencyKey, customerExternalId, currency, daysUntilDue }) {
    const now = seconds();
    return { id: (await this.#insert('invoice', 'in', customerExternalId, { request: { currency, daysUntilDue }, status: 'draft', amount: 0, currency, createdAt: now, dueAt: now + daysUntilDue * 86_400 }, idempotencyKey)).id };
  }
  async addInvoiceItem({ idempotencyKey, invoiceId, customerExternalId, amountMinor, description }) {
    const { id: itemId } = await this.#insert('invoice_item', 'ii', customerExternalId, { request: { invoiceId, amountMinor, description } }, idempotencyKey);
    await this.#move(invoiceId, 'status', ['draft'], { amount: amountMinor, description });
    return { id: itemId };
  }
  async finalizeInvoice({ invoiceId }) {
    if (await this.#move(invoiceId, 'status', ['draft'], { status: 'open' })) await this.#invoiceEvent(invoiceId, 'invoice.finalized');
    return { url: this.publicOrigin + '/simulator/invoice?id=' + invoiceId };
  }
  async retrieveInvoice(invoiceId) {
    const { customer_id: customerId, state } = await this.get('invoice', invoiceId), at = new Date((state.createdAt ?? seconds()) * 1000).toISOString();
    return { gateway: 'stripe', externalEventId: 'retrieve:' + invoiceId, action: 'invoice.retrieved', occurredAt: new Date().toISOString(), invoiceId, customerId, status: state.status, amountDueMinor: state.amount, amountPaidMinor: state.status === 'paid' ? state.amount : 0, currency: state.currency, issuedAt: at };
  }
  async payInvoice(invoiceId) {
    const invoice = await this.#move(invoiceId, 'status', ['open'], { status: 'paid' });
    if (!invoice) throw new SimulatorError('invoice is not open');
    const { amount, currency } = invoice.state, payment = await this.#insert('payment', 'pi', invoice.customer_id, { request: {}, status: 'succeeded', amount, currency, refunded: 0 }, 'invoice-payment:' + invoiceId);
    return { delivered: [
      await this.#emit(payment.id, 'payment_intent.succeeded', { id: payment.id, customer: invoice.customer_id, status: 'succeeded', amount, amount_received: amount, currency: currency.toLowerCase() }),
      await this.#invoiceEvent(invoiceId, 'invoice.paid'),
    ] };
  }
  async portal(portalId) {
    const portal = await this.get('portal', portalId);
    if (portal.state.expiresAt <= Date.now()) throw new SimulatorError('portal session expired');
    const { rows } = await this.pool.query("SELECT id,state->>'status' AS status FROM app_sim_object WHERE customer_id=$1 AND kind='subscription' ORDER BY created_at DESC", [portal.customer_id]);
    return { returnUrl: portal.state.returnUrl, subscriptions: rows };
  }
  async cancelSubscription(portalId, subscriptionId, { deliver = true } = {}) {
    const { subscriptions } = await this.portal(portalId);
    if (!subscriptions.some(x => x.id === subscriptionId)) throw new SimulatorError('unknown subscription');
    if (!await this.#move(subscriptionId, 'status', ['active', 'past_due'], { status: 'canceled' })) throw new SimulatorError('subscription is not active');
    return { delivered: deliver ? [await this.#subscriptionEvent(subscriptionId)] : [] };
  }
}
const canonical = value => JSON.stringify(value && typeof value === 'object' ? Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1) : value);
