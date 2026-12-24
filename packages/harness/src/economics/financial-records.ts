import type { PaymentInboxScope } from '../commerce/postgres-inbox.js';
import type { NormalizedPaymentEvent, ProviderState } from '../commerce/types.js';
import { requireIdentifier, safeInteger, type SqlTransaction } from '../core/transaction.js';
import { validateLedgerEntry } from './ledger.js';

type Status = NormalizedPaymentEvent['status'];
type Kind = 'payment' | 'refund' | 'refund_reversal' | 'dispute' | 'dispute_reversal';
export type StateOutcome = 'applied' | 'unchanged' | 'stale' | 'conflict' | 'ignored';
export interface PaymentEffects {
  state: StateOutcome;
  /** True whenever the stored status moved, including a tie resolved to the restrictive status. */
  statusChanged: boolean;
  posted: { kind: Kind; amountMinor: number } | null;
}
export interface PaymentSnapshot {
  type: 'payment' | 'subscription'; tenantId: string; status: Status; observedAt: string;
  /** Payments only: money refunded and not returned, as checked at the provider. The flag clears only when it matches the ledger. */
  refundedMinor?: number;
}
export interface Settlement {
  balanceTransactionId: string; externalResourceId: string; currency: string;
  grossMinor: number; feeMinor: number; taxMinor: number; netMinor: number; availableAt: string;
}
export interface LedgerSummary {
  currency: string; paidMinor: number; refundedMinor: number; disputedMinor: number; confirmedNetMinor: number;
  resources: number; settledResources: number; coverage: 'complete' | 'partial';
  /** null while any payment, refund or dispute lacks a matching settlement in the same currency. */
  feeMinor: number | null; settledNetMinor: number | null; availableNetMinor: number | null;
}

const scoped = 'product_id=$1 AND gateway=$2 AND provider_account_id=$3 AND environment=$4';
const paymentRank: Record<string, number> = { pending: 1, failed: 2, authorized: 3, canceled: 4, paid: 5, refunded: 6 };
// Used only to break same-second ties: the more restrictive status wins until reconciliation.
const restriction: Record<string, number> = { active: 1, past_due: 2, paused: 3, failed: 4, canceled: 5 };
const statuses = { payment: Object.keys(paymentRank), subscription: ['pending', ...Object.keys(restriction)] };
// Tolerated difference between the local clock of a snapshot and the provider clock of an event.
const clockSkewMs = 300_000;

function parameters(scope: PaymentInboxScope): unknown[] {
  if (!['stripe', 'mercado_pago'].includes(scope.gateway) || !['sandbox', 'staging', 'production'].includes(scope.environment)) throw new Error('invalid payment scope');
  return [requireIdentifier(scope.productId, 'product id'), scope.gateway, requireIdentifier(scope.providerAccountId, 'provider account'), scope.environment];
}
/** Same key as PostgresPaymentInbox.processNext, so reconciliation and event handling exclude each other. */
async function lockResource(tx: SqlTransaction, args: unknown[], resourceId: string): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify([...args, resourceId])]);
}

interface Observation { resourceId: string; type: 'payment' | 'subscription'; tenantId: string; status: Status; at: string; authoritative: boolean; reopen?: boolean; review?: boolean; refundsConfirmed?: boolean; }

