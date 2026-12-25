import type { WebhookInput } from './gateway.js';
import type { CheckoutEvent } from './checkout-event.js';
import { validateCheckoutEventWire, toCheckoutEventWire } from './checkout-event.js';
import { formBody, gatewayFetch } from './http.js';
import type { StripeAdapter } from './stripe.js';

/** Current when the checkout calls were written (documentation read on 2026-12-24). Not yet proven against a sandbox. */
export const STRIPE_API_VERSION = '2026-12-16.endive';
const api = 'https://api.stripe.com/v1/';

export interface CheckoutSessionRequest {
  idempotencyKey: string; intentId: string; mode: 'payment' | 'subscription'; priceId: string; quantity: number;
  customerExternalId: string; successUrl: string; cancelUrl: string; expiresAt: string;
}

/** Return URLs are redirects chosen by the caller, so only configured origins are accepted. */
export function assertReturnUrl(url: string, allowedOrigins: readonly string[]): string {
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error('invalid return url'); }
  if (parsed.username || parsed.password || !allowedOrigins.includes(parsed.origin)) throw new Error('return url origin is not allowed');
  return url;
}

/** Hosted checkout and portal. Shares webhook verification with the payment adapter. */
export class StripeCheckout {
  constructor(private readonly secretKey: string, private readonly adapter: Pick<StripeAdapter, 'verifyWebhook'>, private readonly apiVersion: string = STRIPE_API_VERSION) {}

  private headers(idempotencyKey?: string): Record<string, string> {
    if (idempotencyKey !== undefined && (!idempotencyKey.trim() || idempotencyKey.length > 255)) throw new Error('invalid stripe idempotency key');
    return { authorization: 'Bearer ' + this.secretKey, 'content-type': 'application/x-www-form-urlencoded', 'Stripe-Version': this.apiVersion, ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) };
  }

  /** `reference` is the internal tenant id. Personal data is collected by the provider page, not sent from here. */
  async createCustomer(input: { idempotencyKey: string; reference: string }): Promise<{ id: string }> {
    const customer = await gatewayFetch<{ id?: unknown }>(api + 'customers', { method: 'POST', headers: this.headers(input.idempotencyKey), body: formBody({ 'metadata[tenant_id]': input.reference }) });
    if (typeof customer.id !== 'string') throw new Error('provider returned no customer');
    return { id: customer.id };
  }
  /** Payment methods are left out so the provider chooses them for the customer. */
  async createSession(request: CheckoutSessionRequest): Promise<{ id: string; url: string }> {
    if (request.intentId.length > 200) throw new Error('intent id exceeds the provider reference limit');
    const body = formBody({
      mode: request.mode, customer: request.customerExternalId, client_reference_id: request.intentId,
      'line_items[0][price]': request.priceId, 'line_items[0][quantity]': request.quantity,
      success_url: request.successUrl, cancel_url: request.cancelUrl, expires_at: Math.floor(Date.parse(request.expiresAt) / 1000),
    });
    const session = await gatewayFetch<{ id?: unknown; url?: unknown }>(api + 'checkout/sessions', { method: 'POST', headers: this.headers(request.idempotencyKey), body });
    if (typeof session.id !== 'string' || typeof session.url !== 'string') throw new Error('provider returned no usable checkout session');
    return { id: session.id, url: session.url };
  }
  /** Current provider view, for sessions whose webhook never arrived. */
  async retrieveSession(sessionId: string): Promise<CheckoutEvent> {
    const occurredAt = new Date().toISOString();
    const session = await gatewayFetch<Record<string, unknown>>(api + 'checkout/sessions/' + encodeURIComponent(sessionId), { headers: this.headers() });
    if (session.id !== sessionId) throw new Error('provider returned a different checkout session');
    return checkoutEvent(session, 'retrieve:' + sessionId, 'checkout.session.retrieved', occurredAt);
  }
  /** Ends an open session so the customer can choose something else. Fails if it was already completed. */
  async expireSession(sessionId: string): Promise<CheckoutEvent> {
    const occurredAt = new Date().toISOString();
    const session = await gatewayFetch<Record<string, unknown>>(api + 'checkout/sessions/' + encodeURIComponent(sessionId) + '/expire', { method: 'POST', headers: this.headers() });
    return checkoutEvent(session, 'expire:' + sessionId, 'checkout.session.expired', occurredAt);
  }
  /** Authenticate the customer first. Plan changes in the portal would diverge from the purchased plan, so they must be off. */
  async createPortalSession(input: { customerExternalId: string; returnUrl: string; configurationId: string }): Promise<{ url: string }> {
    const configuration = await gatewayFetch<{ active?: unknown; features?: { subscription_update?: { enabled?: unknown } } }>(api + 'billing_portal/configurations/' + encodeURIComponent(input.configurationId), { headers: this.headers() });
    if (configuration.active !== true || configuration.features?.subscription_update?.enabled !== false) throw new Error('portal configuration must be active and forbid plan changes');
    const session = await gatewayFetch<{ url?: unknown }>(api + 'billing_portal/sessions', { method: 'POST', headers: this.headers(), body: formBody({ customer: input.customerExternalId, return_url: input.returnUrl, configuration: input.configurationId }) });
    if (typeof session.url !== 'string') throw new Error('provider returned no portal url');
    return { url: session.url };
  }
  /** Returns null for events that are not about a checkout this product started. */
  async normalize(input: WebhookInput): Promise<CheckoutEvent | null> {
    if (!await this.adapter.verifyWebhook(input)) throw new Error('invalid stripe webhook signature or delivery timestamp');
    const event = JSON.parse(input.rawBody) as { id: string; type: string; created: number; data?: { object?: Record<string, unknown> } };
    if (!['checkout.session.completed', 'checkout.session.expired', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed'].includes(event.type)) return null;
    const session = event.data?.object ?? {};
    if (typeof session.client_reference_id !== 'string') return null;
    return checkoutEvent(session, event.id, event.type, new Date(event.created * 1000).toISOString());
  }
}

function checkoutEvent(session: Record<string, unknown>, externalEventId: string, action: string, occurredAt: string): CheckoutEvent {
  const resource = session.mode === 'subscription' ? session.subscription : session.payment_intent;
  const event = {
    gateway: 'stripe', externalEventId, sessionId: session.id, intentId: session.client_reference_id, customerId: session.customer,
    mode: session.mode, status: session.status,
    // The provider treats everything except "unpaid" as ready to fulfil.
    paymentStatus: action === 'checkout.session.async_payment_failed' ? 'failed' : session.payment_status === 'paid' || session.payment_status === 'no_payment_required' ? 'paid' : 'unpaid',
    ...(typeof resource === 'string' ? { resourceId: resource } : {}), action, occurredAt,
  } as CheckoutEvent;
  validateCheckoutEventWire(toCheckoutEventWire(event));
  return event;
}
