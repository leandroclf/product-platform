import type { PaymentInboxScope } from '../commerce/postgres-inbox.js';
import { requireIdentifier, type SqlTransaction } from './transaction.js';

export interface RetentionPolicy { olderThanDays: number; limit?: number }
/**
 * Deletes finished messages in small batches; run it until every count is zero. The ledger, audit, replays, dead letters and
 * anything that was replayed are never touched. Needs a role with DELETE on these three tables only, not the runtime role.
 * Thirty days is the minimum because a deleted event is no longer recognized as a duplicate.
 */
export async function purgeFinished(tx: SqlTransaction, scope: PaymentInboxScope, policy: RetentionPolicy): Promise<{ inbox: number; outbox: number; rateWindows: number }> {
  const { olderThanDays, limit = 1000 } = policy;
  if (!Number.isInteger(olderThanDays) || olderThanDays < 30 || olderThanDays > 3650 || !Number.isInteger(limit) || limit < 1 || limit > 10_000) throw new Error('invalid retention policy');
  const product = requireIdentifier(scope.productId, 'product id');
  const inbox = await tx.query(`WITH old AS MATERIALIZED (SELECT m.external_event_id FROM product_payment_inbox_v1 m
      WHERE m.product_id=$1 AND m.gateway=$2 AND m.provider_account_id=$3 AND m.environment=$4 AND m.state='processed' AND m.processed_at<statement_timestamp()-($5::integer*interval '1 day')
        AND NOT EXISTS (SELECT 1 FROM product_payment_inbox_replay_v1 r WHERE r.product_id=m.product_id AND r.gateway=m.gateway AND r.provider_account_id=m.provider_account_id AND r.environment=m.environment AND r.external_event_id=m.external_event_id)
      ORDER BY m.processed_at LIMIT $6)
    DELETE FROM product_payment_inbox_v1 m USING old WHERE m.product_id=$1 AND m.gateway=$2 AND m.provider_account_id=$3 AND m.environment=$4 AND m.external_event_id=old.external_event_id RETURNING m.external_event_id`,
  [product, scope.gateway, requireIdentifier(scope.providerAccountId, 'provider account'), scope.environment, olderThanDays, limit]);
  const outbox = await tx.query(`WITH old AS MATERIALIZED (SELECT m.message_id FROM product_outbox_v1 m
      WHERE m.product_id=$1 AND m.environment=$2 AND m.state='delivered' AND m.delivered_at<statement_timestamp()-($3::integer*interval '1 day')
        AND NOT EXISTS (SELECT 1 FROM product_outbox_replay_v1 r WHERE r.product_id=m.product_id AND r.environment=m.environment AND r.message_id=m.message_id)
      ORDER BY m.delivered_at LIMIT $4)
    DELETE FROM product_outbox_v1 m USING old WHERE m.product_id=$1 AND m.environment=$2 AND m.message_id=old.message_id RETURNING m.message_id`, [product, scope.environment, olderThanDays, limit]);
  const windows = await tx.query(`WITH old AS MATERIALIZED (SELECT bucket,window_start FROM product_rate_window_v1
      WHERE product_id=$1 AND environment=$2 AND expires_at<statement_timestamp()-interval '1 day' ORDER BY expires_at LIMIT $3)
    DELETE FROM product_rate_window_v1 w USING old WHERE w.product_id=$1 AND w.environment=$2 AND w.bucket=old.bucket AND w.window_start=old.window_start RETURNING w.bucket`, [product, scope.environment, limit]);
  return { inbox: inbox.rows.length, outbox: outbox.rows.length, rateWindows: windows.rows.length };
}
