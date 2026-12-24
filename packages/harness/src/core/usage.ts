import { checkEntitlement, type EntitlementDecision } from './entitlements.js';
import { requireIdentifier, safeInteger, type SqlTransaction } from './transaction.js';

export interface UsageScope { productId: string; environment: string; tenantId: string; }
export interface UsageRequest {
  reservationId: string; capability: string; period: string; amount: number;
  plan: string;
  /** null means unlimited; usage is still measured. */
  limit: number | null;
  ttlSeconds: number;
}
export interface UsageReservation extends EntitlementDecision { duplicate: boolean; }
const scoped = 'product_id=$1 AND environment=$2 AND tenant_id=$3';
const counter = scoped + ' AND capability=$4 AND period=$5';

function parameters(scope: UsageScope): string[] {
  return [requireIdentifier(scope.productId, 'product id'), requireIdentifier(scope.environment, 'environment'), requireIdentifier(scope.tenantId, 'tenant id')];
}
/** Calendar month in UTC, e.g. 2026-12. */
export function monthlyPeriod(now: Date = new Date()): string { return now.toISOString().slice(0, 7); }

/** Locking the counter row serializes reservations of one tenant, capability and period only. */
async function lockCounter(tx: SqlTransaction, args: unknown[]): Promise<{ committed: number; reserved: number }> {
  const row = (await tx.query(`SELECT committed,reserved FROM product_usage_counter_v1 WHERE ${counter} FOR UPDATE`, args)).rows[0];
  return { committed: safeInteger(row?.committed), reserved: safeInteger(row?.reserved) };
}

/** Denials reserve nothing. Commit together with the metered change, or call commitUsage/releaseUsage later. */
export async function reserveUsage(tx: SqlTransaction, scope: UsageScope, request: UsageRequest): Promise<UsageReservation> {
  const args = [...parameters(scope), requireIdentifier(request.capability, 'capability'), requireIdentifier(request.period, 'period')];
  requireIdentifier(request.reservationId, 'reservation id');
  if (!Number.isSafeInteger(request.amount) || request.amount < 1) throw new Error('invalid usage amount');
  if (request.limit !== null && (!Number.isSafeInteger(request.limit) || request.limit < 0)) throw new Error('invalid usage limit');
  if (!Number.isInteger(request.ttlSeconds) || request.ttlSeconds < 1 || request.ttlSeconds > 86_400) throw new Error('invalid reservation duration');
  await tx.query(`INSERT INTO product_usage_counter_v1 (product_id,environment,tenant_id,capability,period)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, args);
  let { committed, reserved } = await lockCounter(tx, args);
  const decide = (usage: number, allowed: boolean): EntitlementDecision => {
    const decision = checkEntitlement({ plan: request.plan, capability: request.capability, usage, limits: { [request.capability]: request.limit } });
    return decision.limit === null ? decision : { ...decision, allowed, reason: allowed ? 'allowed' : 'limit_reached' };
  };

  const prior = (await tx.query(`SELECT capability,period,amount,state FROM product_usage_reservation_v1 WHERE ${scoped} AND reservation_id=$4`, [...args.slice(0, 3), request.reservationId])).rows[0];
  if (prior) {
    if (prior.capability !== request.capability || prior.period !== request.period || safeInteger(prior.amount) !== request.amount) throw new Error('usage reservation identity collision');
    if (prior.state !== 'reserved' && prior.state !== 'committed') throw new Error('usage reservation is closed');
    return { ...decide(committed + reserved, true), duplicate: true };
  }
  const expired = (await tx.query(`UPDATE product_usage_reservation_v1 SET state='expired',settled_at=clock_timestamp()
    WHERE ${counter} AND state='reserved' AND expires_at<=clock_timestamp() RETURNING amount`, args)).rows;
  const recovered = expired.reduce((sum, x) => sum + safeInteger(x.amount), 0);
  reserved -= recovered;
  const usage = committed + reserved, allowed = request.limit === null || usage + request.amount <= request.limit;
  if (allowed || recovered) await tx.query(`UPDATE product_usage_counter_v1 SET reserved=$6::bigint WHERE ${counter}`, [...args, reserved + (allowed ? request.amount : 0)]);
  if (!allowed) return { ...decide(usage, false), duplicate: false };
  await tx.query(`INSERT INTO product_usage_reservation_v1 (product_id,environment,tenant_id,capability,period,reservation_id,amount,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,clock_timestamp()+($8::integer*interval '1 second'))`, [...args, request.reservationId, request.amount, request.ttlSeconds]);
  return { ...decide(usage + request.amount, true), duplicate: false };
}

async function settle(tx: SqlTransaction, scope: UsageScope, reservationId: string, target: 'committed' | 'released'): Promise<'settled' | 'unchanged'> {
  const owner = parameters(scope), id = requireIdentifier(reservationId, 'reservation id');
  const find = async () => (await tx.query(`SELECT capability,period,amount,state FROM product_usage_reservation_v1 WHERE ${scoped} AND reservation_id=$4`, [...owner, id])).rows[0];
  const first = await find();
  if (!first) throw new Error('unknown usage reservation');
  const args = [...owner, first.capability, first.period];
  // Lock order is always counter, then reservation; state is read again under the lock.
  await lockCounter(tx, args);
  const row = (await find())!;
  if (row.state === target) return 'unchanged';
  // An expired reservation may already have been given to someone else.
  if (row.state !== 'reserved') throw new Error('usage reservation is ' + row.state);
  await tx.query(`UPDATE product_usage_reservation_v1 SET state=$5,settled_at=clock_timestamp() WHERE ${scoped} AND reservation_id=$4`, [...owner, id, target]);
  await tx.query(`UPDATE product_usage_counter_v1 SET reserved=reserved-$6::bigint,committed=committed+$7::bigint WHERE ${counter}`, [...args, safeInteger(row.amount), target === 'committed' ? safeInteger(row.amount) : 0]);
  return 'settled';
}
export const commitUsage = (tx: SqlTransaction, scope: UsageScope, reservationId: string) => settle(tx, scope, reservationId, 'committed');
export const releaseUsage = (tx: SqlTransaction, scope: UsageScope, reservationId: string) => settle(tx, scope, reservationId, 'released');

export async function readUsage(tx: SqlTransaction, scope: UsageScope, capability: string, period: string): Promise<{ committed: number; reserved: number }> {
  const row = (await tx.query(`SELECT committed,reserved FROM product_usage_counter_v1 WHERE ${counter}`, [...parameters(scope), requireIdentifier(capability, 'capability'), requireIdentifier(period, 'period')])).rows[0];
  return row ? { committed: safeInteger(row.committed), reserved: safeInteger(row.reserved) } : { committed: 0, reserved: 0 };
}
