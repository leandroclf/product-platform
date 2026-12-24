import { readFileSync } from 'node:fs';
import { StaticOfferCatalog, StaticPlanCatalog } from '@leandroclf/product-platform-harness';
import { parseDatabaseUrl, Pool } from './pg-wire.mjs';

export const required = name => {
  const value = process.env[name];
  if (!value) throw new Error('missing configuration: ' + name);
  return value;
};
export const secret = name => {
  const value = readFileSync(required(name + '_FILE'), 'utf8').trim();
  if (value.length < 32) throw new Error('secret is too short: ' + name);
  return value;
};

// This product only runs with a synthetic gateway. Refusing other values prevents accidental promotion.
if (required('APP_ENVIRONMENT') !== 'sandbox') throw new Error('the reference product only supports the sandbox environment');

export const productId = 'minimal-product', environment = 'sandbox';
export const paymentScope = { productId, gateway: 'stripe', providerAccountId: 'local-synthetic', environment };
export const outboxScope = { productId, environment };
export const graceSeconds = 3 * 86_400;
export const plans = new StaticPlanCatalog([
  { id: 'starter', capabilities: { reports: 3 } },
  { id: 'pro', capabilities: { reports: null } },
  { id: 'pack', capabilities: { reports: 5 } },
]);
// Fictitious prices. Taking an offer off sale keeps the plan above for whoever already bought it.
export const offers = new StaticOfferCatalog([
  { planId: 'starter', mode: 'subscription', priceId: 'price_sim_starter', amountMinor: 4900, currency: 'BRL', interval: 'month', onSale: true },
  { planId: 'pro', mode: 'subscription', priceId: 'price_sim_pro', amountMinor: 14900, currency: 'BRL', interval: 'month', onSale: true },
  { planId: 'pack', mode: 'payment', priceId: 'price_sim_pack', amountMinor: 1900, currency: 'BRL', onSale: true },
]);
export const publicOrigin = process.env.PUBLIC_ORIGIN ?? 'http://127.0.0.1:18190';
export const reconcileStaleSeconds = Number(process.env.RECONCILE_STALE_SECONDS ?? 40 * 86_400);
export const verifyAfterSeconds = Number(process.env.CHECKOUT_VERIFY_SECONDS ?? 600);
export const release = {
  sha: required('RELEASE_SHA'),
  artifact: JSON.parse(readFileSync(new URL('../vendor/artifact.json', import.meta.url), 'utf8')),
};
export const eventContext = { productId, environment, releaseSha: release.sha };

export function openPool(passwordName = 'RUNTIME_PASSWORD', max = 10, parameters = {}) {
  return new Pool({
    ...parseDatabaseUrl(required('DATABASE_URL'), secret(passwordName)), max,
    parameters: { statement_timeout: 10_000, idle_in_transaction_session_timeout: 30_000, application_name: productId, ...parameters },
  });
}

/** Structured log without payloads, identifiers of customers or error messages. */
export function log(event, fields = {}) {
  console.log(JSON.stringify({ time: new Date().toISOString(), event, release: release.sha, ...fields }));
}
export const errorCode = error => error?.code ?? error?.name ?? 'Error';
