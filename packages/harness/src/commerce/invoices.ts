import { createHash } from 'node:crypto';
import type { PaymentInboxScope } from './postgres-inbox.js';
import { lockTenantPurchases } from './checkout.js';
import { GatewayError } from './http.js';
import { requireIdentifier, safeInteger, withTransaction, type SqlPool, type SqlTransaction } from '../core/transaction.js';

export type InvoiceStatus = 'draft' | 'open' | 'paid' | 'uncollectible' | 'void';
/** Verified provider view of an invoice. It never moves money: payments reach the ledger through payment events. */
export interface InvoiceEvent {
  gateway: 'stripe'; externalEventId: string; action: string; occurredAt: string; invoiceId: string; customerId: string;
  subscriptionId?: string; number?: string; status: InvoiceStatus; amountDueMinor: number; amountPaidMinor: number; currency: string;
  hostedUrl?: string; dueAt?: string; issuedAt: string;
}
export interface Invoice {
  invoiceId: string; subscriptionId: string | null; number: string | null; status: InvoiceStatus; amountDueMinor: number; amountPaidMinor: number;
  currency: string; hostedUrl: string | null; dueAt: string | null; issuedAt: string; paymentFailedAt: string | null;
}
const scoped = 'product_id=$1 AND gateway=$2 AND provider_account_id=$3 AND environment=$4';
const parameters = (scope: PaymentInboxScope): unknown[] =>
  [requireIdentifier(scope.productId, 'product id'), scope.gateway, requireIdentifier(scope.providerAccountId, 'provider account'), scope.environment];
// Paid and void are final. The provider may still collect an uncollectible invoice.
const rank = "CASE %s WHEN 'draft' THEN 0 WHEN 'open' THEN 1 WHEN 'uncollectible' THEN 2 ELSE 3 END";
const rankOf = (expression: string) => rank.replace('%s', expression);
const instant = (value: unknown): string | null => value === null || value === undefined ? null : new Date(value as string | Date).toISOString();

export async function applyInvoiceEvent(tx: SqlTransaction, scope: PaymentInboxScope, tenantId: string, event: InvoiceEvent): Promise<{ applied: boolean }> {
  if (event.gateway !== scope.gateway) throw new Error('invoice provider mismatch');
  if (!/^[A-Z]{3}$/.test(event.currency) || ![event.amountDueMinor, event.amountPaidMinor].every(x => Number.isSafeInteger(x) && x >= 0)) throw new Error('invalid invoice amount');
  // Loopback is accepted for local simulators only.
  if (event.hostedUrl !== undefined && !/^(https:\/\/|http:\/\/127\.0\.0\.1[:/])/.test(event.hostedUrl)) throw new Error('invalid invoice url');
  const failed = event.action === 'invoice.payment_failed';
  const { rows } = await tx.query(`INSERT INTO product_invoice_v1 AS i (product_id,gateway,provider_account_id,environment,invoice_id,tenant_id,subscription_id,number,status,
      amount_due_minor,amount_paid_minor,currency,hosted_url,due_at,issued_at,payment_failed_at,last_event_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,CASE WHEN $17::boolean AND $9::text='open' THEN $16::timestamptz END,$16)
    ON CONFLICT (product_id,gateway,provider_account_id,environment,invoice_id) DO UPDATE SET
      subscription_id=COALESCE(EXCLUDED.subscription_id,i.subscription_id),number=COALESCE(EXCLUDED.number,i.number),status=EXCLUDED.status,
      amount_due_minor=EXCLUDED.amount_due_minor,amount_paid_minor=EXCLUDED.amount_paid_minor,hosted_url=COALESCE(EXCLUDED.hosted_url,i.hosted_url),
      due_at=COALESCE(EXCLUDED.due_at,i.due_at),last_event_at=EXCLUDED.last_event_at,
      payment_failed_at=CASE WHEN EXCLUDED.status='open' THEN COALESCE(EXCLUDED.payment_failed_at,i.payment_failed_at) END
    WHERE i.tenant_id=EXCLUDED.tenant_id AND i.currency=EXCLUDED.currency
      AND (${rankOf('EXCLUDED.status')}>${rankOf('i.status')} OR (EXCLUDED.status=i.status AND EXCLUDED.last_event_at>=i.last_event_at))
    RETURNING invoice_id`,
  [...parameters(scope), requireIdentifier(event.invoiceId, 'invoice id'), requireIdentifier(tenantId, 'tenant id'), event.subscriptionId ?? null, event.number ?? null, event.status,
    event.amountDueMinor, event.amountPaidMinor, event.currency, event.hostedUrl ?? null, event.dueAt ?? null, event.issuedAt, event.occurredAt, failed]);
  if (rows.length) return { applied: true };
  const current = (await tx.query(`SELECT tenant_id,currency FROM product_invoice_v1 WHERE ${scoped} AND invoice_id=$5`, [...parameters(scope), event.invoiceId])).rows[0];
  if (current?.tenant_id !== tenantId || current.currency !== event.currency) throw new Error('invoice identity collision');
  // A failure older than the last event of an open invoice is still worth showing.
  if (failed) await tx.query(`UPDATE product_invoice_v1 SET payment_failed_at=$6 WHERE ${scoped} AND invoice_id=$5 AND status='open' AND (payment_failed_at IS NULL OR payment_failed_at<$6)`, [...parameters(scope), event.invoiceId, event.occurredAt]);
  return { applied: false };
}

