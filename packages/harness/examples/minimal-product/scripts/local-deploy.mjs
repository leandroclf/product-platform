// Local Docker deployment of the reference product. Usage: up [ref] | rollback | status | down
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, relative, resolve } from 'node:path';
import { smoke, verifyPersisted } from './smoke.mjs';

const product = resolve(import.meta.dirname, '..'), harness = resolve(product, '../..'), repository = resolve(harness, '../..');
const local = join(product, '.local'), stateFile = join(local, 'state.json'), port = process.env.APP_PORT ?? '18190';
const nodeImage = 'node:24.22.1-alpine', postgresImage = 'postgres:16.16-alpine';
const run = (command, args, options = {}) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64e6, ...options });
const say = (step, detail = '') => console.log('[local-deploy] ' + step + (detail ? ': ' + detail : ''));
const readState = () => existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : { current: null, previous: null };
const sourceOf = sha => join(local, 'build', sha), exampleOf = sha => join(sourceOf(sha), relative(repository, product));
// The artifact checksum is part of the tag, so rebuilding a commit never replaces the image kept for rollback.
const imageOf = ({ sha, artifact }) => `lf-minimal-product:${sha}-${artifact.sha256.slice(0, 12)}`;

// Each version runs with the compose file of its own commit.
const compose = (target, ...args) => run('docker', ['compose', '-f', join(exampleOf(target.sha), 'compose.yaml'), ...args], { env: { ...process.env, APP_IMAGE: imageOf(target), LOCAL_DIR: local, APP_PORT: port } });

function secrets() {
  mkdirSync(join(local, 'secrets'), { recursive: true, mode: 0o700 });
  for (const name of ['owner_password', 'runtime_password', 'admin_key', 'receiver_key', 'webhook_secret']) {
    const file = join(local, 'secrets', name);
    if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 });
  }
}

/** Builds from the committed tree, never from the working directory. */
function build(sha) {
  const source = sourceOf(sha), example = exampleOf(sha);
  rmSync(source, { recursive: true, force: true }); mkdirSync(source, { recursive: true });
  const archive = join(local, 'build', sha + '.tar');
  run('git', ['-C', repository, 'archive', '--output', archive, sha, 'packages/harness', 'packages/kit']);
  run('tar', ['-xf', archive, '-C', source]); rmSync(archive);
  const modules = join(harness, 'node_modules');
  if (existsSync(modules)) symlinkSync(modules, join(source, 'packages/harness/node_modules'));
  run('node', ['--no-warnings', join(example, 'scripts/build-artifact.mjs'), join(example, 'vendor')]);
  const target = { sha, artifact: JSON.parse(readFileSync(join(example, 'vendor/artifact.json'), 'utf8')) };
  run('docker', ['build', '--quiet', '--pull=false', '--build-arg', 'RELEASE_SHA=' + sha, '-t', imageOf(target), example]);
  return target;
}

function unitTests(sha) { run('node', ['--test', 'dist/**/*.test.js'], { cwd: join(sourceOf(sha), 'packages/harness') }); }

function integrationTests(sha) {
  const name = 'lf-harness-test-' + randomBytes(4).toString('hex'), password = randomBytes(16).toString('hex');
  run('docker', ['network', 'create', '--internal', name]);
  try {
    run('docker', ['run', '-d', '--pull=never', '--name', name, '--network', name, '--tmpfs', '/var/lib/postgresql/data', '-e', 'POSTGRES_PASSWORD=' + password, postgresImage]);
    for (let attempt = 0; ; attempt++) {
      try { run('docker', ['exec', name, 'pg_isready', '-h', '127.0.0.1'], { stdio: 'ignore' }); break; }
      catch (error) { if (attempt > 60) throw error; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500); }
    }
    run('docker', ['run', '--rm', '--pull=never', '--network', name, '-v', join(sourceOf(sha), 'packages') + ':/w/packages:ro', '-w', '/w/packages/harness',
      '-e', `TEST_DATABASE_URL=postgres://postgres:${password}@${name}:5432/postgres`, nodeImage, 'sh', '-c', 'node --test tests/*.test.mjs']);
  } finally {
    try { run('docker', ['rm', '-f', '-v', name], { stdio: 'ignore' }); } finally { run('docker', ['network', 'rm', name], { stdio: 'ignore' }); }
  }
}

/** Container hardening only. It is not a dependency scan or a security review. */
function hardening(target) {
  const [image] = JSON.parse(run('docker', ['image', 'inspect', imageOf(target)]));
  assert.equal(image.Config.User, 'node'); assert.equal(image.Config.Labels['org.opencontainers.image.revision'], target.sha);
  assert.ok(!image.Config.Env.some(x => /password|secret|key|token/i.test(x.split('=')[0])), 'image embeds a secret');
  const { services } = JSON.parse(compose(target, 'config', '--format', 'json'));
  for (const [name, service] of Object.entries(services)) {
    assert.ok(service.read_only && service.cap_drop?.includes('ALL') && service.security_opt?.includes('no-new-privileges:true'), name + ' is not hardened');
    assert.ok(!service.privileged && (service.ports ?? []).every(x => x.host_ip === '127.0.0.1'), name + ' is exposed');
  }
}

