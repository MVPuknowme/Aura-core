import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

async function run(script, args = [], env = {}) {
  const { stdout } = await promisify(execFile)(process.execPath, ['scripts/' + script, ...args], {
    cwd: new URL('../', import.meta.url),
    env: { SystemRoot: process.env.SystemRoot ?? '', ...env },
    timeout: 20000
  });
  return JSON.parse(stdout);
}

test('GPU plan stays outside capacity offers and never grants activation', async t => {
  const server = createServer((req, res) => {
    assert.equal(req.url, '/health.json');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const dir = await mkdtemp(join(tmpdir(), 'aura-worker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const summary = await run('skygrid-local-worker-start.mjs', [], {
    SKYGRID_LOCAL_PROOF_DIR: dir, SKYGRID_LOCAL_PROOF_LOOPS: '1',
    SKYGRID_BASE_URL: 'http://127.0.0.1:' + server.address().port,
    UNSLOTH_LLAMA_CPP_BACKEND: 'vulkan'
  });
  const proof = JSON.parse(await readFile(summary.report_path, 'utf8'));
  assert.equal(summary.unsloth_backend, 'vulkan');
  assert.equal(proof.unsloth_preflight.allowedToExecute, false);
  assert.equal(proof.safety.activates_device, false);
  assert.equal(proof.lease_readiness.allowedToExecute, false);
  assert.equal(proof.lease_readiness.eligible_for_lease_draft, false);
  assert.doesNotMatch(JSON.stringify(proof.capacity_offer), /unsloth|installerEnv/i);
});

test('AutoDrill isolates synthetic inventory from the optional real host', async () => {
  const normal = await run('skygrid-autodrill-sim.mjs');
  assert.equal(Object.hasOwn(normal, 'gpu_host'), false);
  const report = await run('skygrid-autodrill-sim.mjs', ['--gpu-host'], { UNSLOTH_FORCE_CPU: '1' });
  assert.equal(report.ok, true);
  assert.equal(report.gpu_host.backend, 'cpu');
  assert.equal(report.gpu_host.allowedToExecute, false);
  assert.equal(report.gpu_host.evidence.runtimeTested, false);
  assert.equal(report.results.filter(r => r.simulated).length, report.gpu_fixture_count);
  assert.ok(report.results.some(r => r.name === 'unsloth_strix_halo' && r.plan.backend === 'rocm'));
  assert.ok(report.results.some(r => r.name === 'autodrill_denies_gpu_enrollment' && !r.actual_ok));
});
