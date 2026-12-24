import type { PaymentInboxScope } from '../commerce/postgres-inbox.js';
import type { NormalizedPaymentEvent } from '../commerce/types.js';
import { requireIdentifier, safeInteger, type SqlTransaction } from '../core/transaction.js';
import { validateLedgerEntry } from './ledger.js';

type Status = NormalizedPaymentEvent['status'];
type Kind = 'payment' | 'refund' | 'dispute' | 'dispute_reversal';
export type StateOutcome = 'applied' | 'unchanged' | 'stale' | 'conflict' | 'ignored';
export interface PaymentEffects { state: StateOutcome; posted: { kind: Kind; amountMinor: number } | null; }
export interface PaymentSnapshot { type: 'payment' | 'subscription'; tenantId: string; status: Status; observedAt: string; }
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
const restriction: Record<string, number> = { active: 1, past_due: 2, pending: 3, paused: 4, failed: 5, canceled: 6 };

function parameters(scope: PaymentInboxScope): unknown[] {
  if (!['stripe', 'mercado_pago'].includes(scope.gateway) || !['sandbox', 'staging', 'production'].includes(scope.environment)) throw new Error('invalid payment scope');
  return [requireIdentifier(scope.productId, 'product id'), scope.gateway, requireIdentifier(scope.providerAccountId, 'provider account'), scope.environment];
}
/** Same key as PostgresPaymentInbox.processNext, so reconciliation and event handling exclude each other. */
async function lockResource(tx: SqlTransaction, args: unknown[], resourceId: string): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify([...args, resourceId])]);
}

interface Observation { resourceId: string; type: 'payment' | 'subscription'; tenantId: string; status: Status; at: string; authoritative: boolean; }

async function project(tx: SqlTransaction, args: unknown[], seen: Observation): Promise<StateOutcome> {
  const row = (await tx.query(`SELECT tenant_id,resource_type,status,last_occurred_at FROM product_payment_state_v1
    WHERE ${scoped} AND external_resource_id=$5 FOR UPDATE`, [...args, seen.resourceId])).rows[0];
  if (row && (row.tenant_id !== seen.tenantId || row.resource_type !== seen.type)) throw new Error('payment resource belongs to another tenant or type');
  if (seen.status === 'unknown') return 'ignored';
  const reconciledAt = seen.authoritative ? 'clock_timestamp()' : 'NULL';
  if (!row) {
    await tx.query(`INSERT INTO product_payment_state_v1
      (product_id,gateway,provider_account_id,environment,external_resource_id,tenant_id,resource_type,status,status_since,last_occurred_at,reconciled_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,${reconciledAt})`, [...args, seen.resourceId, seen.tenantId, seen.type, seen.status, seen.at]);
    return 'applied';
  }
  const age = Date.parse(seen.at) - new Date(row.last_occurred_at as string | Date).getTime();
  const same = row.status === seen.status;
  let advance: boolean, tie = false;
  if (seen.type === 'payment') advance = (paymentRank[seen.status] ?? 0) > (paymentRank[row.status as string] ?? 0);
  else if (row.status === 'canceled') advance = false;
  else if (age !== 0 || same || seen.authoritative) advance = !same && age >= 0;
  else { tie = true; advance = (restriction[seen.status] ?? 0) > (restriction[row.status as string] ?? 0); }

  await tx.query(`UPDATE product_payment_state_v1 SET
      status=CASE WHEN $6::boolean THEN $7 ELSE status END,
      status_since=CASE WHEN $6::boolean THEN $8::timestamptz ELSE status_since END,
      last_occurred_at=GREATEST(last_occurred_at,$8::timestamptz),
      needs_reconciliation=CASE WHEN $9::boolean THEN false ELSE needs_reconciliation OR $10::boolean END,
      reconciled_at=CASE WHEN $9::boolean THEN clock_timestamp() ELSE reconciled_at END
    WHERE ${scoped} AND external_resource_id=$5`, [...args, seen.resourceId, advance, seen.status, seen.at, seen.authoritative && age >= 0, tie]);
  if (tie) return 'conflict';
  return advance ? 'applied' : same ? 'unchanged' : 'stale';
}