/** Newest first. Drafts are internal to the seller and are left out. Pass the last item to get the next page. */
export async function listInvoices(tx: SqlTransaction, scope: PaymentInboxScope, tenantId: string, page: { limit?: number; after?: { issuedAt: string; invoiceId: string } } = {}): Promise<Invoice[]> {
  const { limit = 50, after } = page;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error('invalid invoice page');
  const { rows } = await tx.query(`SELECT * FROM product_invoice_v1 WHERE ${scoped} AND tenant_id=$5 AND status<>'draft'
    AND ($7::timestamptz IS NULL OR (issued_at,invoice_id)<($7::timestamptz,$8::text)) ORDER BY issued_at DESC,invoice_id DESC LIMIT $6`,
  [...parameters(scope), requireIdentifier(tenantId, 'tenant id'), limit, after?.issuedAt ?? null, after?.invoiceId ?? null]);
  return rows.map(x => ({
    invoiceId: x.invoice_id as string, subscriptionId: x.subscription_id as string | null, number: x.number as string | null, status: x.status as InvoiceStatus,
    amountDueMinor: safeInteger(x.amount_due_minor), amountPaidMinor: safeInteger(x.amount_paid_minor), currency: x.currency as string, hostedUrl: x.hosted_url as string | null,
    dueAt: instant(x.due_at), issuedAt: instant(x.issued_at)!, paymentFailedAt: instant(x.payment_failed_at),
  }));
}

/** Provider side of a business invoice. Every step must be idempotent for the same key. */
export interface InvoiceProvider {
  createInvoice(input: { idempotencyKey: string; customerExternalId: string; currency: string; daysUntilDue: number }): Promise<{ id: string }>;
  addInvoiceItem(input: { idempotencyKey: string; invoiceId: string; customerExternalId: string; amountMinor: number; currency: string; description: string }): Promise<{ id: string }>;
  finalizeInvoice(input: { idempotencyKey: string; invoiceId: string }): Promise<{ url: string | null }>;
}
export interface InvoiceRequest { requestId: string; tenantId: string; customerExternalId: string; amountMinor: number; currency: 'BRL' | 'USD' | 'EUR'; description: string; daysUntilDue: number }
export class InvoiceRejected extends Error { constructor() { super('the provider refused this invoice request'); } }
export class InvoiceReviewRequired extends Error { constructor() { super('invoice step has an unknown outcome; check the provider before repeating'); } }

/**
 * Issues one invoice per request, resuming from the last recorded step. Taxes are not calculated.
 * The provider forgets idempotency keys after 24 hours, so an unanswered step older than 23 hours is never repeated.
 * `authorize` runs once, under the tenant's purchase lock, before the request is recorded; throw there for a closed account.
 */
