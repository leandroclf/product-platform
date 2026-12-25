import { applyPaymentEvent, claimCheckoutsToVerify, createProductEvent, PostgresOutbox, PostgresPaymentInbox, reconcileInvoices, runReconciliation, verifyCheckout, withTransaction } from '@leandroclf/product-platform-harness';
import { errorCode, eventContext, log, openPool, outboxScope, paymentScope, reconcileStaleSeconds, required, secret, verifyAfterSeconds } from './config.mjs';
import { Simulator } from './simulator.mjs';

const pool = openPool('RUNTIME_PASSWORD', 4), receiverUrl = required('RECEIVER_URL'), receiverKey = secret('RECEIVER_KEY');
const inbox = new PostgresPaymentInbox(pool, { retryDelaySeconds: 5, maxAttempts: 5 });
const outbox = new PostgresOutbox(pool, { retryDelaySeconds: 5, maxAttempts: 10, leaseSeconds: 15 });
let running = true, lastBeat = 0, lastAsk = 0, asking = null;
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => { running = false; log('worker_stopping'); });

async function handlePayment(tx, event) {
  const { statusChanged } = await applyPaymentEvent(tx, paymentScope, event);
  if (event.type !== 'subscription' || !statusChanged) return;
  await subscriptionEvent(tx, 'subscription:' + event.externalEventId, event.tenantId, event.status);
}
async function deliver({ messageId, payload }, signal) {
  const response = await fetch(receiverUrl, { method: 'POST', signal, redirect: 'error', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + receiverKey }, body: JSON.stringify({ messageId, payload }) });
  await response.body?.cancel();
  if (!response.ok) throw new Error('receiver rejected the message');
}

const provider = new Simulator(pool), verifyEveryMs = Math.min(verifyAfterSeconds, 60) * 1000;
const subscriptionEvent = (tx, id, tenantId, outcome) => outbox.enqueueProductEvent(tx, outboxScope, id, createProductEvent(eventContext, 'subscription_changed', { account_id: tenantId, outcome }));
/** Asks the provider about sessions without a known payment, flagged resources and silent subscriptions. One failure never stops the others. */
const onChange = async (tx, x) => { if (x.type === 'subscription') await subscriptionEvent(tx, `checked:${x.resourceId}:${x.status}:${Date.now()}`, x.tenantId, x.status); };
async function askProvider() {
  for (const claimed of await withTransaction(pool, tx => claimCheckoutsToVerify(tx, paymentScope, { limit: 5, retrySeconds: verifyAfterSeconds }))) {
    try { const { status, resolved } = await verifyCheckout(pool, paymentScope, provider, claimed, { onChange }); if (resolved) log('checkout_verified', { status }); }
    catch (error) { log('checkout_verification_failed', { code: errorCode(error) }); }
  }
  const result = await runReconciliation(pool, paymentScope, provider, { staleSeconds: reconcileStaleSeconds, onChange });
  if (result.checked) log('reconciliation', result);
  const invoices = await reconcileInvoices(pool, paymentScope, provider);
  if (invoices.checked) log('invoice_reconciliation', invoices);
}

log('worker_started');
while (running) {
  try {
    if (Date.now() - lastBeat > 5000) {
      await pool.query("INSERT INTO app_worker_heartbeat (worker,beat_at) VALUES ('main',clock_timestamp()) ON CONFLICT (worker) DO UPDATE SET beat_at=EXCLUDED.beat_at");
      lastBeat = Date.now();
    }
    // Runs beside the queues: a slow provider must not delay payments or the heartbeat.
    if (!asking && Date.now() - lastAsk > verifyEveryMs) { lastAsk = Date.now(); asking = askProvider().catch(error => log('worker_error', { code: errorCode(error) })).finally(() => { asking = null; }); }
    const payment = await inbox.processNext(paymentScope, handlePayment), delivery = await outbox.deliverNext(outboxScope, deliver);
    for (const [queue, outcome] of [['inbox', payment], ['outbox', delivery]]) if (outcome !== 'idle') log('queue_step', { queue, outcome });
    if (payment === 'idle' && delivery === 'idle') await new Promise(resolve => setTimeout(resolve, 250));
  } catch (error) {
    log('worker_error', { code: errorCode(error) });
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}
await asking;
await pool.end();
log('worker_stopped');