async function project(tx: SqlTransaction, args: unknown[], seen: Observation): Promise<{ state: StateOutcome; statusChanged: boolean }> {
  const row = (await tx.query(`SELECT tenant_id,resource_type,status,last_occurred_at,reconciled_at FROM product_payment_state_v1
    WHERE ${scoped} AND external_resource_id=$5 FOR UPDATE`, [...args, seen.resourceId])).rows[0];
  if (row && (row.tenant_id !== seen.tenantId || row.resource_type !== seen.type)) throw new Error('payment resource belongs to another tenant or type');
  if (seen.status === 'unknown') return { state: 'ignored', statusChanged: false };
  if (!statuses[seen.type].includes(seen.status)) throw new Error(`invalid ${seen.type} status`);
  const reconciledAt = seen.authoritative ? 'clock_timestamp()' : 'NULL';
  if (!row) {
    await tx.query(`INSERT INTO product_payment_state_v1
      (product_id,gateway,provider_account_id,environment,external_resource_id,tenant_id,resource_type,status,status_since,last_occurred_at,reconciled_at,needs_reconciliation)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,${reconciledAt},$10)`, [...args, seen.resourceId, seen.tenantId, seen.type, seen.status, seen.at, seen.review === true]);
    return { state: 'applied', statusChanged: true };
  }
  const age = Date.parse(seen.at) - new Date(row.last_occurred_at as string | Date).getTime();
  const same = row.status === seen.status;
  let advance = false, tie = false, review = seen.review === true;
  if (seen.type === 'payment') {
    const reopens = seen.reopen === true && row.status === 'refunded';
    advance = reopens ? age >= 0 : paymentRank[seen.status] > paymentRank[row.status as string];
    // A newer refund may be the one that holds: only the provider can tell.
    if (reopens && age < 0) review = true;
  }
  else if (row.status !== 'canceled' && !same) {
    if (age !== 0) advance = age > 0;
    // The provider never returns to its initial state, so a tie with it has a known order.
    else if (seen.status === 'pending' || row.status === 'pending') advance = row.status === 'pending';
    // A snapshot from the same second may predate the event that produced the current status.
    else if (!seen.authoritative) { tie = true; advance = restriction[seen.status] > restriction[row.status as string]; }
    if (!seen.authoritative && age < 0 && age >= -clockSkewMs && row.reconciled_at !== null) review = true;
  }
  // Payments are flagged over refund amounts, which a status cannot confirm. A same-second snapshot may predate the tie.
  const settles = seen.authoritative && age > 0 && (seen.type === 'subscription' || seen.refundsConfirmed === true);

  await tx.query(`UPDATE product_payment_state_v1 SET
      status=CASE WHEN $6::boolean THEN $7 ELSE status END,
      status_since=CASE WHEN $6::boolean THEN $8::timestamptz ELSE status_since END,
      last_occurred_at=GREATEST(last_occurred_at,$8::timestamptz),
      needs_reconciliation=CASE WHEN $9::boolean THEN false ELSE needs_reconciliation OR $10::boolean END,
      reconciled_at=CASE WHEN $9::boolean THEN clock_timestamp() ELSE reconciled_at END
    WHERE ${scoped} AND external_resource_id=$5`, [...args, seen.resourceId, advance, seen.status, seen.at, settles, tie || review]);
  return { state: tie ? 'conflict' : advance ? 'applied' : same ? 'unchanged' : 'stale', statusChanged: advance };
}

interface Posting { posted: PaymentEffects['posted']; reversalBefore: boolean; reversalAfter: boolean; }

