// Builds the harness artifact consumed by the reference product.
// Uses the official tsc build when installed. Without it, Node strips types, which does NOT type-check
// and emits no .d.ts; the manifest records that so the result is never mistaken for a release.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, globSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const harness = resolve(import.meta.dirname, '../../..');
const [output] = process.argv.slice(2);
const typechecked = existsSync(join(harness, 'node_modules/.bin/tsc'));

rmSync(join(harness, 'dist'), { recursive: true, force: true });
if (typechecked) execFileSync('npm', ['run', 'build'], { cwd: harness, stdio: 'inherit' });
else {
  for (const file of globSync('src/**/*.ts', { cwd: harness })) {
    const target = join(harness, file.replace(/^src/, 'dist').replace(/\.ts$/, '.js'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, stripTypeScriptTypes(readFileSync(join(harness, file), 'utf8'), { mode: 'transform' }));
  }
}
if (output) {
  const destination = resolve(output);
  mkdirSync(destination, { recursive: true });
  const { name, version } = JSON.parse(readFileSync(join(harness, 'package.json'), 'utf8'));
  execFileSync('npm', ['pack', '--ignore-scripts', '--silent', '--pack-destination', destination], { cwd: harness });
  renameSync(join(destination, `${name.replace('@', '').replace('/', '-')}-${version}.tgz`), join(destination, 'harness.tgz'));
  const sha256 = createHash('sha256').update(readFileSync(join(destination, 'harness.tgz'))).digest('hex');
  writeFileSync(join(destination, 'SHA256SUMS'), `${sha256}  harness.tgz\n`);
  writeFileSync(join(destination, 'artifact.json'), JSON.stringify({ sha256, typechecked }) + '\n');
  console.log(JSON.stringify({ sha256, typechecked }));
}
