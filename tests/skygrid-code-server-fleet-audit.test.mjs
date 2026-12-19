import assert from 'node:assert/strict';
import test from 'node:test';
import { auditFleet, validateFleet } from '../scripts/skygrid-code-server-fleet-audit.mjs';

const fixture = {
  schema: 'skygrid.code-server-fleet.v1', sample_count: 3, timeout_ms: 8000, latency_warn_ms: 3000,
  slots: [
    { id: '01', url: null, mode: 'unverified' },
    { id: '02', url: 'https://skygrid-code-server-02-production.up.railway.app', mode: 'active' },
    { id: '03', url: 'https://skygrid-code-server-03-production.up.railway.app', mode: 'standby' },
    { id: '04', url: null, mode: 'unverified' },
    { id: '05', url: null, mode: 'unverified' }
  ]
};

test('default probe checks 02, skips sleeping 03, and never asserts unknown slots are healthy', async () => {
  const urls = [];
  const receipt = await auditFleet(fixture, {
    fetchImpl: async (url, opts) => {
      urls.push(url);
      assert.equal(opts.redirect, 'manual');
      assert.equal(opts.method, 'GET');
      return { status: 200 };
    }, observedAt: () => '2026-12-19T00:00:00.000Z', nowMs: () => 42
  });
  assert.equal(receipt.decision, 'FLEET_PARTIAL_UNVERIFIED');
  assert.deepEqual(receipt.results.map(r => r.status), [
    'UNVERIFIED', 'HEALTHY', 'SKIPPED_STANDBY', 'UNVERIFIED', 'UNVERIFIED'
  ]);
  assert.equal(urls.length, 3);
  assert(urls.every(u => u === 'https://skygrid-code-server-02-production.up.railway.app/healthz'));
  assert.match(receipt.receipt_hash, /^sha256:[a-f0-9]{64}$/);
});

test('standby is probed only if opted in; non-200 fails closed', async () => {
  const receipt = await auditFleet(fixture, { probeStandby: true,
    fetchImpl: async url => ({ status: url.includes('-03-') ? 503 : 200 }) });
  assert.equal(receipt.decision, 'FAIL_CLOSED');
  assert.equal(receipt.results[2].status, 'FAIL_CLOSED');
});

test('URLs must be exact owned HTTPS Railway hosts; no credentials or redirects', () => {
  for (const url of [
    'http://skygrid-code-server-02-production.up.railway.app',
    'https://skygrid-code-server-02-production.up.railway.app.evil.com',
    'https://user:password@skygrid-code-server-02-production.up.railway.app',
    'https://skygrid-code-server-02-production.up.railway.app/admin',
    'https://skygrid-code-server-03-production.up.railway.app'
  ]) {
    const changed = structuredClone(fixture);
    changed.slots[1].url = url;
    assert.throws(() => validateFleet(changed), /unapproved_editor_target/);
  }
});

test('connection failures cannot produce a false pass', async () => {
  const receipt = await auditFleet(fixture, {
    fetchImpl: async () => { throw Error('network offline'); }
  });
  assert.equal(receipt.results[1].status, 'FAIL_CLOSED');
  assert.equal(receipt.results[1].samples[0].error, 'connection_failed');
});