/** Reuses the kit G6 policy as a preview plan. The policy validates; it never authorizes. */
function gate({ sha, artifact }, previousArtifact) {
  const checks = { build: true, unit: true, security: true, integration: true, smoke: false, health: false };
  const previous = previousArtifact && previousArtifact !== artifact.sha256 ? previousArtifact : null;
  const plan = {
    schema_version: '1.0', product: 'minimal-product', source_sha: sha, artifact_sha256: artifact.sha256, artifact_ref: 'local/harness.tgz@sha256:' + artifact.sha256,
    environment: 'preview', previous_artifact_sha256: previous, checks, approval: 'pending',
    evidence: { source_sha: sha, artifact_sha256: artifact.sha256, checks_sha: createHash('sha256').update(JSON.stringify(Object.fromEntries(Object.entries(checks).sort()))).digest('hex'), checked_environment: 'preview', approved_by: null, approved_source_sha: null, approved_artifact_sha256: null, approved_environment: null, rollback_artifact_sha256: previous },
  };
  // The policy only sees booleans; keep next to the plan what each one stands for.
  writeFileSync(join(local, 'deployment-evidence.json'), JSON.stringify({
    source_sha: sha, artifact_sha256: artifact.sha256, typechecked: artifact.typechecked,
    build: 'image built from git archive', unit: 'node --test dist', integration: 'harness suite on ' + postgresImage,
    security: 'container hardening and no secret in image environment; no dependency or vulnerability scan',
    smoke: 'runs after activation', health: 'runs after activation',
  }, null, 2));
  const file = join(local, 'deployment-plan.json');
  writeFileSync(file, JSON.stringify(plan, null, 2));
  return JSON.parse(run('python3', [join(sourceOf(sha), 'packages/kit/scripts/validate-deployment-plan.py'), file])).decision;
}

/** Fails before touching containers when another program owns the port. */
async function requirePort(target) {
  if (compose(target, 'ps', '-q', 'api').trim()) return;
  await new Promise((done, fail) => {
    const probe = createServer().once('error', () => fail(new Error(`port ${port} is in use; set APP_PORT`)));
    probe.listen(Number(port), '127.0.0.1', () => probe.close(done));
  });
}

async function activate(target) {
  const { sha, artifact } = target;
  await requirePort(target);
  compose(target, 'up', '-d', '--wait', '--wait-timeout', '120', '--remove-orphans');
  // A healthy container may still be the wrong one.
  let version;
  // The published port may refuse connections for a moment after the container reports healthy.
  for (let attempt = 0; !version; attempt++) {
    try { version = await (await fetch(`http://127.0.0.1:${port}/version`, { signal: AbortSignal.timeout(10_000) })).json(); }
    catch (error) { if (attempt >= 20) throw error; await new Promise(resolve => setTimeout(resolve, 500)); }
  }
  assert.equal(version.sha, sha, 'running version differs from the deployed commit'); assert.equal(version.artifactSha256, artifact.sha256);
  say('running', JSON.stringify(version)); say('data', await verifyPersisted(local, port) ?? 'no earlier records');
}
const saveState = state => writeFileSync(stateFile, JSON.stringify(state, null, 2));

async function up(ref = 'HEAD') {
  const sha = run('git', ['-C', repository, 'rev-parse', '--verify', ref + '^{commit}']).trim(), state = readState();
  if (run('git', ['-C', repository, 'status', '--porcelain', '--', 'packages/harness', 'packages/kit']).trim()) say('note', 'uncommitted changes are not part of this deployment');
  secrets();
  say('build', sha); const target = build(sha);
  if (!target.artifact.typechecked) say('warning', 'artifact was built without type checking (tsc unavailable)');
  unitTests(sha); say('unit tests', 'passed'); integrationTests(sha); say('PostgreSQL tests', 'passed'); hardening(target); say('hardening', 'passed (no vulnerability scan)');
  say('G6 preview gate', gate(target, state.current?.artifact.sha256));
  try {
    await activate(target);
    for (const name of await smoke(local, port)) say('smoke', name);
  } catch (error) {
    say('failed', error.message);
    if (state.current) { say('restoring', state.current.sha); await activate(state.current); }
    else { compose(target, 'down'); say('stopped', 'no earlier version to restore; data volume kept'); }
    throw error;
  }
  saveState({ current: target, previous: state.current && state.current.sha !== sha ? state.current : state.previous });
  say('deployed', 'http://127.0.0.1:' + port);
}
async function rollback() {
  const { current, previous } = readState();
  if (!previous) throw new Error('no previous version recorded');
  try { await activate(previous); }
  catch (error) { say('failed', error.message); say('restoring', current.sha); await activate(current); throw error; }
  saveState({ current: previous, previous: current }); say('rolled back', previous.sha);
}

const commands = {
  up, rollback,
  status: () => { const { current, previous } = readState(); say('current', current?.sha ?? 'none'); say('previous', previous?.sha ?? 'none'); if (current) console.log(compose(current, 'ps')); },
  // Keeps the volume: financial records are never removed by this script.
  down: () => { const { current } = readState(); if (!current) { say('nothing deployed'); return; } compose(current, 'down'); say('stopped', 'data volume kept'); },
};
const [command, argument] = process.argv.slice(2);
if (!Object.hasOwn(commands, command ?? '')) { console.error('usage: local-deploy.mjs up [ref] | rollback | status | down'); process.exit(2); }
try { await commands[command](argument); } catch (error) { console.error('[local-deploy] error: ' + error.message); process.exitCode = 1; }
