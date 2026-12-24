import type { WebhookInput } from './gateway.js';
import type { InvoiceEvent, InvoiceProvider, InvoiceStatus } from './invoices.js';
import { formBody, gatewayFetch } from './http.js';
import { STRIPE_API_VERSION } from './stripe-checkout.js';
import type { StripeAdapter } from './stripe.js';

const api = 'https://api.stripe.com/v1/';
const actions = new Set(['invoice.created', 'invoice.finalized', 'invoice.updated', 'invoice.paid', 'invoice.payment_failed', 'invoice.voided', 'invoice.marked_uncollectible', 'invoice.deleted']);

export class StripeInvoices implements InvoiceProvider {
  constructor(private readonly secretKey: string, private readonly adapter: Pick<StripeAdapter, 'verifyWebhook'>, private readonly apiVersion: string = STRIPE_API_VERSION) {}
  private post<T>(path: string, idempotencyKey: string, values: Record<string, unknown>): Promise<T> {
    if (!idempotencyKey.trim() || idempotencyKey.length > 255) throw new Error('invalid stripe idempotency key');
    return gatewayFetch<T>(api + path, { method: 'POST', body: formBody(values), headers: { authorization: 'Bearer ' + this.secretKey, 'content-type': 'application/x-www-form-urlencoded', 'Stripe-Version': this.apiVersion, 'Idempotency-Key': idempotencyKey } });
  }
  /** Created without pending items, so an unrelated charge never joins this invoice. */
  createInvoice(input: { idempotencyKey: string; customerExternalId: string; currency: string; daysUntilDue: number }): Promise<{ id: string }> {
    return this.post('invoices', input.idempotencyKey, { customer: input.customerExternalId, currency: input.currency.toLowerCase(), collection_method: 'send_invoice', days_until_due: input.daysUntilDue, auto_advance: false, pending_invoice_items_behavior: 'exclude' });
  }
  addInvoiceItem(input: { idempotencyKey: string; invoiceId: string; customerExternalId: string; amountMinor: number; currency: string; description: string }): Promise<{ id: string }> {
    return this.post('invoiceitems', input.idempotencyKey, { customer: input.customerExternalId, invoice: input.invoiceId, amount: input.amountMinor, currency: input.currency.toLowerCase(), description: input.description });
  }
  async finalizeInvoice(input: { idempotencyKey: string; invoiceId: string }): Promise<{ url: string | null }> {
    const invoice = await this.post<{ hosted_invoice_url?: unknown }>('invoices/' + encodeURIComponent(input.invoiceId) + '/finalize', input.idempotencyKey, { auto_advance: false });
    return { url: typeof invoice.hosted_invoice_url === 'string' ? invoice.hosted_invoice_url : null };
  }
  /** Returns null for events that are not about invoices. */
  async normalize(input: WebhookInput): Promise<InvoiceEvent | null> {
    if (!await this.adapter.verifyWebhook(input)) throw new Error('invalid stripe webhook signature or delivery timestamp');
    const event = JSON.parse(input.rawBody) as { id: string; type: string; created: number; data?: { object?: any } };
    if (!actions.has(event.type)) return null;
    // Only drafts can be deleted; the object still says draft.
    const invoice = event.data?.object ?? {};
    return invoiceEvent(event.type === 'invoice.deleted' ? { ...invoice, status: 'void' } : invoice, event.id, event.type, time(event.created));
  }
  /** Current provider view, for invoices whose events never arrived. */
  async retrieveInvoice(id: string): Promise<InvoiceEvent> {
    const occurredAt = new Date().toISOString();
    return invoiceEvent(await gatewayFetch(api + 'invoices/' + encodeURIComponent(id), { headers: { authorization: 'Bearer ' + this.secretKey, 'Stripe-Version': this.apiVersion } }), 'retrieve:' + id, 'invoice.retrieved', occurredAt);
  }
}

const time = (seconds: number) => new Date(seconds * 1000).toISOString();
function invoiceEvent(x: any, externalEventId: string, action: string, occurredAt: string): InvoiceEvent {
  // Moved under `parent` in API version 2025-03-31; endpoints pinned to older versions still send the first form.
  const subscription = x.parent?.subscription_details?.subscription ?? x.subscription;
  if (typeof x.id !== 'string' || typeof x.customer !== 'string' || !['draft', 'open', 'paid', 'uncollectible', 'void'].includes(x.status) || typeof x.currency !== 'string') throw new Error('invalid stripe invoice event');
  return {
    gateway: 'stripe', externalEventId, action, occurredAt, invoiceId: x.id, customerId: x.customer, status: x.status as InvoiceStatus,
    amountDueMinor: x.amount_due, amountPaidMinor: x.amount_paid, currency: x.currency.toUpperCase(), issuedAt: time(x.created),
    ...(typeof subscription === 'string' ? { subscriptionId: subscription } : {}), ...(typeof x.number === 'string' ? { number: x.number } : {}),
    ...(typeof x.hosted_invoice_url === 'string' ? { hostedUrl: x.hosted_invoice_url } : {}), ...(typeof x.due_date === 'number' ? { dueAt: time(x.due_date) } : {}),
  };
}
