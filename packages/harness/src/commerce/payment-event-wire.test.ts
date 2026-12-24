import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { toPaymentEventWire, validatePaymentEventWire } from './payment-event-wire.js';
import type { NormalizedPaymentEvent } from './types.js';

test('matches the canonical kit payment-event corpus', () => {
  const cases = JSON.parse(fs.readFileSync(path.resolve('../kit/contracts/payment-event/fixtures/compatibility-cases.json'), 'utf8'));
  for (const item of cases) {
    if (item.valid) assert.doesNotThrow(() => validatePaymentEventWire(item.event), item.name);
    else assert.throws(() => validatePaymentEventWire(item.event), Error, item.name);
  }
});
test('converts a normalized event without inventing absent fields', () => {
  const event: NormalizedPaymentEvent = { idempotencyKey: 'stripe:evt', gateway: 'stripe', externalEventId: 'evt', externalResourceId: 'pi', type: 'payment', action: 'payment_intent.succeeded', status: 'paid', occurredAt: '2026-10-25T12:00:00.000Z' };
  assert.deepEqual(Object.keys(toPaymentEventWire(event)).sort(), ['action', 'external_event_id', 'external_resource_id', 'gateway', 'idempotency_key', 'occurred_at', 'schema_version', 'status', 'type']);
  assert.equal(toPaymentEventWire({ ...event, amountMinor: 0, currency: 'BRL' }).amount_minor, 0);
  assert.throws(() => toPaymentEventWire({ ...event, currency: 'JPY' }), /currency/);
});
