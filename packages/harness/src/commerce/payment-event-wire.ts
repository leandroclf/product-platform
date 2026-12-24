import type { NormalizedPaymentEvent } from './types.js';

/** Transport form of the kit contract payment-event/v1. */
export interface PaymentEventWire {
  schema_version: '1.0'; idempotency_key: string; gateway: 'stripe' | 'mercado_pago';
  external_event_id: string; external_resource_id: string; type: 'payment' | 'subscription';
  action: string; status: string; occurred_at: string;
  amount_minor?: number; currency?: 'BRL' | 'USD' | 'EUR'; tenant_id?: string; raw_type?: string;
}
const requiredText = ['idempotency_key', 'external_event_id', 'external_resource_id', 'action', 'status', 'occurred_at'];
const allowed = new Set([...requiredText, 'schema_version', 'gateway', 'type', 'amount_minor', 'currency', 'tenant_id', 'raw_type']);

function isDateTime(value: string): boolean {
  const local = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(value)?.[1];
  if (!local || Number.isNaN(Date.parse(value))) return false;
  const date = new Date(local + 'Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 19) === local;
}

export function validatePaymentEventWire(value: unknown): PaymentEventWire {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('payment event must be an object');
  const event = value as Record<string, unknown>;
  if (Object.keys(event).some(key => !allowed.has(key))) throw new Error('unknown payment event field');
  if (event.schema_version !== '1.0') throw new Error('unsupported payment event version');
  for (const key of requiredText) if (typeof event[key] !== 'string' || event[key] === '') throw new Error('invalid payment event field: ' + key);
  if (event.gateway !== 'stripe' && event.gateway !== 'mercado_pago') throw new Error('invalid payment event gateway');
  if (event.type !== 'payment' && event.type !== 'subscription') throw new Error('invalid payment event type');
  if ('amount_minor' in event && (!Number.isInteger(event.amount_minor) || (event.amount_minor as number) < 0)) throw new Error('invalid payment event amount');
  if ('currency' in event && !['BRL', 'USD', 'EUR'].includes(event.currency as string)) throw new Error('invalid payment event currency');
  for (const key of ['tenant_id', 'raw_type']) if (key in event && typeof event[key] !== 'string') throw new Error('invalid payment event field: ' + key);
  if (!isDateTime(event.occurred_at as string)) throw new Error('invalid payment event timestamp');
  return value as PaymentEventWire;
}

export function toPaymentEventWire(event: NormalizedPaymentEvent): PaymentEventWire {
  const optional = { amount_minor: event.amountMinor, currency: event.currency, tenant_id: event.tenantId, raw_type: event.rawType };
  return validatePaymentEventWire({
    schema_version: '1.0', idempotency_key: event.idempotencyKey, gateway: event.gateway,
    external_event_id: event.externalEventId, external_resource_id: event.externalResourceId,
    type: event.type, action: event.action, status: event.status, occurred_at: event.occurredAt,
    ...Object.fromEntries(Object.entries(optional).filter(([, field]) => field !== undefined)),
  });
}
