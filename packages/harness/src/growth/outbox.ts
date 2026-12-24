import { createHash, randomUUID } from 'node:crypto';
import { requireIdentifier, safeInteger, withTransaction, type SqlPool, type SqlTransaction } from '../core/transaction.js';
import { validateProductEvent, type ProductEvent } from './events.js';

export interface OutboxScope { productId: string; environment: string; }
export interface OutboxMessage { messageId: string; topic: string; payload: Record<string, unknown>; }
export interface OutboxPolicy { maxAttempts?: number; retryDelaySeconds?: number; leaseSeconds?: number; }
export type OutboxDelivery = (message: Readonly<OutboxMessage & { attempt: number }>, signal: AbortSignal) => Promise<void>;
export type OutboxOutcome = 'idle' | 'delivered' | 'retry' | 'dead_letter' | 'lease_lost';
const scoped = 'product_id=$1 AND environment=$2';
const maxPayloadBytes = 65_536;

function parameters(scope: OutboxScope): string[] {
  return [requireIdentifier(scope.productId, 'product id'), requireIdentifier(scope.environment, 'environment')];
}
/** Key order must not make an identical message look different. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, canonical(v)]));
  return value;
}

/** At-least-once delivery. Receivers deduplicate by messageId, which is stable across attempts. */
export class PostgresOutbox {
  private readonly pool: SqlPool;
  private readonly maxAttempts: number;
  private readonly retryDelaySeconds: number;
  private readonly leaseSeconds: number;
  constructor(pool: SqlPool, policy: OutboxPolicy = {}) {
    this.pool = pool;
    this.maxAttempts = policy.maxAttempts ?? 5;
    this.retryDelaySeconds = policy.retryDelaySeconds ?? 30;
    this.leaseSeconds = policy.leaseSeconds ?? 60;
    const within = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;
    if (!within(this.maxAttempts, 1, 100) || !within(this.retryDelaySeconds, 0, 86400) || !within(this.leaseSeconds, 1, 3600)) throw new Error('invalid outbox policy');
  }

  /** Call with the transaction of the domain change that the message describes. */
  async enqueue(tx: SqlTransaction, scope: OutboxScope, message: OutboxMessage): Promise<'enqueued' | 'duplicate'> {
    const args = [...parameters(scope), requireIdentifier(message.messageId, 'message id')];
    requireIdentifier(message.topic, 'topic');
    if (!message.payload || typeof message.payload !== 'object' || Array.isArray(message.payload)) throw new Error('outbox payload must be an object');
    const payload = JSON.stringify(canonical(JSON.parse(JSON.stringify(message.payload))));
    if (Buffer.byteLength(payload) > maxPayloadBytes) throw new Error('outbox payload is too large');
    const hash = createHash('sha256').update(message.topic + '\n' + payload).digest('hex');
    const inserted = await tx.query(`INSERT INTO product_outbox_v1 (product_id,environment,message_id,topic,payload,payload_sha256)
      VALUES ($1,$2,$3,$4,$5::jsonb,$6) ON CONFLICT DO NOTHING RETURNING message_id`, [...args, message.topic, payload, hash]);
    if (inserted.rows.length) return 'enqueued';
    const prior = await tx.query(`SELECT payload_sha256 FROM product_outbox_v1 WHERE ${scoped} AND message_id=$3`, args);
    if (prior.rows[0]?.payload_sha256 !== hash) throw new Error('outbox message identity collision');
    return 'duplicate';
  }

  async enqueueProductEvent(tx: SqlTransaction, scope: OutboxScope, messageId: string, event: ProductEvent): Promise<'enqueued' | 'duplicate'> {
    validateProductEvent(event);
    if (event.product_id !== scope.productId || event.environment !== scope.environment) throw new Error('product event does not belong to the outbox scope');
    return this.enqueue(tx, scope, { messageId, topic: 'product-event.v1', payload: { ...event } });
  }

