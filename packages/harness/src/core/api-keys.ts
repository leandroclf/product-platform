import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { requireIdentifier, safeInteger, type SqlTransaction } from './transaction.js';

export interface AccountScope { productId: string; environment: 'sandbox' | 'production' }
export type ApiKeyRole = 'owner' | 'member';
export interface ApiKeyInfo { keyId: string; role: ApiKeyRole; label: string | null; createdAt: string; expiresAt: string | null; lastUsedAt: string | null; revokedAt: string | null }
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const parameters = (scope: AccountScope): unknown[] => [requireIdentifier(scope.productId, 'product id'), scope.environment];
const instant = (value: unknown): string | null => value === null || value === undefined ? null : new Date(value as string | Date).toISOString();
async function lockKeys(tx: SqlTransaction, scope: AccountScope, tenantId: string): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify(['api-keys', ...parameters(scope), requireIdentifier(tenantId, 'tenant id')])]);
}

/** The key is returned once and cannot be read again. The caller decides who may issue it and records the audit entry. */
export async function issueApiKey(tx: SqlTransaction, scope: AccountScope, input: { tenantId: string; role: ApiKeyRole; label?: string; expiresInSeconds?: number; maxActive?: number }): Promise<{ keyId: string; key: string }> {
  const { role, label, expiresInSeconds, maxActive = 20 } = input;
  if (role !== 'owner' && role !== 'member') throw new Error('invalid api key role');
  if (label !== undefined && (!label.trim() || label.length > 80)) throw new Error('invalid api key label');
  if (expiresInSeconds !== undefined && (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 60 || expiresInSeconds > 366 * 86_400)) throw new Error('invalid api key lifetime');
  await lockKeys(tx, scope, input.tenantId);
  const active = safeInteger((await tx.query(`SELECT COUNT(*) AS total FROM product_api_key_v1 WHERE product_id=$1 AND environment=$2 AND tenant_id=$3
    AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>clock_timestamp())`, [...parameters(scope), input.tenantId])).rows[0].total);
  if (active >= maxActive) throw new Error('too many active api keys');
  const keyId = randomBytes(9).toString('hex'), key = `pk_${keyId}_${randomBytes(32).toString('hex')}`;
  await tx.query(`INSERT INTO product_api_key_v1 (product_id,environment,key_id,tenant_id,secret_sha256,role,label,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,clock_timestamp()+($8::integer*interval '1 second'))`, [...parameters(scope), keyId, input.tenantId, sha256(key), role, label ?? null, expiresInSeconds ?? null]);
  return { keyId, key };
}

/** Null for malformed, unknown, expired and revoked keys alike. */
export async function authenticateApiKey(tx: SqlTransaction, scope: AccountScope, key: string): Promise<{ tenantId: string; keyId: string; role: ApiKeyRole } | null> {
  const keyId = /^pk_([0-9a-f]{18})_[0-9a-f]{64}$/.exec(key)?.[1];
  if (!keyId) return null;
  const row = (await tx.query(`SELECT tenant_id,secret_sha256,role,(last_used_at IS NULL OR last_used_at<clock_timestamp()-interval '1 hour') AS stale FROM product_api_key_v1
    WHERE product_id=$1 AND environment=$2 AND key_id=$3 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>clock_timestamp())`, [...parameters(scope), keyId])).rows[0];
  if (!row || !timingSafeEqual(Buffer.from(sha256(key)), Buffer.from(row.secret_sha256 as string))) return null;
  // Approximate on purpose: one write per hour instead of one per request.
  if (row.stale) await tx.query('UPDATE product_api_key_v1 SET last_used_at=clock_timestamp() WHERE product_id=$1 AND environment=$2 AND key_id=$3', [...parameters(scope), keyId]);
  return { tenantId: row.tenant_id as string, keyId, role: row.role as ApiKeyRole };
}
export async function listApiKeys(tx: SqlTransaction, scope: AccountScope, tenantId: string): Promise<ApiKeyInfo[]> {
  const { rows } = await tx.query(`SELECT key_id,role,label,created_at,expires_at,last_used_at,revoked_at FROM product_api_key_v1
    WHERE product_id=$1 AND environment=$2 AND tenant_id=$3 ORDER BY created_at DESC,key_id LIMIT 200`, [...parameters(scope), requireIdentifier(tenantId, 'tenant id')]);
  return rows.map(x => ({ keyId: x.key_id as string, role: x.role as ApiKeyRole, label: x.label as string | null, createdAt: instant(x.created_at)!, expiresAt: instant(x.expires_at), lastUsedAt: instant(x.last_used_at), revokedAt: instant(x.revoked_at) }));
}
/** Refuses to revoke the last owner key that does not expire, so an account never locks itself out. */
export async function revokeApiKey(tx: SqlTransaction, scope: AccountScope, tenantId: string, keyId: string): Promise<'revoked' | 'already_revoked' | 'not_found' | 'last_owner'> {
  await lockKeys(tx, scope, tenantId);
  const key = [...parameters(scope), tenantId, requireIdentifier(keyId, 'api key id')], where = 'product_id=$1 AND environment=$2 AND tenant_id=$3';
  const row = (await tx.query(`SELECT role,expires_at,revoked_at FROM product_api_key_v1 WHERE ${where} AND key_id=$4`, key)).rows[0];
  if (!row) return 'not_found';
  if (row.revoked_at !== null) return 'already_revoked';
  if (row.role === 'owner' && row.expires_at === null) {
    const others = await tx.query(`SELECT 1 FROM product_api_key_v1 WHERE ${where} AND key_id<>$4 AND role='owner' AND expires_at IS NULL AND revoked_at IS NULL LIMIT 1`, key);
    if (!others.rows.length) return 'last_owner';
  }
  await tx.query(`UPDATE product_api_key_v1 SET revoked_at=clock_timestamp() WHERE ${where} AND key_id=$4`, key);
  return 'revoked';
}
/** Checks again, under the lock that revocation takes, that the key which authenticated a request is still valid. Call before a change that cannot be undone. */
export async function confirmApiKey(tx: SqlTransaction, scope: AccountScope, tenantId: string, keyId: string): Promise<boolean> {
  await lockKeys(tx, scope, tenantId);
  return (await tx.query(`SELECT 1 FROM product_api_key_v1 WHERE product_id=$1 AND environment=$2 AND tenant_id=$3 AND key_id=$4
    AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>clock_timestamp())`, [...parameters(scope), tenantId, requireIdentifier(keyId, 'api key id')])).rows.length > 0;
}
/** Account closure: revokes everything, last owner included, and erases labels, which are free text. */
export async function revokeAllApiKeys(tx: SqlTransaction, scope: AccountScope, tenantId: string): Promise<void> {
  await lockKeys(tx, scope, tenantId);
  await tx.query('UPDATE product_api_key_v1 SET revoked_at=COALESCE(revoked_at,clock_timestamp()),label=NULL WHERE product_id=$1 AND environment=$2 AND tenant_id=$3', [...parameters(scope), tenantId]);
}
