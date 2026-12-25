import { createHash } from 'node:crypto';
import type { AccountScope } from './api-keys.js';
import { requireIdentifier, safeInteger, type SqlTransaction } from './transaction.js';

/**
 * Counts one hit and says whether it fits. Works across instances. Use a credential in `subject` only after it was authenticated;
 * before that use the connection address. The subject is stored as a digest. Run it in its own transaction so that a refused
 * request is still counted and the row lock is short.
 */
export async function consumeRate(tx: SqlTransaction, scope: AccountScope, input: { name: string; subject: string; limit: number; windowSeconds: number }): Promise<{ allowed: boolean; remaining: number; retryAfterSeconds: number }> {
  const { limit, windowSeconds } = input;
  if (!Number.isInteger(limit) || limit < 1 || !Number.isInteger(windowSeconds) || windowSeconds < 1 || windowSeconds > 86_400) throw new Error('invalid rate limit');
  const bucket = requireIdentifier(input.name, 'rate limit name') + ':' + createHash('sha256').update(input.subject).digest('hex');
  const { rows } = await tx.query(`WITH w AS (SELECT to_timestamp(floor(extract(epoch FROM statement_timestamp())/$4::integer)*$4::integer) AS start)
    INSERT INTO product_rate_window_v1 AS r (product_id,environment,bucket,window_start,hits,expires_at)
    SELECT $1,$2,$3,w.start,1,w.start+($4::integer*interval '1 second') FROM w
    ON CONFLICT (product_id,environment,bucket,window_start) DO UPDATE SET hits=r.hits+1
    RETURNING hits,GREATEST(1,ceil(extract(epoch FROM expires_at-statement_timestamp())))::integer AS retry`,
  [requireIdentifier(scope.productId, 'product id'), scope.environment, bucket, windowSeconds]);
  const hits = safeInteger(rows[0].hits);
  return { allowed: hits <= limit, remaining: Math.max(0, limit - hits), retryAfterSeconds: safeInteger(rows[0].retry) };
}