export async function issueInvoice(pool: SqlPool, scope: PaymentInboxScope, provider: InvoiceProvider, input: InvoiceRequest, authorize?: (tx: SqlTransaction) => Promise<void>): Promise<{ invoiceId: string }> {
  const { requestId, tenantId, ...request } = input, key = [...parameters(scope), requireIdentifier(requestId, 'invoice request')];
  requireIdentifier(tenantId, 'tenant id'); requireIdentifier(request.customerExternalId, 'customer id');
  if (!Number.isSafeInteger(request.amountMinor) || request.amountMinor <= 0 || !['BRL', 'USD', 'EUR'].includes(request.currency)) throw new Error('invalid invoice amount');
  if (!request.description.trim() || request.description.length > 500 || !Number.isInteger(request.daysUntilDue) || request.daysUntilDue < 1 || request.daysUntilDue > 365) throw new Error('invalid invoice request');
  const load = () => withTransaction(pool, async tx => (await tx.query(`SELECT *,request=$6::jsonb AS same,step_started_at<=clock_timestamp()-interval '23 hours' AS ambiguous
    FROM product_invoice_request_v1 WHERE ${scoped} AND request_id=$5`, [...key, JSON.stringify(request)])).rows[0]);
  await withTransaction(pool, async tx => {
    await lockTenantPurchases(tx, scope, tenantId);
    await authorize?.(tx);
    await tx.query(`INSERT INTO product_invoice_request_v1 (product_id,gateway,provider_account_id,environment,request_id,tenant_id,request)
      VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb) ON CONFLICT DO NOTHING`, [...key, tenantId, JSON.stringify(request)]);
  });
  const stepKey = (step: string) => `invoice:${step}:` + createHash('sha256').update(JSON.stringify(key)).digest('hex');
  const save = (assignment: string, values: unknown[]) => withTransaction(pool, tx => tx.query(`UPDATE product_invoice_request_v1 SET ${assignment},step_started_at=clock_timestamp() WHERE ${scoped} AND request_id=$5`, [...key, ...values]));

  const step = <T>(work: Promise<T>): Promise<T> => work.catch(async error => {
    if (!(error instanceof GatewayError) || !error.definitive) throw error;
    await withTransaction(pool, tx => rejectInvoiceRequest(tx, scope, requestId));
    throw new InvoiceRejected();
  });

  for (;;) {
    const row = await load();
    if (!row || row.tenant_id !== tenantId || row.same !== true) throw new Error('invoice request identity collision');
    if (row.finalized) return { invoiceId: row.invoice_id as string };
    if (row.rejected_at !== null) throw new InvoiceRejected();
    if (row.ambiguous) throw new InvoiceReviewRequired();
    if (row.invoice_id === null) {
      const { id } = await step(provider.createInvoice({ idempotencyKey: stepKey('create'), customerExternalId: request.customerExternalId, currency: request.currency, daysUntilDue: request.daysUntilDue }));
      await save('invoice_id=$6', [requireIdentifier(id, 'invoice id')]);
    } else if (row.item_id === null) {
      const { id } = await step(provider.addInvoiceItem({ idempotencyKey: stepKey('item'), invoiceId: row.invoice_id as string, customerExternalId: request.customerExternalId, amountMinor: request.amountMinor, currency: request.currency, description: request.description }));
      await save('item_id=$6', [requireIdentifier(id, 'invoice item id')]);
    } else {
      const { url } = await step(provider.finalizeInvoice({ idempotencyKey: stepKey('finalize'), invoiceId: row.invoice_id as string }));
      const issuedAt = new Date(row.created_at as string | Date);
      // Visible even if the webhook is lost. Dated at the request, so any real event replaces it.
      await withTransaction(pool, tx => applyInvoiceEvent(tx, scope, tenantId, {
        gateway: 'stripe', externalEventId: 'issued:' + requestId, action: 'invoice.issued', occurredAt: issuedAt.toISOString(), issuedAt: issuedAt.toISOString(), invoiceId: row.invoice_id as string,
        customerId: request.customerExternalId, status: 'open', amountDueMinor: request.amountMinor, amountPaidMinor: 0, currency: request.currency,
        dueAt: new Date(issuedAt.getTime() + request.daysUntilDue * 86_400_000).toISOString(), ...(url === null ? {} : { hostedUrl: url }),
      }));
      await save('finalized=true', []);
    }
  }
}

/** Ends a request that will not produce an invoice. For an ambiguous one, call it only after checking the provider. */
export async function rejectInvoiceRequest(tx: SqlTransaction, scope: PaymentInboxScope, requestId: string): Promise<boolean> {
  return (await tx.query(`UPDATE product_invoice_request_v1 SET rejected_at=COALESCE(rejected_at,clock_timestamp()) WHERE ${scoped} AND request_id=$5 AND NOT finalized RETURNING request_id`,
    [...parameters(scope), requireIdentifier(requestId, 'invoice request')])).rows.length > 0;
}

/** Checks unsettled invoices without news for `intervalSeconds`, at most once per interval each. */
export async function reconcileInvoices(pool: SqlPool, scope: PaymentInboxScope, provider: { retrieveInvoice(id: string): Promise<InvoiceEvent> }, options: { limit?: number; intervalSeconds?: number } = {}): Promise<{ checked: number; failed: number }> {
  const { limit = 5, intervalSeconds = 86_400 } = options;
  if (!Number.isInteger(limit) || limit < 1 || limit > 500 || !Number.isInteger(intervalSeconds) || intervalSeconds < 1) throw new Error('invalid invoice reconciliation policy');
  const { rows } = await withTransaction(pool, tx => tx.query(`WITH due AS MATERIALIZED (SELECT invoice_id FROM product_invoice_v1
      WHERE ${scoped} AND status IN ('draft','open','uncollectible') AND last_event_at<statement_timestamp()-($6::integer*interval '1 second')
        AND (next_check_at IS NULL OR next_check_at<=statement_timestamp()) ORDER BY last_event_at LIMIT $5 FOR UPDATE SKIP LOCKED)
    UPDATE product_invoice_v1 i SET next_check_at=clock_timestamp()+($6::integer*interval '1 second') FROM due
    WHERE i.product_id=$1 AND i.gateway=$2 AND i.provider_account_id=$3 AND i.environment=$4 AND i.invoice_id=due.invoice_id RETURNING i.invoice_id,i.tenant_id`, [...parameters(scope), limit, intervalSeconds]));
  let failed = 0;
  for (const row of rows) {
    try {
      const event = await provider.retrieveInvoice(row.invoice_id as string);
      if (event.invoiceId !== row.invoice_id) throw new Error('provider returned a different invoice');
      await withTransaction(pool, tx => applyInvoiceEvent(tx, scope, row.tenant_id as string, event));
    } catch { failed++; }
  }
  return { checked: rows.length, failed };
}
