const test = require('node:test'), assert = require('node:assert/strict');
const { run } = require('./conformance-payment-event.cjs');

test('schema and corpus agree', () => assert.ok(run() > 0));
test('a wrong expectation is reported by name', () => {
  assert.throws(() => run(undefined, [{ name: 'wrong', valid: true, event: {} }, { name: 'x', valid: false, event: {} }]), /mismatch: wrong/);
});
test('an unsupported keyword fails instead of being ignored', () => {
  const cases = [{ name: 'a', valid: true, event: 'a' }, { name: 'b', valid: false, event: 1 }];
  assert.throws(() => run({ type: 'string', pattern: '^a$' }, cases), /unsupported schema keyword: pattern/);
});
test('a one-sided corpus is rejected', () => assert.throws(() => run({}, [{ name: 'a', valid: true, event: {} }]), /valid and invalid/));
