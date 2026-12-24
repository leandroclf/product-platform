import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { applyPaymentEvent, beginCheckout, bindPurchase, claimCheckoutsToVerify, recordCheckout, withTransaction } from '../dist/index.js';
import { openDatabase } from './support/database.mjs';

const directory = new URL('../migrations/', import.meta.url), scope = { productId: 'fixture-product', providerAccountId: 'fixture-account', gateway: 'stripe', environment: 'sandbox' };
const offer = { planId: 'pack', mode: 'payment', priceId: 'price_pack' };
test('data migrations work on the rows they are meant for', async () => {
  const files = (await readdir(directory)).filter(x => x.endsWith('.sql')).sort(), at = files.indexOf('013_invoice_recovery.sql'), db = await openDatabase(files.slice(0, at)), pool = db.pool();
  try {
    // Paid at the provider; what is known locally is the last event of the payment.
    for (const [name, status] of [['lost', 'failed'], ['waiting', 'pending'], ['known', 'paid']]) {
      await withTransaction(pool, async tx => {
        await beginCheckout(tx, scope, { intentId: 'i-' + name, tenantId: 't-' + name, offer, successUrl: 'https://app.test/ok', cancelUrl: 'https://app.test/no' });
        await recordCheckout(tx, scope, { intentId: 'i-' + name, attempt: 1, sessionId: 'cs_' + name, url: 'https://pay.test/' + name });
        await bindPurchase(tx, scope, 'i-' + name, 'pi_' + name);
        await applyPaymentEvent(tx, scope, { idempotencyKey: name, gateway: 'stripe', externalEventId: 'evt_' + name, externalResourceId: 'pi_' + name, type: 'payment', action: 'x', status, tenantId: 't-' + name, occurredAt: new Date(Date.now() - 60_000).toISOString(), amountMinor: 100, currency: 'BRL' });
      });
    }
    await db.query("UPDATE product_checkout_v1 SET status='complete',payment_status='paid',expires_at=clock_timestamp()-interval '1 hour',next_check_at=clock_timestamp()-interval '1 minute',resolved_at=NULL");
    for (const file of files.slice(at)) await db.exec(await readFile(new URL(file, directory), 'utf8'));
    const claimed = await withTransaction(pool, tx => claimCheckoutsToVerify(tx, scope)); assert.deepEqual(claimed.map(x => x.sessionId).sort(), ['cs_lost', 'cs_waiting']);
  } finally { await db.destroy(); }
});
