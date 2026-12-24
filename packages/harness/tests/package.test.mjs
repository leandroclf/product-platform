import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './support/database.mjs';

const harness = fileURLToPath(new URL('..', import.meta.url)), read = path => readFileSync(join(harness, path), 'utf8');
test('the packed artifact installs, imports and carries what the guides mention', () => {
  const work = mkdtempSync(join(tmpdir(), 'harness-pack-'));
  try {
    // npm 12 returns an object keyed by package; older versions return a list.
    const [{ filename, files }] = Object.values(JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', work], { cwd: harness, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, npm_config_cache: join(work, 'cache') } })));
    const target = join(work, 'node_modules/@leandroclf/product-platform-harness'); mkdirSync(target, { recursive: true });
    execFileSync('tar', ['-xzf', join(work, filename), '--strip-components=1', '-C', target]);
    writeFileSync(join(work, 'use.mjs'), "import * as h from '@leandroclf/product-platform-harness'; for (const x of ['beginCheckout','verifyCheckout','issueInvoice','issueApiKey','consumeRate','exportTenant','runReconciliation','purgeFinished','StripeAdapter']) if (typeof h[x] !== 'function') throw new Error(x);");
    execFileSync(process.execPath, [join(work, 'use.mjs')]);
    const names = files.map(x => x.path);
    for (const migration of readdirSync(join(harness, 'migrations'))) assert.ok(names.includes('migrations/' + migration), migration);
    for (const name of ['CHANGELOG.md', 'SECURITY.md', 'docs/COMMERCE.md', 'docs/UPGRADE-0.3.md']) assert.ok(names.includes(name), name);
    assert.ok(!names.some(x => /\.test\.|examples|\.local|secret/.test(x)), 'unexpected files in the package');
  } finally { rmSync(work, { recursive: true, force: true }); }
});
test('both packages and the changelog agree on the version, and nothing is needed at runtime', () => {
  const manifest = JSON.parse(read('package.json')); assert.equal(manifest.dependencies, undefined);
  assert.ok(read('packages/python/pyproject.toml').includes(`version = "${manifest.version}"`)); assert.equal(JSON.parse(read('package-lock.json')).version, manifest.version); assert.ok(read('CHANGELOG.md').includes('## ' + manifest.version));
});
test('adopting every migration leaves the product tables untouched', async () => {
  const db = await openDatabase([]);
  try {
    await db.exec("CREATE TABLE customer (id int PRIMARY KEY, name text); INSERT INTO customer VALUES (1,'kept')");
    for (const name of readdirSync(join(harness, 'migrations')).sort()) await db.exec(read('migrations/' + name));
    assert.deepEqual((await db.query('SELECT * FROM customer')).rows, [{ id: 1, name: 'kept' }]);
    const { rows } = await db.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name NOT LIKE 'product\\_%' AND table_name<>'customer'"); assert.deepEqual(rows, []);
  } finally { await db.destroy(); }
});
