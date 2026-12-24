import { applyCheckoutEvent, applyPaymentEvent, claimCheckoutsToVerify, createProductEvent, PostgresOutbox, PostgresPaymentInbox, withTransaction } from '@leandroclf/product-platform-harness';
import { errorCode, eventContext, log, openPool, outboxScope, paymentScope, required, secret, verifyAfterSeconds } from './config.mjs';
import { Simulator } from './simulator.mjs';

const pool = openPool('RUNTIME_PASSWORD', 4), receiverUrl = required('RECEIVER_URL'), receiverKey = secret('RECEIVER_KEY');
const inbox = new PostgresPaymentInbox(pool, { retryDelaySeconds: 5, maxAttempts: 5 });
const outbox = new PostgresOutbox(pool, { retryDelaySeconds: 5, maxAttempts: 10, leaseSeconds: 15 });
let running = true, lastBeat = 0, lastVerify = 0;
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

/** Resolves checkouts whose webhook never arrived. Each session is independent: one failure waits for its next turn. */
const provider = new Simulator(pool), verifyEveryMs = Math.min(verifyAfterSeconds, 60) * 1000;
async function verifyCheckouts() {
  for (const { sessionId, tenantId } of await withTransaction(pool, tx => claimCheckoutsToVerify(tx, paymentScope, { retrySeconds: verifyAfterSeconds }))) {
    try {
      const event = await provider.retrieveSession(sessionId);
      const { status } = await withTransaction(pool, tx => applyCheckoutEvent(tx, paymentScope, tenantId, event));
      if (status !== 'open') log('checkout_verified', { status });
    } catch (error) { log('checkout_verification_failed', { code: errorCode(error) }); }
  }
}

log('worker_started');
while (running) {
  try {
    if (Date.now() - lastBeat > 5000) {
      await pool.query("INSERT INTO app_worker_heartbeat (worker,beat_at) VALUES ('main',clock_timestamp()) ON CONFLICT (worker) DO UPDATE SET beat_at=EXCLUDED.beat_at");
      lastBeat = Date.now();
    }
    if (Date.now() - lastVerify > verifyEveryMs) { lastVerify = Date.now(); await verifyCheckouts(); }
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
