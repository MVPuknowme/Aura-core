import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { serialize } from '../scripts/benchmark-checkpoint.mjs';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/benchmark-child.mjs', import.meta.url));
const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP']
  .filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]]));

const synthetic = { OPENAI_API_KEY: 'offline-test-placeholder', OPENAI_MODEL: 'offline-test-model' };

function checkpoint(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aura-benchmark-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'progress.json');
}

function execute(scenario, env = synthetic, args = []) {
  const result = spawnSync(process.execPath, ['--experimental-strip-types', fixture, scenario, ...args], {
    cwd, encoding: 'utf8', timeout: 15_000, env: { ...environment, ...env },
  });
  assert.equal(result.signal, null, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /private-provider-canary|offline-test-placeholder/);
  const report = JSON.parse(result.stdout);
  const trace = JSON.parse(result.stderr);
  assert.equal(report.kind, 'offline_fixture');
  assert.equal(report.accuracyImprovementVerified, false);
  assert.equal(report.attemptedCalls, trace.requests.length);
  if (result.status !== 0) {
    assert.equal(result.status, 2);
    assert.equal(report.status, 'BLOCKED');
    assert.equal(report.scores, undefined);
    assert.equal(report.observedAccuracyDelta, undefined);
  }
  return { code: result.status, report, trace };
}

test('missing credentials produce blocked status with zero calls, never a passing score', () => {
  const result = execute('missing-credentials', {});
  assert.equal(result.trace.lookups, 0);
  assert.equal(result.code, 2);
  assert.equal(result.report.status, 'BLOCKED');
  assert.equal(result.report.completedCalls, 0);
  assert.equal(result.report.accuracyImprovementVerified, false);
  assert.equal(result.report.scores, undefined);
});

test('unavailable models stop before inference without falling back or exposing credentials', () => {
  const result = execute('unavailable-model');
  assert.equal(result.code, 2);
  assert.match(result.report.blocker, /404/);
  assert.equal(result.report.completedCalls, 0);
  assert.equal(JSON.stringify(result.report).includes('offline-test-placeholder'), false);
});

