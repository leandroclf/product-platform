import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { commitUsage, monthlyPeriod, readUsage, releaseUsage, reserveUsage, withTransaction } from '../dist/index.js';
import { openDatabase } from './support/database.mjs';

let db, pool, sequence = 0;
before(async () => { db = await openDatabase(['005_usage.sql']); pool = db.pool(); });
after(() => db.destroy());
const tenant = () => ({ productId: 'fixture-product', environment: 'test', tenantId: 'tenant-' + (++sequence) });
const run = work => withTransaction(pool, work);
const reserve = (scope, reservationId, extra = {}) => run(tx => reserveUsage(tx, scope, { reservationId, capability: 'reports', period: '2026-12', amount: 1, plan: 'starter', limit: 3, ttlSeconds: 60, ...extra }));
const usage = (scope, period = '2026-12') => run(tx => readUsage(tx, scope, 'reports', period));

test('the limit counts reserved and committed usage', async () => {
  const scope = tenant();
  assert.deepEqual(await reserve(scope, 'a', { amount: 2 }), { allowed: true, plan: 'starter', capability: 'reports', usage: 2, limit: 3, remaining: 1, reason: 'allowed', duplicate: false });
  await run(tx => commitUsage(tx, scope, 'a'));
  assert.equal((await reserve(scope, 'b', { amount: 2 })).reason, 'limit_reached');
  assert.equal((await reserve(scope, 'c')).allowed, true);
  assert.equal((await reserve(scope, 'd')).allowed, false);
  assert.deepEqual(await usage(scope), { committed: 2, reserved: 1 });
});
test('repeating a reservation or settlement changes nothing', async () => {
  const scope = tenant();
  await reserve(scope, 'a'); assert.equal((await reserve(scope, 'a')).duplicate, true);
  assert.equal(await run(tx => commitUsage(tx, scope, 'a')), 'settled'); assert.equal(await run(tx => commitUsage(tx, scope, 'a')), 'unchanged');
  assert.equal((await reserve(scope, 'a')).duplicate, true);
  await assert.rejects(() => reserve(scope, 'a', { amount: 2 }), /identity collision/); await assert.rejects(() => run(tx => releaseUsage(tx, scope, 'a')), /is committed/);
  assert.deepEqual(await usage(scope), { committed: 1, reserved: 0 });
});
test('released capacity returns and the reservation stays closed', async () => {
  const scope = tenant();
  await reserve(scope, 'a', { amount: 3 }); await run(tx => releaseUsage(tx, scope, 'a'));
  assert.equal((await reserve(scope, 'b', { amount: 3 })).allowed, true);
  await assert.rejects(() => reserve(scope, 'a', { amount: 3 }), /closed/); await assert.rejects(() => run(tx => commitUsage(tx, scope, 'missing')), /unknown/);
});
test('an abandoned reservation expires and cannot be committed after reuse', async () => {
  const scope = tenant();
  await reserve(scope, 'a', { amount: 3 });
  await db.query("UPDATE product_usage_reservation_v1 SET expires_at=clock_timestamp()-interval '1 second' WHERE tenant_id=$1", [scope.tenantId]);
  assert.equal((await reserve(scope, 'b', { amount: 3 })).allowed, true);
  await assert.rejects(() => run(tx => commitUsage(tx, scope, 'a')), /is expired/);
  assert.deepEqual(await usage(scope), { committed: 0, reserved: 3 });
});
test('an expired reservation nobody reclaimed can still be committed', async () => {
  const scope = tenant();
  await reserve(scope, 'a');
  await db.query("UPDATE product_usage_reservation_v1 SET expires_at=clock_timestamp()-interval '1 second' WHERE tenant_id=$1", [scope.tenantId]);
  assert.equal(await run(tx => commitUsage(tx, scope, 'a')), 'settled');
});
test('unlimited plans are measured; zero blocks', async () => {
  const scope = tenant();
  const decision = await reserve(scope, 'a', { amount: 1000, limit: null });
  assert.deepEqual([decision.allowed, decision.reason, decision.remaining], [true, 'unlimited', null]); assert.equal((await usage(scope)).reserved, 1000);
  assert.equal((await reserve(tenant(), 'a', { limit: 0 })).allowed, false);
});
test('tenants and periods are independent', async () => {
  const one = tenant(), two = tenant();
  await reserve(one, 'a', { amount: 3 });
  assert.equal((await reserve(two, 'a', { amount: 3 })).allowed, true); assert.equal((await reserve(one, 'b', { amount: 3, period: '2027-01' })).allowed, true);
  assert.equal(monthlyPeriod(new Date('2026-12-31T23:30:00-03:00')), '2027-01');
});
test('a rolled back change consumes nothing and invalid requests fail', async () => {
  const scope = tenant();
  await assert.rejects(() => run(async tx => { await reserveUsage(tx, scope, { reservationId: 'a', capability: 'reports', period: '2026-12', amount: 1, plan: 'starter', limit: 3, ttlSeconds: 60 }); throw new Error('domain'); }), /domain/);
  assert.deepEqual(await usage(scope), { committed: 0, reserved: 0 });
  for (const extra of [{ amount: 0 }, { amount: 1.5 }, { limit: -1 }, { limit: undefined }, { ttlSeconds: 0 }]) await assert.rejects(() => reserve(scope, 'x', extra), /invalid/);
});
test('concurrent sessions never exceed the limit', async t => {
  if (!db.concurrent) return t.skip('requires independent PostgreSQL sessions');
  const scope = tenant();
  const results = await Promise.all(Array.from({ length: 25 }, (_, i) => run(async tx => { const r = await reserveUsage(tx, scope, { reservationId: 'r' + i, capability: 'reports', period: '2026-12', amount: 1, plan: 'pro', limit: 10, ttlSeconds: 60 }); if (r.allowed) await commitUsage(tx, scope, 'r' + i); return r; })));
  assert.equal(results.filter(x => x.allowed).length, 10); assert.deepEqual(await usage(scope), { committed: 10, reserved: 0 });
});
