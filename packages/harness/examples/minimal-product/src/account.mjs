// Credentials, sessions and limits of the reference product.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { authenticateApiKey, confirmApiKey, consumeRate, issueApiKey, recordAudit, revokeApiKey, withTransaction } from '@leandroclf/product-platform-harness';
import { outboxScope, publicOrigin, secret } from './config.mjs';
import { clientAddress, cookie, reject } from './http.mjs';

export const sha256 = value => createHash('sha256').update(value).digest('hex');
const same = (a, b) => timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));
const sessionKey = createHmac('sha256', secret('ADMIN_KEY')).update('session-v1').digest(), sessionSeconds = 8 * 3600;
const sign = value => createHmac('sha256', sessionKey).update(value).digest('hex');
const bearer = request => /^Bearer ([\x21-\x7e]{1,256})$/.exec(request.headers.authorization ?? '')?.[1] ?? '';

export function accounts(pool, provider) {
  const limit = async (name, subject, max, windowSeconds = 60) => {
    const { allowed, retryAfterSeconds } = await withTransaction(pool, tx => consumeRate(tx, outboxScope, { name, subject, limit: max, windowSeconds }));
    if (!allowed) reject(429, 'too_many_requests', { 'retry-after': String(retryAfterSeconds) });
  };
  /** Only failures count against an address, so clients that share one are not punished for valid use. */
  const refuse = async request => { await limit('auth-failure', clientAddress(request), 60); return reject(401, 'unauthorized'); };

  async function byKey(key) {
    const known = await withTransaction(pool, tx => authenticateApiKey(tx, outboxScope, key));
    if (known) return known;
    // Keys issued before key management have no public id.
    const { rows } = await pool.query(`SELECT t.tenant_id,k.key_id,k.role FROM app_tenant t JOIN product_api_key_v1 k ON k.product_id=$2 AND k.environment=$3 AND k.tenant_id=t.tenant_id AND k.secret_sha256=t.api_key_sha256
      WHERE t.api_key_sha256=$1 AND k.revoked_at IS NULL`, [sha256(key), outboxScope.productId, outboxScope.environment]);
    return rows[0] ? { tenantId: rows[0].tenant_id, keyId: rows[0].key_id, role: rows[0].role } : null;
  }
  /** The cookie holds the key id and an expiry, never the key. Revoking the key ends the session. */
  async function bySession(request) {
    const [keyId, expires, signature] = cookie(request, 'session').split('.');
    if (!keyId || !signature || !same(signature, sign(keyId + '.' + expires)) || Number(expires) <= Date.now() / 1000) return null;
    if (request.method !== 'GET' && request.headers.origin !== publicOrigin) reject(403, 'invalid_origin');
    const { rows } = await pool.query('SELECT tenant_id,key_id,role FROM product_api_key_v1 WHERE product_id=$1 AND environment=$2 AND key_id=$3 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>clock_timestamp())', [outboxScope.productId, outboxScope.environment, keyId]);
    return rows[0] ? { tenantId: rows[0].tenant_id, keyId: rows[0].key_id, role: rows[0].role } : null;
  }
  async function customer(tenantId) { return (await pool.query('SELECT customer_id FROM app_tenant WHERE tenant_id=$1', [tenantId])).rows[0].customer_id; }

  return {
    limit, refuse, byKey,
    async requireOperator(request, key) { if (!same(bearer(request), key)) await refuse(request); },
    async require(request, role = 'member') {
      const key = bearer(request);
      // A visitor without credentials is not guessing one, and must not use up the limit of others at the same address.
      if (!key && !cookie(request, 'session')) reject(401, 'unauthorized');
      const account = key ? await byKey(key) : await bySession(request);
      if (!account) return refuse(request);
      await limit('api', account.keyId, 600);
      if (role === 'owner' && account.role !== 'owner') reject(403, 'owner_required');
      return { ...account, actor: 'key:' + account.keyId, customerId: await customer(account.tenantId) };
    },
    sessionCookie(keyId) {
      const value = keyId + '.' + (Math.floor(Date.now() / 1000) + sessionSeconds);
      return `session=${value}.${sign(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${sessionSeconds}${publicOrigin.startsWith('https:') ? '; Secure' : ''}`;
    },
    endedCookie: 'session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0',
    async create(tenantId, actor) {
      const { id: customerId } = await provider.createCustomer({ idempotencyKey: 'customer:' + sha256(tenantId), reference: tenantId });
      return withTransaction(pool, async tx => {
        const { keyId, key } = await issueApiKey(tx, outboxScope, { tenantId, role: 'owner', label: 'original' });
        // The digest column is kept for versions older than key management, so that a rollback still authenticates.
        const { rows } = await tx.query('INSERT INTO app_tenant (tenant_id,api_key_sha256,customer_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING tenant_id', [tenantId, sha256(key), customerId]);
        if (!rows.length) reject(409, 'tenant_exists');
        await recordAudit(tx, outboxScope, { tenantId, actor, action: 'account.created', target: keyId });
        return { tenantId, apiKey: key, customerId };
      });
    },
    async revoke(account, keyId) {
      return withTransaction(pool, async tx => {
        if (!await confirmApiKey(tx, outboxScope, account.tenantId, account.keyId)) reject(401, 'unauthorized');
        const { rows } = await tx.query('SELECT secret_sha256 FROM product_api_key_v1 WHERE product_id=$1 AND environment=$2 AND tenant_id=$3 AND key_id=$4', [outboxScope.productId, outboxScope.environment, account.tenantId, keyId]);
        const result = await revokeApiKey(tx, outboxScope, account.tenantId, keyId);
        if (result !== 'revoked') return result;
        // Otherwise a rollback to a version that reads this column would accept the revoked key again.
        await tx.query('UPDATE app_tenant SET api_key_sha256=$3 WHERE tenant_id=$1 AND api_key_sha256=$2', [account.tenantId, rows[0].secret_sha256, 'revoked:' + randomBytes(16).toString('hex')]);
        await recordAudit(tx, outboxScope, { tenantId: account.tenantId, actor: account.actor, action: 'api_key.revoked', target: keyId });
        return result;
      });
    },
  };
}
