#!/usr/bin/env node
// Runs the canonical payment-event/v1 corpus against its schema without external dependencies.
// Only the keywords below are interpreted; any other keyword fails instead of being ignored.
const fs = require('fs'), path = require('path');
const root = path.resolve(__dirname, '../contracts/payment-event');
const read = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const annotations = new Set(['$schema', '$id', 'title', 'description']);

function dateTime(value) {
  const local = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(value)?.[1];
  if (!local || Number.isNaN(Date.parse(value))) return false;
  const date = new Date(local + 'Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 19) === local;
}
const types = {
  object: v => v !== null && typeof v === 'object' && !Array.isArray(v),
  string: v => typeof v === 'string',
  integer: v => Number.isInteger(v),
};
const keywords = {
  type: (v, expected) => { if (!types[expected]) throw new Error('unsupported type: ' + expected); return types[expected](v); },
  const: (v, expected) => v === expected,
  enum: (v, expected) => expected.includes(v),
  minLength: (v, n) => typeof v !== 'string' || [...v].length >= n,
  minimum: (v, n) => typeof v !== 'number' || v >= n,
  format: (v, name) => { if (name !== 'date-time') throw new Error('unsupported format: ' + name); return typeof v !== 'string' || dateTime(v); },
  required: (v, names) => !types.object(v) || names.every(name => Object.hasOwn(v, name)),
  properties: (v, properties) => !types.object(v) || Object.entries(properties).every(([name, schema]) => !Object.hasOwn(v, name) || valid(schema, v[name])),
  additionalProperties: (v, allowed, schema) => {
    if (allowed !== false) throw new Error('additionalProperties must be false');
    return !types.object(v) || Object.keys(v).every(name => Object.hasOwn(schema.properties, name));
  },
};
function valid(schema, value) {
  // Evaluate every keyword so an unsupported one is reported regardless of the value.
  return Object.entries(schema).filter(([name]) => !annotations.has(name)).map(([name, expected]) => {
    if (!keywords[name]) throw new Error('unsupported schema keyword: ' + name);
    return keywords[name](value, expected, schema);
  }).every(Boolean);
}

function run(schema = read('v1.schema.json'), cases = read('fixtures/compatibility-cases.json'), contract = 'payment-event/v1') {
  if (!cases.some(x => x.valid) || !cases.some(x => !x.valid)) throw new Error('corpus needs valid and invalid cases');
  for (const item of cases) if (valid(schema, item.event) !== item.valid) throw new Error(contract + ' mismatch: ' + item.name);
  return cases.length;
}
module.exports = { run };
if (require.main === module) console.log(`PaymentEvent v1 conformance: OK (${run()} cases)`);
