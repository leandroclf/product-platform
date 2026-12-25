#!/usr/bin/env node
// Runs the checkout-event/v1 corpus with the same dependency-free schema interpreter used for payment-event/v1.
const path = require('path');
const { run } = require('./conformance-payment-event.cjs');
const root = path.resolve(__dirname, '../contracts/checkout-event');
const total = run(require(path.join(root, 'v1.schema.json')), require(path.join(root, 'fixtures/compatibility-cases.json')), 'checkout-event/v1');
console.log(`CheckoutEvent v1 conformance: OK (${total} cases)`);