async function post(tx: SqlTransaction, args: unknown[], tenantId: string, event: NormalizedPaymentEvent): Promise<Posting> {
  // The provider action decides money movement. invoice.paid is excluded on purpose:
  // the same money is reported by its payment_intent.
  const kinds: Record<string, Kind> = {
    'payment_intent.succeeded': 'payment', 'charge.refunded': 'refund', 'refund.failed': 'refund_reversal',
    'charge.dispute.funds_withdrawn': 'dispute', 'charge.dispute.funds_reinstated': 'dispute_reversal',
  };
  const kind = Object.hasOwn(kinds, event.action) ? kinds[event.action] : undefined;
  if (!kind) return { posted: null, reversalBefore: false, reversalAfter: false };
  if (event.amountMinor === undefined || !Number.isSafeInteger(event.amountMinor) || event.amountMinor < 0 || !event.currency) throw new Error('ledger movement requires amount and currency');
  const existing = (await tx.query(`SELECT source_event_id,kind,amount_minor,currency,tenant_id,occurred_at FROM product_ledger_entry_v1
    WHERE ${scoped} AND external_resource_id=$5`, [...args, event.externalResourceId])).rows;
  if (existing.some(x => x.tenant_id !== tenantId)) throw new Error('ledger resource belongs to another tenant');
  if (existing.some(x => x.currency !== event.currency)) throw new Error('ledger currency does not match the payment');
  const reversals = existing.filter(x => x.kind === 'refund_reversal').map(x => new Date(x.occurred_at as string | Date).getTime()), at = Date.parse(event.occurredAt);
  const order = { reversalBefore: reversals.some(x => x < at), reversalAfter: reversals.some(x => x >= at) }, nothing = { posted: null, ...order };
  if (existing.some(x => x.source_event_id === event.externalEventId && x.kind === kind)) return nothing;
  let amount = event.amountMinor;
  if (kind === 'payment') {
    const prior = existing.find(x => x.kind === 'payment');
    if (prior) {
      if (safeInteger(prior.amount_minor) !== amount) throw new Error('payment amount conflicts with the ledger');
      return nothing;
    }
  } else if (kind === 'refund') {
    // The provider reports the cumulative refund, so arrival order does not matter.
    amount -= existing.filter(x => x.kind === 'refund').reduce((sum, x) => sum - safeInteger(x.amount_minor), 0);
    if (amount <= 0) return nothing;
  }
  if (amount === 0 && kind !== 'payment') return nothing;
  const signed = kind === 'refund' || kind === 'dispute' ? -amount : amount;
  await tx.query(`INSERT INTO product_ledger_entry_v1
    (product_id,gateway,provider_account_id,environment,source_event_id,kind,tenant_id,external_resource_id,amount_minor,currency,occurred_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
  [...args, event.externalEventId, kind, tenantId, event.externalResourceId, signed, event.currency, event.occurredAt]);
  return { posted: { kind, amountMinor: signed }, ...order };
}

/** Call inside the inbox handler: state, ledger and the processed marker commit together. */
export async function applyPaymentEvent(tx: SqlTransaction, scope: PaymentInboxScope, event: NormalizedPaymentEvent): Promise<PaymentEffects> {
  const args = parameters(scope), tenantId = requireIdentifier(event.tenantId, 'tenant id');
  if (event.gateway !== scope.gateway) throw new Error('payment provider mismatch');
  await lockResource(tx, args, event.externalResourceId);
  const { posted, reversalBefore, reversalAfter } = await post(tx, args, tenantId, event), refund = event.action === 'charge.refunded';
  const { state, statusChanged } = await project(tx, args, {
    resourceId: event.externalResourceId, type: event.type, tenantId, at: event.occurredAt, authoritative: false,
    // A refund already undone by a later failure must not mark the payment as refunded.
    status: refund && reversalAfter ? 'paid' : event.status,
    reopen: event.action === 'refund.failed',
    // Whether the provider's cumulative amount still includes the failed refund is undocumented.
    review: refund && reversalBefore,
  });
  return { state, statusChanged, posted };
}

/** Applies a provider snapshot fetched outside the transaction. Payments still never regress.
 * Snapshot time is truncated to the second, the resolution of provider events, so a later event in that second is a tie. */
export async function reconcilePaymentState(tx: SqlTransaction, scope: PaymentInboxScope, resourceId: string, snapshot: PaymentSnapshot): Promise<StateOutcome> {
  const args = parameters(scope);
  if (!Number.isFinite(Date.parse(snapshot.observedAt))) throw new Error('invalid snapshot time');
  await lockResource(tx, args, requireIdentifier(resourceId, 'resource id'));
  const at = new Date(Math.floor(Date.parse(snapshot.observedAt) / 1000) * 1000).toISOString();
  let refundsConfirmed = false;
  if (snapshot.type === 'payment' && snapshot.refundedMinor !== undefined) {
    const { rows: [row] } = await tx.query(`SELECT COALESCE(-SUM(amount_minor),0) AS refunded FROM product_ledger_entry_v1
      WHERE ${scoped} AND external_resource_id=$5 AND kind IN ('refund','refund_reversal')`, [...args, resourceId]);
    refundsConfirmed = safeInteger(row.refunded) === snapshot.refundedMinor;
  }
  return (await project(tx, args, { resourceId, type: snapshot.type, tenantId: requireIdentifier(snapshot.tenantId, 'tenant id'), status: snapshot.status, at, authoritative: true, refundsConfirmed })).state;
}

/**
 * Applies everything a provider snapshot proves: the payment and refunds missing from the ledger, then the state. For resources
 * whose events never arrived. Safe to repeat and to mix with late events. Refunds stay untouched after a failed refund.
 */
export async function applyProviderState(tx: SqlTransaction, scope: PaymentInboxScope, resource: { resourceId: string; type: 'payment' | 'subscription'; tenantId: string }, state: ProviderState): Promise<StateOutcome> {
  const args = parameters(scope), { resourceId, type } = resource, tenantId = requireIdentifier(resource.tenantId, 'tenant id');
  await lockResource(tx, args, requireIdentifier(resourceId, 'resource id'));
  let status = state.status;
  if (type === 'payment' && status === 'paid') {
    if (state.amountMinor === undefined || state.currency === undefined) throw new Error('payment snapshot requires amount and currency');
    const event = { idempotencyKey: 'snapshot:' + resourceId, gateway: scope.gateway, externalResourceId: resourceId, type, status, currency: state.currency, occurredAt: state.observedAt } as const;
    await post(tx, args, tenantId, { ...event, externalEventId: 'snapshot:' + resourceId, action: 'payment_intent.succeeded', amountMinor: state.amountMinor });
    if (state.refundedMinor) {
      const reversed = (await tx.query(`SELECT 1 FROM product_ledger_entry_v1 WHERE ${scoped} AND external_resource_id=$5 AND kind='refund_reversal' LIMIT 1`, [...args, resourceId])).rows.length > 0;
      if (!reversed) await post(tx, args, tenantId, { ...event, externalEventId: `snapshot:${resourceId}:${state.refundedMinor}`, action: 'charge.refunded', amountMinor: state.refundedMinor });
      if (state.refundedMinor >= state.amountMinor) status = 'refunded';
    }
  }
  return reconcilePaymentState(tx, scope, resourceId, { type, tenantId, status, observedAt: state.observedAt, ...(state.refundedMinor === undefined ? {} : { refundedMinor: state.refundedMinor }) });
}

export interface PendingReconciliation { resourceId: string; type: 'payment' | 'subscription'; tenantId: string; lastOccurredAt: string; }
/** Pass the last item as `after` to continue; resources that stay pending would otherwise fill every page. */
export async function listPendingReconciliation(tx: SqlTransaction, scope: PaymentInboxScope, options: { limit?: number; after?: PendingReconciliation } = {}): Promise<PendingReconciliation[]> {
  const { limit = 50, after } = options;
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error('invalid reconciliation limit');
  const { rows } = await tx.query(`SELECT external_resource_id,resource_type,tenant_id,last_occurred_at FROM product_payment_state_v1
    WHERE ${scoped} AND needs_reconciliation AND ($6::timestamptz IS NULL OR (last_occurred_at,external_resource_id)>($6::timestamptz,$7::text))
    ORDER BY last_occurred_at,external_resource_id LIMIT $5`, [...parameters(scope), limit, after?.lastOccurredAt ?? null, after?.resourceId ?? null]);
  return rows.map(x => ({ resourceId: x.external_resource_id as string, type: x.resource_type as 'payment' | 'subscription', tenantId: x.tenant_id as string, lastOccurredAt: new Date(x.last_occurred_at as string | Date).toISOString() }));
}

/** Records a provider balance transaction. Repeating it is safe; changing it is an error. */
export async function recordSettlement(tx: SqlTransaction, scope: PaymentInboxScope, value: Settlement): Promise<'recorded' | 'duplicate'> {
  const args = parameters(scope), amounts = [value.grossMinor, value.feeMinor, value.taxMinor, value.netMinor];
  if (!amounts.every(Number.isSafeInteger) || !/^[A-Z]{3}$/.test(value.currency)) throw new Error('invalid settlement amounts');
  const availableAt = new Date(value.availableAt).toISOString();
  validateLedgerEntry({ id: value.balanceTransactionId, accountId: scope.providerAccountId, gateway: scope.gateway, currency: value.currency, grossMinor: value.grossMinor, feeMinor: value.feeMinor, taxMinor: value.taxMinor, netMinor: value.netMinor, occurredAt: availableAt });
  requireIdentifier(value.balanceTransactionId, 'balance transaction'); requireIdentifier(value.externalResourceId, 'resource id');
  const inserted = await tx.query(`INSERT INTO product_ledger_settlement_v1
    (product_id,gateway,provider_account_id,environment,balance_transaction_id,external_resource_id,currency,gross_minor,fee_minor,tax_minor,net_minor,available_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING RETURNING balance_transaction_id`,
  [...args, value.balanceTransactionId, value.externalResourceId, value.currency, ...amounts, availableAt]);
  if (inserted.rows.length) return 'recorded';
  const prior = (await tx.query(`SELECT external_resource_id,currency,gross_minor,fee_minor,tax_minor,net_minor,available_at FROM product_ledger_settlement_v1
    WHERE ${scoped} AND balance_transaction_id=$5`, [...args, value.balanceTransactionId])).rows[0];
  const stored = prior && [prior.external_resource_id, prior.currency, ...[prior.gross_minor, prior.fee_minor, prior.tax_minor, prior.net_minor].map(safeInteger), new Date(prior.available_at as string | Date).toISOString()];
  if (JSON.stringify(stored) !== JSON.stringify([value.externalResourceId, value.currency, ...amounts, availableAt])) throw new Error('settlement identity collision');
  return 'duplicate';
}

/** Per-currency totals. Unknown settlement data is null, never zero; currencies are never added together. */
export async function ledgerSummary(tx: SqlTransaction, scope: PaymentInboxScope, tenantId?: string): Promise<LedgerSummary[]> {
  const args = [...parameters(scope), tenantId === undefined ? null : requireIdentifier(tenantId, 'tenant id')];
  const { rows } = await tx.query(`WITH entries AS (
      SELECT * FROM product_ledger_entry_v1 WHERE ${scoped} AND ($5::text IS NULL OR tenant_id=$5)
    ), settled AS (
      SELECT s.external_resource_id,s.currency,
        COALESCE(SUM(s.gross_minor) FILTER (WHERE s.gross_minor>0),0) AS money_in,COALESCE(SUM(s.gross_minor) FILTER (WHERE s.gross_minor<0),0) AS money_out,SUM(s.fee_minor) AS fee,SUM(s.net_minor) AS net,
        COALESCE(SUM(s.net_minor) FILTER (WHERE s.available_at<=clock_timestamp()),0) AS available
      FROM product_ledger_settlement_v1 s WHERE ${scoped}
        AND EXISTS (SELECT 1 FROM entries e WHERE e.external_resource_id=s.external_resource_id AND e.currency=s.currency)
      GROUP BY s.external_resource_id,s.currency
    ), resources AS (
      SELECT e.currency,COUNT(*) AS total,COUNT(*) FILTER (WHERE s.money_in=e.money_in AND s.money_out=e.money_out) AS matched
      FROM (SELECT external_resource_id,currency,COALESCE(SUM(amount_minor) FILTER (WHERE amount_minor>0),0) AS money_in,
        COALESCE(SUM(amount_minor) FILTER (WHERE amount_minor<0),0) AS money_out FROM entries GROUP BY 1,2) e
      LEFT JOIN settled s ON s.external_resource_id=e.external_resource_id AND s.currency=e.currency
      GROUP BY e.currency
    ), money AS (
      SELECT currency,
        COALESCE(SUM(amount_minor) FILTER (WHERE kind='payment'),0) AS paid,
        COALESCE(-SUM(amount_minor) FILTER (WHERE kind IN ('refund','refund_reversal')),0) AS refunded,
        COALESCE(-SUM(amount_minor) FILTER (WHERE kind IN ('dispute','dispute_reversal')),0) AS disputed,
        SUM(amount_minor) AS net
      FROM entries GROUP BY currency
    ) SELECT m.*,r.total,r.matched,(SELECT SUM(fee) FROM settled s WHERE s.currency=m.currency) AS fee,
        (SELECT SUM(net) FROM settled s WHERE s.currency=m.currency) AS settled_net,
        (SELECT SUM(available) FROM settled s WHERE s.currency=m.currency) AS available
      FROM money m JOIN resources r ON r.currency=m.currency ORDER BY m.currency`, args);
  return rows.map(x => {
    const resources = safeInteger(x.total), settledResources = safeInteger(x.matched);
    const complete = resources === settledResources;
    const known = (value: unknown) => complete && value !== null ? safeInteger(value) : null;
    return {
      currency: x.currency as string, paidMinor: safeInteger(x.paid), refundedMinor: safeInteger(x.refunded), disputedMinor: safeInteger(x.disputed),
      confirmedNetMinor: safeInteger(x.net), resources, settledResources, coverage: complete ? 'complete' : 'partial',
      feeMinor: known(x.fee), settledNetMinor: known(x.settled_net), availableNetMinor: known(x.available),
    };
  });
}