async function post(tx: SqlTransaction, args: unknown[], tenantId: string, event: NormalizedPaymentEvent): Promise<PaymentEffects['posted']> {
  // The provider action decides money movement. invoice.paid is excluded on purpose:
  // the same money is reported by its payment_intent.
  const kinds: Record<string, Kind> = {
    'payment_intent.succeeded': 'payment', 'charge.refunded': 'refund',
    'charge.dispute.funds_withdrawn': 'dispute', 'charge.dispute.funds_reinstated': 'dispute_reversal',
  };
  const kind = Object.hasOwn(kinds, event.action) ? kinds[event.action] : undefined;
  if (!kind) return null;
  if (event.amountMinor === undefined || !Number.isSafeInteger(event.amountMinor) || event.amountMinor < 0 || !event.currency) throw new Error('ledger movement requires amount and currency');
  const existing = (await tx.query(`SELECT source_event_id,kind,amount_minor,currency FROM product_ledger_entry_v1
    WHERE ${scoped} AND external_resource_id=$5`, [...args, event.externalResourceId])).rows;
  if (existing.some(x => x.currency !== event.currency)) throw new Error('ledger currency does not match the payment');
  if (existing.some(x => x.source_event_id === event.externalEventId && x.kind === kind)) return null;
  let amount = event.amountMinor;
  if (kind === 'payment') {
    const prior = existing.find(x => x.kind === 'payment');
    if (prior) {
      if (safeInteger(prior.amount_minor) !== amount) throw new Error('payment amount conflicts with the ledger');
      return null;
    }
  } else if (kind === 'refund') {
    // The provider reports the cumulative refund, so arrival order does not matter.
    amount -= existing.filter(x => x.kind === 'refund').reduce((sum, x) => sum - safeInteger(x.amount_minor), 0);
    if (amount <= 0) return null;
  }
  if (amount === 0 && kind !== 'payment') return null;
  const signed = kind === 'refund' || kind === 'dispute' ? -amount : amount;
  await tx.query(`INSERT INTO product_ledger_entry_v1
    (product_id,gateway,provider_account_id,environment,source_event_id,kind,tenant_id,external_resource_id,amount_minor,currency,occurred_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
  [...args, event.externalEventId, kind, tenantId, event.externalResourceId, signed, event.currency, event.occurredAt]);
  return { kind, amountMinor: signed };
}

/** Call inside the inbox handler: state, ledger and the processed marker commit together. */
export async function applyPaymentEvent(tx: SqlTransaction, scope: PaymentInboxScope, event: NormalizedPaymentEvent): Promise<PaymentEffects> {
  const args = parameters(scope), tenantId = requireIdentifier(event.tenantId, 'tenant id');
  if (event.gateway !== scope.gateway) throw new Error('payment provider mismatch');
  await lockResource(tx, args, event.externalResourceId);
  const state = await project(tx, args, { resourceId: event.externalResourceId, type: event.type, tenantId, status: event.status, at: event.occurredAt, authoritative: false });
  return { state, posted: await post(tx, args, tenantId, event) };
}

/** Applies a provider snapshot fetched outside the transaction. Payments still never regress. */
export async function reconcilePaymentState(tx: SqlTransaction, scope: PaymentInboxScope, resourceId: string, snapshot: PaymentSnapshot): Promise<StateOutcome> {
  const args = parameters(scope);
  if (!Number.isFinite(Date.parse(snapshot.observedAt))) throw new Error('invalid snapshot time');
  await lockResource(tx, args, requireIdentifier(resourceId, 'resource id'));
  return project(tx, args, { resourceId, type: snapshot.type, tenantId: requireIdentifier(snapshot.tenantId, 'tenant id'), status: snapshot.status, at: snapshot.observedAt, authoritative: true });
}

export async function listPendingReconciliation(tx: SqlTransaction, scope: PaymentInboxScope, limit = 50): Promise<{ resourceId: string; type: 'payment' | 'subscription'; tenantId: string }[]> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error('invalid reconciliation limit');
  const { rows } = await tx.query(`SELECT external_resource_id,resource_type,tenant_id FROM product_payment_state_v1
    WHERE ${scoped} AND needs_reconciliation ORDER BY last_occurred_at,external_resource_id LIMIT $5`, [...parameters(scope), limit]);
  return rows.map(x => ({ resourceId: x.external_resource_id as string, type: x.resource_type as 'payment' | 'subscription', tenantId: x.tenant_id as string }));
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
      SELECT s.external_resource_id,s.currency,SUM(s.gross_minor) AS gross,SUM(s.fee_minor) AS fee,SUM(s.net_minor) AS net,
        COALESCE(SUM(s.net_minor) FILTER (WHERE s.available_at<=clock_timestamp()),0) AS available
      FROM product_ledger_settlement_v1 s WHERE ${scoped}
        AND EXISTS (SELECT 1 FROM entries e WHERE e.external_resource_id=s.external_resource_id)
      GROUP BY s.external_resource_id,s.currency
    ), resources AS (
      SELECT e.currency,COUNT(*) AS total,COUNT(*) FILTER (WHERE s.gross=e.net) AS matched
      FROM (SELECT external_resource_id,currency,SUM(amount_minor) AS net FROM entries GROUP BY 1,2) e
      LEFT JOIN settled s ON s.external_resource_id=e.external_resource_id AND s.currency=e.currency
      GROUP BY e.currency
    ), money AS (
      SELECT currency,
        COALESCE(SUM(amount_minor) FILTER (WHERE kind='payment'),0) AS paid,
        COALESCE(-SUM(amount_minor) FILTER (WHERE kind='refund'),0) AS refunded,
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
