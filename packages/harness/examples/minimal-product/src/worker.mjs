import { applyPaymentEvent, createProductEvent, PostgresOutbox, PostgresPaymentInbox } from '@leandroclf/product-platform-harness';
import { errorCode, eventContext, log, openPool, outboxScope, paymentScope, required, secret } from './config.mjs';

const pool = openPool('RUNTIME_PASSWORD', 4), receiverUrl = required('RECEIVER_URL'), receiverKey = secret('RECEIVER_KEY');
const inbox = new PostgresPaymentInbox(pool, { retryDelaySeconds: 5, maxAttempts: 5 });
const outbox = new PostgresOutbox(pool, { retryDelaySeconds: 5, maxAttempts: 10, leaseSeconds: 15 });
let running = true, lastBeat = 0;
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => { running = false; log('worker_stopping'); });

async function handlePayment(tx, event) {
  const { statusChanged } = await applyPaymentEvent(tx, paymentScope, event);
  if (event.type !== 'subscription' || !statusChanged) return;
  await outbox.enqueueProductEvent(tx, outboxScope, 'subscription:' + event.externalEventId,
    createProductEvent(eventContext, 'subscription_changed', { account_id: event.tenantId, outcome: event.status }));
}
async function deliver({ messageId, payload }, signal) {
  const response = await fetch(receiverUrl, { method: 'POST', signal, redirect: 'error', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + receiverKey }, body: JSON.stringify({ messageId, payload }) });
  await response.body?.cancel();
  if (!response.ok) throw new Error('receiver rejected the message');
}

log('worker_started');
while (running) {
  try {
    if (Date.now() - lastBeat > 5000) {
      await pool.query("INSERT INTO app_worker_heartbeat (worker,beat_at) VALUES ('main',clock_timestamp()) ON CONFLICT (worker) DO UPDATE SET beat_at=EXCLUDED.beat_at");
      lastBeat = Date.now();
    }
    const payment = await inbox.processNext(paymentScope, handlePayment), delivery = await outbox.deliverNext(outboxScope, deliver);
    for (const [queue, outcome] of [['inbox', payment], ['outbox', delivery]]) if (outcome !== 'idle') log('queue_step', { queue, outcome });
    if (payment === 'idle' && delivery === 'idle') await new Promise(resolve => setTimeout(resolve, 250));
  } catch (error) {
    log('worker_error', { code: errorCode(error) });
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}
await pool.end();
log('worker_stopped');
