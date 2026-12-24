import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMetrics, type MetricSample } from './metrics.js';

const sample = (extra: Partial<MetricSample> = {}): MetricSample => ({ name: 'queue_messages', help: 'Messages', type: 'gauge', value: 1, ...extra });
test('groups series and sorts labels', () => {
  assert.equal(renderMetrics([sample({ labels: { state: 'pending', queue: 'inbox' } }), sample({ value: 0, labels: { state: 'done', queue: 'inbox' } })]),
    '# HELP queue_messages Messages\n# TYPE queue_messages gauge\nqueue_messages{queue="inbox",state="pending"} 1\nqueue_messages{queue="inbox",state="done"} 0\n');
});
test('omits unavailable values and keeps observed zero', () => {
  assert.equal(renderMetrics([sample({ value: null })]), '');
  assert.match(renderMetrics([sample({ value: 0 })]), /queue_messages 0/);
});
test('refuses identities, even without a value', () => {
  for (const label of ['tenant_id', 'account_id', 'event_id', 'email']) assert.throws(() => renderMetrics([sample({ value: null, labels: { [label]: 'x' } as never })]), /not allowed/);
});
test('escapes label values', () => {
  assert.ok(renderMetrics([sample({ labels: { state: 'a"b\\c\nd' } })]).includes('state="a\\"b\\\\c\\nd"'));
});
test('refuses invalid, conflicting and duplicate series', () => {
  for (const bad of [{ name: 'Bad-Name' }, { value: NaN }, { value: Infinity }, { type: 'counter' as const, value: -1 }]) assert.throws(() => renderMetrics([sample(bad)]), /invalid/);
  assert.throws(() => renderMetrics([sample(), sample()]), /duplicate/);
  assert.throws(() => renderMetrics([sample(), sample({ help: 'Other', labels: { state: 'x' } })]), /conflicting/);
});
