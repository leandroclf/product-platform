import type { AccountScope } from './api-keys.js';
import { requireIdentifier, safeInteger, type SqlTransaction } from './transaction.js';

export interface AuditEntry { auditId: number; actor: string; action: string; target: string | null; occurredAt: string }

/** Call in the same transaction as the change it describes. Accepts identifiers only, so no payload or personal data gets in. */
export async function recordAudit(tx: SqlTransaction, scope: AccountScope, entry: { tenantId: string; actor: string; action: string; target?: string }): Promise<void> {
  await tx.query('INSERT INTO product_audit_v1 (product_id,environment,tenant_id,actor,action,target) VALUES ($1,$2,$3,$4,$5,$6)', [
    requireIdentifier(scope.productId, 'product id'), scope.environment, requireIdentifier(entry.tenantId, 'tenant id'), requireIdentifier(entry.actor, 'audit actor'),
    requireIdentifier(entry.action, 'audit action'), entry.target === undefined ? null : requireIdentifier(entry.target, 'audit target')]);
}
/** Newest first. */
export async function listAudit(tx: SqlTransaction, scope: AccountScope, tenantId: string, page: { limit?: number; before?: number } = {}): Promise<AuditEntry[]> {
  const { limit = 50, before } = page;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error('invalid audit page');
  const { rows } = await tx.query(`SELECT audit_id,actor,action,target,occurred_at FROM product_audit_v1 WHERE product_id=$1 AND environment=$2 AND tenant_id=$3
    AND ($5::bigint IS NULL OR audit_id<$5::bigint) ORDER BY audit_id DESC LIMIT $4`, [requireIdentifier(scope.productId, 'product id'), scope.environment, requireIdentifier(tenantId, 'tenant id'), limit, before ?? null]);
  return rows.map(x => ({ auditId: safeInteger(x.audit_id), actor: x.actor as string, action: x.action as string, target: x.target as string | null, occurredAt: new Date(x.occurred_at as string | Date).toISOString() }));
}