test('a partially completed comparison cannot become a passing accuracy result', () => {
  const result = execute('partial-comparison');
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

test('explicit model, high reasoning and valid bounds are required before network access', () => {
  for (const [env, args] of [
    [{ ...synthetic, OPENAI_MODEL: '' }, []],
    [{ ...synthetic, OPENAI_MODEL: synthetic.OPENAI_API_KEY }, []],
    [{ ...synthetic, OPENAI_REASONING_EFFORT: 'low' }, []],
    ...[['--resume'], ['--max-calls', '0'], ['--max-calls', '101'], ['--max-calls', '1.5'],
      ['--max-retries', '3'], ['--max-retries', '-1'], ['--repeats', '11'],
      ['--private-provider-canary']].map(args => [synthetic, args]),
  ]) {
    const result = execute('no-network', env, args);
    assert.equal(result.code, 2);
    assert.equal(result.trace.lookups, 0);
    assert.equal(result.report.completedCalls, 0);
  }
});

test('quota, unknown 429s, excessive waits and model lookup errors never auto-retry', () => {
  for (const [scenario, category, attempts] of [
    ['quota', 'insufficient_quota', 1], ['unknown', 'unknown_429', 1],
    ['long-wait', 'rate_limit', 1], ['model-quota', 'insufficient_quota', 0],
  ]) {
    const { report, code, trace } = execute(scenario, synthetic, ['--max-retries', '2']);
    assert.equal(code, 2);
    assert.equal(report.error.category, category);
    assert.equal(report.error.status, 429);
    assert.equal(report.error.stage, attempts ? 'inference' : 'availability');
    assert.equal(trace.lookups, 1);
    assert.equal(report.attemptedCalls, attempts);
    assert.equal(report.retriesUsed, 0);
  }
});

test('no retries by default, and no retries past the POST budget even when enabled', () => {
  for (const args of [[], ['--max-retries', '2', '--max-calls', '1']]) {
    const { report } = execute('always-rate', synthetic, args);
    assert.equal(report.error.category, 'rate_limit');
    assert.equal(report.attemptedCalls, 1);
    assert.equal(report.completedCalls, 0);
    assert.equal(report.retriesUsed, 0);
  }
});

test('opt-in retry respects Retry-After, preserves the same request and stops at its bound', () => {
  const started = performance.now();
  const { report, trace } = execute('rate', synthetic, ['--max-retries', '1', '--max-calls', '2']);
  assert.ok(performance.now() - started >= 1000);
  assert.deepEqual(trace.requests[0], trace.requests[1]);
  assert.equal(report.retriesUsed, 1);
  assert.equal(report.attemptedCalls, 2);
  assert.equal(report.completedCalls, 1);
  const exhausted = execute('always-rate', synthetic, ['--max-retries', '1']);
  assert.equal(exhausted.report.error.category, 'rate_limit');
  assert.equal(exhausted.report.attemptedCalls, 2);
  assert.equal(exhausted.report.completedCalls, 0);
  const lookup = execute('model-rate', synthetic, ['--max-retries', '1', '--max-calls', '1']);
  assert.equal(lookup.trace.lookups, 2);
  assert.equal(lookup.report.completedCalls, 1);
});

test('the full paired schedule alternates order with identical prompts and high reasoning', () => {
  const { code, report, trace } = execute('success');
  assert.equal(code, 0);
  assert.equal(report.status, 'COMPLETED');
  assert.equal(report.completedCalls, 30);
  assert.equal(report.scores.before.total, 15);
  assert.equal(report.scores.after.total, 15);
  assert.equal(report.observedAccuracyDelta, 0);
  const ids = ['signal-chart', 'authorization', 'capacity-split', 'evidence-boundaries', 'brand-preservation'];
  for (const [index, request] of trace.requests.entries()) {
    const repeat = Math.floor(index / 10) + 1;
    const after = index % 2 === repeat % 2;
    const task = ids[Math.floor(index / 2) % 5];
    assert.deepEqual(request, { task, exact: true, ...(after ? { effort: 'high', truncation: 'disabled' } : {}) });
    const row = report.results[index];
    assert.equal(row.task, task);
    assert.equal(row.phase, after ? 'after' : 'before');
    assert.equal(row.repeat, repeat);
    assert.equal(row.passed, true);
    assert.deepEqual(row.usage, { input_tokens: 12, output_tokens: 3, total_tokens: 15 });
  }
});

test('completed incorrect and incomplete answers count as failures without saving output', () => {
  for (const scenario of ['incomplete', 'wrong-answer']) {
    const { report } = execute(scenario, synthetic, ['--repeats', '1']);
    assert.equal(report.scores.before.passed, 0);
    assert.equal(report.scores.after.passed, 0);
    assert.equal(report.results[0].actual, undefined);
    assert.equal(report.results[0].responseId, undefined);
  }
});

test('resume starts at the missing half of a pair and a complete replay uses zero requests', t => {
  const file = checkpoint(t);
  const args = ['--output', file, '--repeats', '2'];
  const partial = execute('success', synthetic, [...args, '--max-calls', '11']);
  assert.equal(partial.code, 2);
  assert.equal(partial.report.completedCalls, 11);
  assert.equal(partial.report.results.at(-1).phase, 'after');
  assert.deepEqual(JSON.parse(readFileSync(file)), partial.report);
  const { report, trace, code } = execute('success', synthetic, [...args, '--resume']);
  assert.equal(code, 0);
  assert.equal(trace.requests.length, 9);
  assert.deepEqual(trace.requests[0], { task: 'signal-chart', exact: true });
  assert.deepEqual(report.results.slice(0, 11), partial.report.results);
  assert.equal(report.completedCalls, 20);
  assert.equal(report.scores.after.total, 10);
  const complete = readFileSync(file, 'utf8');
  const unchanged = execute('no-network', synthetic, [...args, '--resume']);
  assert.equal(unchanged.code, 0);
  assert.deepEqual(unchanged.report.scores, report.scores);
  assert.equal(unchanged.trace.lookups, 0);
  assert.equal(readFileSync(file, 'utf8'), complete);
});

test('an explicit HTTP rejection keeps progress and can be resumed safely', t => {
  const args = ['--output', checkpoint(t), '--repeats', '1'];
  const blocked = execute('partial-comparison', synthetic, args);
  assert.equal(blocked.report.completedCalls, 1);
  assert.equal(blocked.report.pending, null);
  const next = execute('success', synthetic, [...args, '--resume']);
  assert.equal(next.trace.requests.length, 9);
  assert.equal(next.trace.requests[0].effort, 'high');
  assert.equal(next.report.completedCalls, 10);
});

test('early resume respects the saved retry window and preserves the original 429 evidence', t => {
  const file = checkpoint(t);
  const args = ['--output', file];
  const first = execute('long-wait', synthetic, args);
  assert.ok(first.report.retryNotBeforeMs > Date.now());
  const next = execute('no-network', synthetic, [...args, '--resume']);
  assert.equal(next.code, 2);
  assert.equal(next.trace.lookups, 0);
  assert.deepEqual(JSON.parse(readFileSync(file)), first.report);
});

test('missing, locked, incompatible or tampered checkpoints fail before network access', t => {
  const file = checkpoint(t);
  const args = ['--output', file];
  const resume = [...args, '--resume'];
  function reject(env = synthetic, options = resume) {
    const result = execute('no-network', env, options);
    assert.equal(result.code, 2);
    assert.equal(result.trace.lookups, 0);
    assert.equal(result.report.completedCalls, 0);
  }
  reject();
  execute('success', synthetic, [...args, '--max-calls', '2']);
  const original = readFileSync(file, 'utf8');
  reject(synthetic, args);
  reject({ ...synthetic, OPENAI_MODEL: 'different' });
  reject({ ...synthetic, OPENAI_REASONING_EFFORT: 'xhigh' });
  reject(synthetic, [...resume, '--repeats', '1']);
  writeFileSync(file + '.lock', '');
  reject();
  rmSync(file + '.lock');
  assert.equal(readFileSync(file, 'utf8'), original);
  for (const change of [
    saved => { saved.results[1] = saved.results[0]; },
    saved => { saved.results.reverse(); },
    saved => { saved.results[0].passed = 'true'; },
    saved => { saved.results[0].returnedModel = 'different'; },
    saved => { saved.results[0].usage.extra = 'private-provider-canary'; },
    saved => { saved.kind = 'live_model_comparison'; },
    saved => { saved.tasksSha256 = 'different'; },
    saved => { saved.planSha256 = 'different'; },
    saved => { saved.status = 'COMPLETED'; },
  ]) {
    const { checkpointSha256, ...saved } = JSON.parse(original);
    change(saved);
    const altered = serialize(saved);
    writeFileSync(file, altered);
    reject();
    assert.equal(readFileSync(file, 'utf8'), altered);
  }
  writeFileSync(file, original.replace('"passed": true', '"passed": false'));
  reject();
  writeFileSync(file, '{invalid');
  reject();
});

test('a mismatched model or uncertain submission never triggers fallback or silent replay', t => {
  const mismatch = execute('wrong-model');
  assert.equal(mismatch.report.completedCalls, 0);
  assert.equal(mismatch.trace.requests.length, 0);
  for (const scenario of ['wrong-returned-model', 'invalid-envelope', 'timeout']) {
    const args = ['--output', checkpoint(t), '--max-retries', '2'];
    const { report } = execute(scenario, synthetic, args);
    assert.equal(report.pending, 0);
    assert.equal(report.attemptedCalls, 1);
    assert.equal(report.completedCalls, 0);
    const retry = execute('no-network', synthetic, [...args, '--resume']);
    assert.equal(retry.code, 2);
    assert.equal(retry.trace.lookups, 0);
  }
});

test('the actual CLI writes blocked evidence without a key and performs no inference', t => {
  const file = checkpoint(t);
  const script = fileURLToPath(new URL('../scripts/benchmark-accuracy.mjs', import.meta.url));
  const args = ['--experimental-strip-types', script, '--output', file];
  const blocked = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', timeout: 15_000, env: environment });
  assert.equal(blocked.status, 2);
  assert.equal(JSON.parse(blocked.stdout).kind, 'live_model_comparison');
  assert.equal(JSON.parse(readFileSync(file)).attemptedCalls, 0);
});
