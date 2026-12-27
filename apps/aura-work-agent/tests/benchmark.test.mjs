import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const script = new URL('../scripts/benchmark-accuracy.mjs', import.meta.url).href;
const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('OPENAI_')));

function execute(code, env = {}) {
  const result = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', code], {
    cwd, encoding: 'utf8', timeout: 15_000, env: { ...environment, ...env },
  });
  assert.equal(result.signal, null, result.stderr);
  return { code: result.status, report: JSON.parse(result.stdout) };
}

test('missing credentials produce blocked status with zero calls, never a passing score', () => {
  const result = execute(`globalThis.fetch = () => { throw new Error('network must not run'); }; await import(${JSON.stringify(script)});`);
  assert.equal(result.code, 2);
  assert.equal(result.report.status, 'BLOCKED');
  assert.equal(result.report.completedCalls, 0);
  assert.equal(result.report.accuracyImprovementVerified, false);
  assert.equal(result.report.scores, undefined);
});

test('unavailable models stop before inference without falling back or exposing credentials', () => {
  const result = execute(`globalThis.fetch = async () => Response.json({}, {status:404}); await import(${JSON.stringify(script)});`, {
    OPENAI_API_KEY: 'offline-test-placeholder', OPENAI_MODEL: 'offline-test-model',
  });
  assert.equal(result.code, 2);
  assert.match(result.report.blocker, /404/);
  assert.equal(result.report.completedCalls, 0);
  assert.equal(JSON.stringify(result.report).includes('offline-test-placeholder'), false);
});

test('a partially completed comparison cannot become a passing accuracy result', () => {
  const result = execute(`
    let responses = 0;
    globalThis.fetch = async (url) => {
      if (url.includes('/models/')) return Response.json({id:'offline-test-model'});
      if (++responses > 1) return Response.json({}, {status:400});
      return Response.json({status:'completed', model:'offline-test-model', id:'offline-fixture', output:[]});
    };
    await import(${JSON.stringify(script)});
  `, { OPENAI_API_KEY: 'offline-test-placeholder', OPENAI_MODEL: 'offline-test-model' });
  assert.equal(result.code, 2);
  assert.equal(result.report.completedCalls, 1);
  assert.equal(result.report.status, 'BLOCKED');
  assert.equal(result.report.accuracyImprovementVerified, false);
  assert.equal(result.report.scores, undefined);
});
