import type { PaymentSqlPool, PaymentSqlTransaction } from '../commerce/postgres-inbox.js';

/** Structural SQL ports supplied by the product. The harness never opens its own connection. */
export type SqlTransaction = PaymentSqlTransaction;
export type SqlPool = PaymentSqlPool;

/** Commits only when `work` resolves. A failed COMMIT is ambiguous: re-read state before retrying. */
export async function withTransaction<T>(pool: SqlPool, work: (tx: SqlTransaction) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work({ query: client.query.bind(client) });
    await client.query('COMMIT');
    return result;
  } catch (error) {
    // The original failure matters more than a rollback on a lost session.
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
}

export function requireIdentifier(value: unknown, name: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,254}$/.test(value)) throw new Error('invalid ' + name);
  return value;
}
/** bigint columns arrive as text or number depending on the product's driver. */
export function safeInteger(value: unknown): number {
  const parsed = Number(value);
  if (value === null || value === undefined || !Number.isSafeInteger(parsed)) throw new Error('database integer is outside the safe range');
  return parsed;
}
