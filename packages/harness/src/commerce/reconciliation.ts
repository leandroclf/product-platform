import type { PaymentInboxScope } from './postgres-inbox.js';
import type { ProviderState } from './types.js';
import type { ReconciliationChange } from './checkout.js';
import { applyProviderState } from '../economics/financial-records.js';
import { requireIdentifier, withTransaction, type SqlPool } from '../core/transaction.js';

export interface ReconciliationOptions {
  /** Provider calls per run. Keep it small: they are sequential. */
  limit?: number;
  retrySeconds?: number;
  /** A live subscription without news for this long is checked too, so that a lost cancellation does not grant access forever. */
  staleSeconds?: number;
  onChange?: ReconciliationChange;
}
const scoped = 'product_id=$1 AND gateway=$2 AND provider_account_id=$3 AND environment=$4';

/** Checks flagged resources and silent subscriptions at the provider. Safe to run from several workers. */
export async function runReconciliation(pool: SqlPool, scope: PaymentInboxScope, provider: { retrieveState(type: 'payment' | 'subscription', id: string): Promise<ProviderState> }, options: ReconciliationOptions = {}): Promise<{ checked: number; failed: number; stillPending: number }> {
  const { limit = 5, retrySeconds = 900, staleSeconds = 40 * 86_400, onChange } = options;
  if (![limit, retrySeconds, staleSeconds].every(x => Number.isInteger(x) && x > 0) || limit > 500) throw new Error('invalid reconciliation policy');
  const args = [requireIdentifier(scope.productId, 'product id'), scope.gateway, requireIdentifier(scope.providerAccountId, 'provider account'), scope.environment];
  // The next check is scheduled before asking, so a crash or a failing resource never blocks the others.
  const claimed = await withTransaction(pool, tx => tx.query(`WITH due AS MATERIALIZED (SELECT external_resource_id FROM product_payment_state_v1
      WHERE ${scoped} AND (next_check_at IS NULL OR next_check_at<=statement_timestamp())
        AND (needs_reconciliation OR (resource_type='subscription' AND status<>'canceled' AND last_occurred_at<statement_timestamp()-($7::integer*interval '1 second')))
      ORDER BY next_check_at NULLS FIRST LIMIT $5 FOR UPDATE SKIP LOCKED)
    UPDATE product_payment_state_v1 s SET next_check_at=clock_timestamp()+(CASE WHEN s.needs_reconciliation THEN $6::integer ELSE GREATEST($6::integer,LEAST($7::integer,86400)) END*interval '1 second') FROM due
    WHERE s.product_id=$1 AND s.gateway=$2 AND s.provider_account_id=$3 AND s.environment=$4 AND s.external_resource_id=due.external_resource_id
    RETURNING s.external_resource_id,s.resource_type,s.tenant_id`, [...args, limit, retrySeconds, staleSeconds]));
  let failed = 0, stillPending = 0;
  for (const row of claimed.rows) {
    const resource = { resourceId: row.external_resource_id as string, type: row.resource_type as 'payment' | 'subscription', tenantId: row.tenant_id as string };
    try {
      const state = await provider.retrieveState(resource.type, resource.resourceId);
      stillPending += await withTransaction(pool, async tx => {
        const read = async () => (await tx.query(`SELECT status,needs_reconciliation FROM product_payment_state_v1 WHERE ${scoped} AND external_resource_id=$5 FOR UPDATE`, [...args, resource.resourceId])).rows[0];
        // Same order as event handling: the resource lock first, then the row.
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify([...args, resource.resourceId])]);
        const before = await read(); await applyProviderState(tx, scope, resource, state); const after = await read();
        if (after.status !== before.status) await onChange?.(tx, { ...resource, status: after.status as string });
        if (after.needs_reconciliation) return 1;
        // A resource flagged later must not wait for the daily turn of a silent subscription.
        if (state.status !== 'unknown') await tx.query(`UPDATE product_payment_state_v1 SET next_check_at=NULL WHERE ${scoped} AND external_resource_id=$5`, [...args, resource.resourceId]);
        return 0;
      });
    } catch { failed++; }
  }
  return { checked: claimed.rows.length, failed, stillPending };
}
