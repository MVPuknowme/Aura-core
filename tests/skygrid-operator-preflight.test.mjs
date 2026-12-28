import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const PRELOAD = String.raw`
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { writeFileSync } from 'node:fs';

// Version-boundary fixtures run on the actual host Node. Only this child sees
// substituted version metadata; no unsupported runtime compatibility is claimed.
Object.defineProperty(process.versions, 'node', { value: process.env.FIXTURE_NODE_VERSION });
Object.defineProperty(process, 'version', { value: 'v' + process.env.FIXTURE_NODE_VERSION });
const calls = [];
process.on('exit', () => writeFileSync(process.env.FIXTURE_TRACE_FILE, JSON.stringify(calls)));
childProcess.spawnSync = (command, args, options) => {
  calls.push({ args, current_node: command === process.execPath,
    current_directory: options.cwd === process.cwd(),
    same_environment: options.env === process.env, encoding: options.encoding });
  if (process.env.FIXTURE_SPAWN_ERROR === 'true') return {
    error: new Error('fixture child startup failure'), status: null, stdout: '', stderr: ''
  };
  return { status: calls.length === Number(process.env.FIXTURE_FAIL_AT) ? 7 : 0,
    stdout: '', stderr: '' };
};
syncBuiltinESMExports();
`;

function run(version, extra = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'operator-node-guard-'));
  try {
    const preload = join(directory, 'preload.mjs'), trace = join(directory, 'trace.json');
    writeFileSync(preload, PRELOAD, { mode: 0o600 });
    const env = Object.fromEntries(['PATH', 'SystemRoot', 'WINDIR'].filter(name => process.env[name] !== undefined)
      .map(name => [name, process.env[name]]));
    const result = spawnSync(process.execPath,
      ['--import', pathToFileURL(preload).href, 'scripts/skygrid-operator-preflight.mjs'],
      { cwd: ROOT, env: { ...env, FIXTURE_NODE_VERSION: version,
        FIXTURE_TRACE_FILE: trace, FIXTURE_PRIVATE_VALUE: 'fixture-private-value-must-not-print', ...extra },
        encoding: 'utf8', timeout: 5000 });
    assert.equal(result.error, undefined);
    assert.equal(result.signal, null);
    assert.doesNotMatch(result.stdout + result.stderr, /fixture-private-value-must-not-print/);
    return { ...result, calls: JSON.parse(readFileSync(trace, 'utf8')) };
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('non-24 version fixtures are rejected before every child gate', () => {
  for (const version of ['0.0.0', '20.19.0', '22.0.0', '23.11.0', '25.0.0', '26.1.0', '124.0.0']) {
    const result = run(version);
    assert.equal(result.status, 1, version);
    assert.deepEqual(result.calls, [], version);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /requires Node 24\.x/);
  }
});

test('malformed and prerelease version fixtures cannot enter the stable Node24 gate path', () => {
  for (const version of ['', '24', '24.0', 'v24.0.0', '24bad.0.0', '24.0.0-rc.1', '024.0.0']) {
    const result = run(version);
    assert.equal(result.status, 1, version);
    assert.deepEqual(result.calls, [], version);
    assert.match(result.stderr, /requires Node 24\.x/);
  }
});

test('stable Node24 fixtures preserve all existing gates and the non-authorizing completion report', () => {
  for (const version of ['24.0.0', '24.24.0']) {
    const result = run(version);
    assert.equal(result.status, 0);
    assert.equal(result.calls.length, 8);
    assert.ok(result.calls.every(row => row.current_node && row.current_directory &&
      row.same_environment && row.encoding === 'utf8'));
    assert.deepEqual(result.calls[0].args, ['--test', 'tests/skygrid-operator-mode.test.mjs',
      'tests/skygrid-operator-artifact.test.mjs', 'tests/skygrid-operator-preflight.test.mjs']);
    const report = JSON.parse(result.stdout.slice(result.stdout.indexOf('{')));
    assert.equal(report.ok, true);
    assert.equal(report.executionAllowed, false);
    assert.deepEqual(report.gates, ['operator_policy_and_artifact', 'runtime_security',
      'aerodrome_rpc', 'dual_lane_rpc', 'local_routing', 'pnpk_policy', 'manifest_sync', 'mcp_sdk']);
  }
});

test('an existing nonzero gate still blocks every later gate', () => {
  const result = run('24.24.0', { FIXTURE_FAIL_AT: '3' });
  assert.equal(result.status, 1);
  assert.equal(result.calls.length, 3);
  assert.match(result.stderr, /operator_preflight_failed:aerodrome_rpc/);
  assert.doesNotMatch(result.stdout, /"ok": true/);
});

test('an existing child startup error remains a blocking failure', () => {
  const result = run('24.24.0', { FIXTURE_SPAWN_ERROR: 'true' });
  assert.equal(result.status, 1);
  assert.equal(result.calls.length, 1);
  assert.match(result.stderr, /fixture child startup failure/);
});

test('version rejection has a bounded diagnostic without dumping fixture environment or version input', () => {
  const result = run('fixture-private-version-input');
  assert.equal(result.status, 1);
  assert.deepEqual(result.calls, []);
  assert.equal(result.stderr.trim(), 'SKYGRID operator preflight requires Node 24.x.');
  assert.doesNotMatch(result.stderr, /fixture-private-version-input/);
});