  /** Delivers one message outside any transaction. The delivery must honor `signal`. */
  async deliverNext(scope: OutboxScope, deliver: OutboxDelivery): Promise<OutboxOutcome> {
    const args = parameters(scope), token = randomUUID();
    const claimed = await withTransaction(this.pool, async tx => {
      const row = (await tx.query(`SELECT message_id,topic,payload,attempts FROM product_outbox_v1
        WHERE ${scoped} AND state='pending' AND available_at<=clock_timestamp()
        ORDER BY available_at,created_at,message_id LIMIT 1 FOR UPDATE SKIP LOCKED`, args)).rows[0];
      if (!row) return null;
      const attempts = safeInteger(row.attempts);
      // Reached only when the last allowed attempt never reported back.
      if (attempts >= this.maxAttempts) {
        await tx.query(`UPDATE product_outbox_v1 SET state='dead_letter',lease_token=NULL WHERE ${scoped} AND message_id=$3`, [...args, row.message_id]);
        return 'dead_letter' as const;
      }
      // Counting at claim time also bounds messages that crash the worker.
      await tx.query(`UPDATE product_outbox_v1 SET attempts=attempts+1,lease_token=$4,
        available_at=clock_timestamp()+($5::integer*interval '1 second') WHERE ${scoped} AND message_id=$3`, [...args, row.message_id, token, this.leaseSeconds]);
      return { messageId: row.message_id as string, topic: row.topic as string, payload: row.payload as Record<string, unknown>, attempt: attempts + 1 };
    });
    if (claimed === null) return 'idle';
    if (claimed === 'dead_letter') return claimed;

    let delivered = true;
    const signal = AbortSignal.timeout(Math.max(500, this.leaseSeconds * 800));
    let expire!: () => void;
    // Stop waiting at the deadline even if the delivery ignores the signal.
    const deadline = new Promise<never>((_, reject) => { expire = () => reject(new Error('delivery timed out')); });
    signal.addEventListener('abort', expire, { once: true });
    try { await Promise.race([deliver(Object.freeze(claimed), signal), deadline]); }
    catch { delivered = false; } // Destination errors may carry sensitive data and are not persisted.
    finally { signal.removeEventListener('abort', expire); }

    const settled = await withTransaction(this.pool, tx => delivered
      ? tx.query(`UPDATE product_outbox_v1 SET state='delivered',delivered_at=clock_timestamp(),lease_token=NULL
          WHERE ${scoped} AND message_id=$3 AND lease_token=$4 RETURNING state`, [...args, claimed.messageId, token])
      : tx.query(`UPDATE product_outbox_v1 SET state=CASE WHEN attempts>=$5::integer THEN 'dead_letter' ELSE 'pending' END,
          available_at=clock_timestamp()+($6::integer*interval '1 second'),lease_token=NULL
          WHERE ${scoped} AND message_id=$3 AND lease_token=$4 RETURNING state`, [...args, claimed.messageId, token, this.maxAttempts, this.retryDelaySeconds]));
    if (!settled.rows.length) return 'lease_lost';
    return delivered ? 'delivered' : settled.rows[0].state === 'dead_letter' ? 'dead_letter' : 'retry';
  }

  /** Privileged operation: authorize the actor in the product before calling. Grants a fresh retry budget. */
  async replay(scope: OutboxScope, messageId: string, request: { replayId: string; actorId: string; reasonCode: string }): Promise<'replayed' | 'duplicate'> {
    const args = parameters(scope), values = [requireIdentifier(request.replayId, 'replay id'), requireIdentifier(messageId, 'message id'), requireIdentifier(request.actorId, 'actor id'), requireIdentifier(request.reasonCode, 'reason code')];
    return withTransaction(this.pool, async tx => {
      const inserted = await tx.query(`INSERT INTO product_outbox_replay_v1 (product_id,environment,replay_id,message_id,actor_id,reason_code)
        SELECT $1,$2,$3,$4,$5,$6 WHERE EXISTS (SELECT 1 FROM product_outbox_v1 WHERE ${scoped} AND message_id=$4)
        ON CONFLICT DO NOTHING RETURNING replay_id`, [...args, ...values]);
      if (!inserted.rows.length) {
        const prior = (await tx.query(`SELECT message_id,actor_id,reason_code FROM product_outbox_replay_v1 WHERE ${scoped} AND replay_id=$3`, [...args, request.replayId])).rows[0];
        if (!prior) throw new Error('unknown outbox message');
        if (JSON.stringify([prior.message_id, prior.actor_id, prior.reason_code]) !== JSON.stringify(values.slice(1))) throw new Error('replay request identity collision');
        return 'duplicate';
      }
      const updated = await tx.query(`UPDATE product_outbox_v1 SET state='pending',attempts=0,available_at=clock_timestamp()
        WHERE ${scoped} AND message_id=$3 AND state='dead_letter' RETURNING message_id`, [...args, messageId]);
      if (!updated.rows.length) throw new Error('only a dead-letter message may be replayed');
      return 'replayed';
    });
  }

  /** Aggregates only: no message, tenant or payload. */
  async stats(scope: OutboxScope): Promise<{ pending: number; delivered: number; deadLetter: number; oldestPendingAgeSeconds: number | null }> {
    const row = (await withTransaction(this.pool, tx => tx.query(`SELECT COUNT(*) FILTER (WHERE state='pending') AS pending,
      COUNT(*) FILTER (WHERE state='delivered') AS delivered,COUNT(*) FILTER (WHERE state='dead_letter') AS dead_letter,
      EXTRACT(EPOCH FROM clock_timestamp()-MIN(created_at) FILTER (WHERE state='pending')) AS age
      FROM product_outbox_v1 WHERE ${scoped}`, parameters(scope)))).rows[0];
    return { pending: safeInteger(row.pending), delivered: safeInteger(row.delivered), deadLetter: safeInteger(row.dead_letter), oldestPendingAgeSeconds: row.age === null ? null : Math.max(0, Number(row.age)) };
  }
}
