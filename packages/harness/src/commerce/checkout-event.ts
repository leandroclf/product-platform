/** Normalized form of the kit contract checkout-event/v1. It links a session to an intent and never moves money. */
export interface CheckoutEvent {
  gateway: 'stripe'; externalEventId: string; sessionId: string; intentId: string; customerId: string;
  mode: 'payment' | 'subscription'; status: 'open' | 'complete' | 'expired'; paymentStatus: 'unpaid' | 'failed' | 'paid';
  resourceId?: string; action: string; occurredAt: string;
}
export interface CheckoutEventWire {
  schema_version: '1.0'; gateway: 'stripe'; external_event_id: string; session_id: string; intent_id: string; customer_id: string;
  mode: string; status: string; payment_status: string; resource_id?: string; action: string; occurred_at: string;
}
const text = ['external_event_id', 'session_id', 'intent_id', 'customer_id', 'action', 'occurred_at'] as const;
const choices: Record<string, readonly string[]> = {
  schema_version: ['1.0'], gateway: ['stripe'], mode: ['payment', 'subscription'],
  status: ['open', 'complete', 'expired'], payment_status: ['unpaid', 'failed', 'paid'],
};
const allowed = new Set<string>([...text, ...Object.keys(choices), 'resource_id']);

export function validateCheckoutEventWire(value: unknown): CheckoutEventWire {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('checkout event must be an object');
  const event = value as Record<string, unknown>;
  if (Object.keys(event).some(key => !allowed.has(key))) throw new Error('unknown checkout event field');
  for (const [key, values] of Object.entries(choices)) if (typeof event[key] !== 'string' || !values.includes(event[key] as string)) throw new Error('invalid checkout event field: ' + key);
  for (const key of [...text, ...('resource_id' in event ? ['resource_id'] : [])]) if (typeof event[key] !== 'string' || event[key] === '') throw new Error('invalid checkout event field: ' + key);
  const local = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(event.occurred_at as string)?.[1];
  const date = new Date(local + 'Z');
  if (!local || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 19) !== local) throw new Error('invalid checkout event timestamp');
  return value as CheckoutEventWire;
}
export function toCheckoutEventWire(event: CheckoutEvent): CheckoutEventWire {
  return validateCheckoutEventWire({
    schema_version: '1.0', gateway: event.gateway, external_event_id: event.externalEventId, session_id: event.sessionId,
    intent_id: event.intentId, customer_id: event.customerId, mode: event.mode, status: event.status, payment_status: event.paymentStatus,
    ...(event.resourceId === undefined ? {} : { resource_id: event.resourceId }), action: event.action, occurred_at: event.occurredAt,
  });
}
