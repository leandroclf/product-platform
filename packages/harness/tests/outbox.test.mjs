import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createProductEvent, PostgresOutbox, withTransaction } from '../dist/index.js';
import { openDatabase } from './support/database.mjs';

let db, pool, sequence = 0;
before(async () => { db = await openDatabase(['004_outbox.sql']); pool = db.pool(); });
after(() => db.destroy());
const fresh = () => ({ productId: 'fixture-' + (++sequence), environment: 'test' });
const message = (messageId, payload = { n: 1 }) => ({ messageId, topic: 'demo.v1', payload });
const put = (outbox, scope, value) => withTransaction(pool, tx => outbox.enqueue(tx, scope, value));
const row = async (scope, id) => (await db.query('SELECT * FROM product_outbox_v1 WHERE product_id=$1 AND message_id=$2', [scope.productId, id])).rows[0];
const expireLease = scope => db.query("UPDATE product_outbox_v1 SET available_at=clock_timestamp()-interval '1 second' WHERE product_id=$1", [scope.productId]);
const ok = async () => {};
const fail = async () => { throw new Error('sensitive destination error'); };

test('a rolled back domain change leaves no message', async () => {
  const outbox = new PostgresOutbox(pool), scope = fresh();
  await assert.rejects(() => withTransaction(pool, async tx => { await outbox.enqueue(tx, scope, message('m')); throw new Error('domain failure'); }), /domain failure/);
  assert.equal(await outbox.deliverNext(scope, ok), 'idle');
});
test('identity ignores key order and rejects different content', async () => {
  const outbox = new PostgresOutbox(pool), scope = fresh();
  assert.equal(await put(outbox, scope, message('m', { a: 1, b: { c: 2, d: 3 } })), 'enqueued');
  assert.equal(await put(outbox, scope, message('m', { b: { d: 3, c: 2 }, a: 1 })), 'duplicate');
  await assert.rejects(() => put(outbox, scope, message('m', { a: 2 })), /identity collision/);
  await assert.rejects(() => put(outbox, scope, message('big', { x: 'x'.repeat(70_000) })), /too large/);
  await assert.rejects(() => put(outbox, scope, message('list', [])), /must be an object/);
});
test('delivery happens once and carries a stable identity', async () => {
  const outbox = new PostgresOutbox(pool), scope = fresh(), seen = [];
  await put(outbox, scope, message('m', { value: 'x' }));
  assert.equal(await outbox.deliverNext(scope, async m => { seen.push([m.messageId, m.topic, m.payload.value, m.attempt]); }), 'delivered');
  assert.equal(await outbox.deliverNext(scope, ok), 'idle');
  assert.deepEqual(seen, [['m', 'demo.v1', 'x', 1]]);
});
test('failures are bounded, not persisted, and replay is audited', async () => {
  const outbox = new PostgresOutbox(pool, { maxAttempts: 2, retryDelaySeconds: 0 }), scope = fresh();
  await put(outbox, scope, message('m'));
  assert.equal(await outbox.deliverNext(scope, fail), 'retry'); assert.equal(await outbox.deliverNext(scope, fail), 'dead_letter'); assert.equal(await outbox.deliverNext(scope, ok), 'idle');
  assert.equal(JSON.stringify(await row(scope, 'm')).includes('sensitive'), false);
  const request = { replayId: 'r1', actorId: 'operator', reasonCode: 'restored' };
  assert.equal(await outbox.replay(scope, 'm', request), 'replayed'); assert.equal(await outbox.replay(scope, 'm', request), 'duplicate');
  await assert.rejects(() => outbox.replay(scope, 'm', { ...request, actorId: 'other' }), /identity collision/);
  await assert.rejects(() => outbox.replay(scope, 'm', { ...request, replayId: 'r2' }), /only a dead-letter/);
  await assert.rejects(() => outbox.replay(scope, 'missing', { ...request, replayId: 'r3' }), /unknown/);
  assert.equal(await outbox.deliverNext(scope, ok), 'delivered');
  assert.equal((await db.query('SELECT * FROM product_outbox_replay_v1 WHERE product_id=$1', [scope.productId])).rows.length, 1);
});
test('a late worker cannot confirm a message reclaimed by another', async () => {
  const outbox = new PostgresOutbox(pool), scope = fresh(), attempts = [];
  await put(outbox, scope, message('m'));
  const late = await outbox.deliverNext(scope, async first => {
    attempts.push(first.attempt); await expireLease(scope);
    assert.equal(await outbox.deliverNext(scope, async second => { attempts.push(second.attempt); }), 'delivered');
  });
  assert.equal(late, 'lease_lost'); assert.deepEqual(attempts, [1, 2]); assert.equal((await row(scope, 'm')).state, 'delivered');
});
test('a message that keeps crashing workers ends in dead letter', async () => {
  const outbox = new PostgresOutbox(pool, { maxAttempts: 1 }), scope = fresh();
  await put(outbox, scope, message('m'));
  await db.query("UPDATE product_outbox_v1 SET attempts=1,lease_token='crashed' WHERE product_id=$1", [scope.productId]);
  assert.equal(await outbox.deliverNext(scope, ok), 'dead_letter'); assert.equal((await outbox.stats(scope)).deadLetter, 1);
});
test('a delivery that ignores cancellation does not hold the worker', async () => {
  const outbox = new PostgresOutbox(pool, { leaseSeconds: 1, retryDelaySeconds: 0 }), scope = fresh();
  await put(outbox, scope, message('m'));
  assert.equal(await outbox.deliverNext(scope, () => new Promise(() => { setTimeout(() => {}, 1200); })), 'retry');
});
test('product events are validated against the contract and the scope', async () => {
  const outbox = new PostgresOutbox(pool), scope = fresh();
  const event = createProductEvent({ productId: scope.productId, environment: 'test', releaseSha: 'sha' }, 'feature_used', { feature: 'reports' });
  const add = value => withTransaction(pool, tx => outbox.enqueueProductEvent(tx, scope, 'e1', value));
  await assert.rejects(() => add({ ...event, email: 'x@example.invalid' }), /unknown product event field/);
  await assert.rejects(() => add({ ...event, product_id: 'other' }), /outbox scope/);
  assert.equal(await add(event), 'enqueued');
});
test('stats are aggregates and scoped', async () => {
  const outbox = new PostgresOutbox(pool), scope = fresh();
  assert.deepEqual(await outbox.stats(scope), { pending: 0, delivered: 0, deadLetter: 0, oldestPendingAgeSeconds: null });
  await put(outbox, scope, message('m')); const stats = await outbox.stats(scope);
  assert.equal(stats.pending, 1); assert.ok(stats.oldestPendingAgeSeconds >= 0);
});
test('concurrent workers share the queue without duplicates', async t => {
  if (!db.concurrent) return t.skip('requires independent PostgreSQL sessions');
  const outbox = new PostgresOutbox(pool), scope = fresh(), seen = [];
  await withTransaction(pool, async tx => { for (let i = 0; i < 30; i++) await outbox.enqueue(tx, scope, message('m' + i)); });
  const drain = async () => { while (await outbox.deliverNext(scope, async m => { seen.push(m.messageId); await new Promise(r => setTimeout(r, 3)); }) !== 'idle'); };
  await Promise.all([drain(), drain(), drain(), drain()]);
  assert.equal(seen.length, 30); assert.equal(new Set(seen).size, 30);
});
