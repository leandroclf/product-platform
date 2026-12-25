// Short load check for the local deployment: 20 clients, 30 seconds. It is a regression guard, not a capacity claim.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { client } from './smoke.mjs';

export async function load(localDir, port, { clients = 20, seconds = 30, pauseMs = 150 } = {}) {
  const { call, admin } = await client(localDir, port), run = randomBytes(5).toString('hex'), times = [], statuses = {}, end = Date.now() + seconds * 1000;
  const keys = await Promise.all(Array.from({ length: clients }, async (_, i) => (await call('POST', '/admin/tenants', { key: admin, body: { tenantId: `load-${run}-${i}` } })).body.apiKey));
  await Promise.all(keys.map(async key => {
    for (let i = 0; Date.now() < end; i++) {
      const started = performance.now();
      const { status } = i % 4 ? await call('GET', '/access', { key }) : await call('POST', '/checkout', { key, body: { intentId: 'load', planId: 'pack' } });
      times.push(performance.now() - started); statuses[status] = (statuses[status] ?? 0) + 1;
      await new Promise(resolve => setTimeout(resolve, pauseMs));
    }
  }));
  times.sort((a, b) => a - b);
  const at = q => Math.round(times[Math.floor((times.length - 1) * q)]), result = { clients, seconds, requests: times.length, statuses, p50Ms: at(0.5), p95Ms: at(0.95), maxMs: at(1) };
  assert.ok(Object.keys(statuses).every(x => Number(x) < 500), 'server errors under load: ' + JSON.stringify(result)); assert.ok(result.p95Ms < 1000, 'p95 above one second: ' + JSON.stringify(result));
  return result;
}
