import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { auditFleet, exitCodeForReceipt, validateFleet } from '../scripts/skygrid-code-server-fleet-audit.mjs';

const fixture = {
  schema: 'skygrid.code-server-fleet.v1', sample_count: 3, timeout_ms: 8000,
  latency_warn_ms: 3000, response_limit_bytes: 4096,
  slots: [
    { id: '01', url: null, mode: 'unverified' },
    { id: '02', url: 'https://skygrid-code-server-02-production.up.railway.app', mode: 'active' },
    { id: '03', url: 'https://skygrid-code-server-03-production.up.railway.app', mode: 'standby' },
    { id: '04', url: null, mode: 'unverified' },
    { id: '05', url: null, mode: 'unverified' }
  ]
};
const healthy = (status = 'alive') => Response.json({ status, lastHeartbeat: 0 });
const oneSample = { ...fixture, sample_count: 1 };

test('offline registration cannot prove fleet health or wake an editor', async () => {
  let calls = 0;
  const opts = { inventoryOnly: true, fetchImpl: () => { calls++; throw Error('network disabled'); } };
  const receipt = await auditFleet(fixture, opts);
  assert.equal(receipt.probe_type, 'offline_inventory');
  assert.equal(receipt.decision, 'INVENTORY_ONLY');
  assert.deepEqual(receipt.coverage, { total: 5, registered: 2, probed: 0 });
  assert.deepEqual(receipt.results.map(r => r.status),
    ['UNVERIFIED', 'NOT_PROBED', 'NOT_PROBED', 'UNVERIFIED', 'UNVERIFIED']);
  assert.equal(exitCodeForReceipt(receipt, { allowPartial: true }), 1);
  await assert.rejects(auditFleet(fixture, { ...opts, probeStandby: true }), /invalid_inventory_mode/);
  await assert.rejects(auditFleet({ ...fixture, slots: [] }, opts), /fleet_slots/);
  assert.equal(calls, 0);
});

test('offline CLI reports a hold and rejects mixed options before any probe', () => {
  const script = fileURLToPath(new URL('../scripts/skygrid-code-server-fleet-audit.mjs', import.meta.url));
  const guard = 'data:text/javascript,' + encodeURIComponent('globalThis.fetch = () => process.exit(90)');
  const run = (...args) => spawnSync(process.execPath, ['--import', guard, script, ...args],
    { encoding: 'utf8', timeout: 5000 });
  const result = run('--inventory-only');
  assert.equal(result.status, 1, result.stderr);
  assert.equal(JSON.parse(result.stdout).decision, 'INVENTORY_ONLY');
  for (const flag of ['--probe-standby', '--allow-partial', '--inventory-only']) {
    assert.equal(run(flag, '--inventory-only').status, 2);
  }
});

test('default checks only registered active hosts and incomplete fleet exits nonzero', async () => {
  const urls = [];
  const receipt = await auditFleet(fixture, {
    fetchImpl: async (url, opts) => {
      urls.push(url);
      assert.equal(opts.redirect, 'manual');
      assert.equal(opts.method, 'GET');
      assert.equal(opts.headers.Accept, 'application/json');
      assert.equal(opts.headers.Authorization, undefined);
      return healthy();
    }, observedAt: () => '2026-12-19T00:00:00.000Z', nowMs: () => 42
  });
  assert.equal(receipt.decision, 'FLEET_PARTIAL_UNVERIFIED');
  assert.equal(exitCodeForReceipt(receipt), 1);
  assert.equal(exitCodeForReceipt(receipt, { allowPartial: true }), 0);
  assert.deepEqual(receipt.coverage, { total: 5, registered: 2, probed: 1 });
  assert.deepEqual(receipt.results.map(r => r.status), [
    'UNVERIFIED', 'HEALTHY', 'SKIPPED_STANDBY', 'UNVERIFIED', 'UNVERIFIED'
  ]);
  assert.equal(urls.length, 3);
  assert(urls.every(u => u === 'https://skygrid-code-server-02-production.up.railway.app/healthz'));
  assert.match(receipt.receipt_hash, /^sha256:[a-f0-9]{64}$/);
});

test('opt-in probes sleeping host; partial override cannot hide HTTP failure', async () => {
  const receipt = await auditFleet(fixture, { probeStandby: true,
    fetchImpl: async url => url.includes('-03-') ? new Response('unavailable', { status: 503 }) : healthy() });
  assert.equal(receipt.coverage.probed, 2);
  assert.equal(receipt.decision, 'FAIL_CLOSED');
  assert.equal(receipt.results[2].status, 'FAIL_CLOSED');
  assert.equal(exitCodeForReceipt(receipt, { allowPartial: true }), 1);
});

