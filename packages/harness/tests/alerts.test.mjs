import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../examples/minimal-product/' + path, import.meta.url), 'utf8');
test('every alert reads a metric the product exposes and has a runbook section', () => {
  const rules = [...read('ops/alerts.yaml').matchAll(/alert: (\w+)\s+expr: '([^']+)'/g)], server = read('src/server.mjs'), sections = new Set([...read('ops/RUNBOOK.md').matchAll(/^## (\w+)$/gm)].map(x => x[1]));
  assert.ok(rules.length >= 7);
  for (const [, name, expression] of rules) {
    const metric = /product_\w+/.exec(expression)[0]; assert.ok(server.includes(`'${metric}'`), name + ' reads an unknown metric: ' + metric); assert.ok(sections.has(name), name + ' has no runbook section');
    for (const [, value] of expression.matchAll(/(?:queue|state)="(\w+)"/g)) assert.ok(server.includes(`'${value}'`), name + ' uses an unknown label: ' + value);
  }
});
