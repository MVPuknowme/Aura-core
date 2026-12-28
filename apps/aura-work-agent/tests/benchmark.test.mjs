import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/benchmark-child.mjs', import.meta.url));
const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP']
  .filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]]));

function execute(scenario, env = {}) {
  const result = spawnSync(process.execPath, ['--experimental-strip-types', fixture, scenario], {
    cwd, encoding: 'utf8', timeout: 15_000, env: { ...environment, ...env },
  });
  assert.equal(result.signal, null, result.stderr);
  return { code: result.status, report: JSON.parse(result.stdout) };
}

test('missing credentials produce blocked status with zero calls, never a passing score', () => {
  const result = execute('missing-credentials');
  assert.equal(result.code, 2);
  assert.equal(result.report.status, 'BLOCKED');
  assert.equal(result.report.completedCalls, 0);
  assert.equal(result.report.accuracyImprovementVerified, false);
  assert.equal(result.report.scores, undefined);
});

test('unavailable models stop before inference without falling back or exposing credentials', () => {
  const result = execute('unavailable-model', {
    OPENAI_API_KEY: 'offline-test-placeholder', OPENAI_MODEL: 'offline-test-model',
  });
  assert.equal(result.code, 2);
  assert.match(result.report.blocker, /404/);
  assert.equal(result.report.completedCalls, 0);
  assert.equal(JSON.stringify(result.report).includes('offline-test-placeholder'), false);
});

test('a partially completed comparison cannot become a passing accuracy result', () => {
  const result = execute('partial-comparison', { OPENAI_API_KEY: 'offline-test-placeholder', OPENAI_MODEL: 'offline-test-model' });
  assert.equal(result.code, 2);
  assert.equal(result.report.completedCalls, 1);
  assert.equal(result.report.status, 'BLOCKED');
  assert.equal(result.report.accuracyImprovementVerified, false);
  assert.equal(result.report.scores, undefined);
});

test('fixture scenarios cannot inject executable source or an alternate module', () => {
  const result = spawnSync(process.execPath, [fixture, "process.stdout.write('injected')"], {
    cwd, encoding: 'utf8', timeout: 15_000, env: environment,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Unknown offline benchmark scenario/);
});