test('strict URL validation rejects credentials, normalization tricks and mismatched slots', () => {
  for (const url of [
    'http://skygrid-code-server-02-production.up.railway.app',
    'https://skygrid-code-server-02-production.up.railway.app.evil.com',
    'https://user:password@skygrid-code-server-02-production.up.railway.app',
    'https://skygrid-code-server-02-production.up.railway.app/admin',
    'https://skygrid-code-server-03-production.up.railway.app',
    'https://skygrid-code-server-02-production.up.railway.app:443',
    'https://skygrid-code-server-02-production.up.railway.app/a/..',
    ' https://skygrid-code-server-02-production.up.railway.app',
    'not a URL'
  ]) {
    const changed = structuredClone(fixture);
    changed.slots[1].url = url;
    assert.throws(() => validateFleet(changed), /unapproved_editor_target/);
  }
});

test('optional trailing slash produces the same canonical health target', async () => {
  const config = structuredClone(oneSample);
  config.slots[1].url += '/';
  await auditFleet(config, { fetchImpl: async url => {
    assert.equal(url, 'https://skygrid-code-server-02-production.up.railway.app/healthz');
    return healthy();
  } });
});

test('connection failure remains sanitized and cannot pass', async () => {
  const receipt = await auditFleet(oneSample, {
    fetchImpl: async () => { throw Error('sensitive untrusted diagnostic text'); }
  });
  assert.equal(receipt.results[1].status, 'FAIL_CLOSED');
  assert.equal(receipt.results[1].samples[0].error, 'connection_failed');
  assert(!JSON.stringify(receipt).includes('sensitive'));
});

test('HTTP 200 HTML, malformed JSON and invalid health JSON all fail closed', async () => {
  for (const response of [
    new Response('<html>login</html>', { headers: { 'Content-Type': 'text/html' } }),
    new Response('{broken', { headers: { 'Content-Type': 'application/json' } }),
    Response.json({ status: 'ok', lastHeartbeat: 0 }),
    Response.json({ status: 'alive', lastHeartbeat: '0' })
  ]) {
    const receipt = await auditFleet(oneSample, { fetchImpl: async () => response });
    assert.equal(receipt.results[1].status, 'FAIL_CLOSED');
    assert.equal(exitCodeForReceipt(receipt, { allowPartial: true }), 1);
  }
});

test('expired editor activity heartbeat still demonstrates endpoint reachability', async () => {
  const receipt = await auditFleet(oneSample, { fetchImpl: async () => healthy('expired') });
  assert.equal(receipt.results[1].status, 'HEALTHY');
  assert.equal(receipt.results[1].samples[0].health_status, 'expired');
});

test('oversized health body is canceled and fails closed', async () => {
  let canceled = false;
  const response = new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(4097)); },
    cancel() { canceled = true; }
  }), { headers: { 'Content-Type': 'application/json' } });
  const receipt = await auditFleet(oneSample, { fetchImpl: async () => response });
  assert.equal(receipt.results[1].samples[0].error, 'response_too_large');
  assert(canceled);
});

test('deadline includes reading the body and cancels a stalled stream', async () => {
  let canceled = false;
  const response = new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('{"status":')); },
    cancel() { canceled = true; }
  }), { headers: { 'Content-Type': 'application/json' } });
  const started = performance.now();
  const receipt = await auditFleet({ ...oneSample, timeout_ms: 500 }, { fetchImpl: async () => response });
  assert.equal(receipt.results[1].samples[0].error, 'timeout');
  assert(canceled);
  assert(performance.now() - started < 2000);
});

test('redirect response is rejected and unread body is canceled', async () => {
  let canceled = false;
  const response = new Response(new ReadableStream({
    cancel() { canceled = true; }
  }), { status: 302, headers: { Location: 'https://example.invalid/login' } });
  const receipt = await auditFleet(oneSample, { fetchImpl: async () => response });
  assert.equal(receipt.results[1].samples[0].error, 'unexpected_http_status');
  assert(canceled);
});

test('slow healthy responses are degraded, with no success override for partial coverage', async () => {
  let clock = 0;
  const receipt = await auditFleet(oneSample, {
    fetchImpl: async () => healthy(), nowMs: () => (clock += 4000)
  });
  assert.equal(receipt.results[1].max_duration_ms, 4000);
  assert.equal(receipt.results[1].status, 'DEGRADED');
  assert.equal(receipt.decision, 'FLEET_DEGRADED');
  assert.equal(exitCodeForReceipt(receipt, { allowPartial: true }), 1);
});

test('full pass requires healthy replies for every explicitly registered slot (mock only)', async () => {
  const complete = structuredClone(oneSample);
  complete.slots = ['01', '02', '03', '04', '05'].map(id => ({
    id, url: 'https://skygrid-code-server-' + id + '-production.up.railway.app', mode: 'active'
  }));
  const receipt = await auditFleet(complete, { fetchImpl: async () => healthy() });
  assert.equal(receipt.decision, 'FLEET_PASS');
  assert.equal(exitCodeForReceipt(receipt), 0);
});

