import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { catalog, ceilings, fixtures, plan } from '../lib/capacity.mjs';
import { verify } from '../lib/evidence.mjs';

const at = Date.UTC(2026, 11, 19);
const req = {
  primary: 'mock-device-01',
  hours: 4,
  addons: [],
  scenario: 'healthy',
  revenueCents: 10000,
};
test('the inventory and tier ceilings match the public contract', () => {
  const spec = JSON.parse(readFileSync(new URL('../openapi.json', import.meta.url), 'utf8'));
  assert.deepEqual(catalog(), spec.components.schemas.Catalog.example);
  const hw = { cpu: 7, totalMiB: 16384, freeMiB: 4096, freeGB: 120, systemDisk: true, freeGpuMiB: 4095 };
  assert.deepEqual(ceilings(hw), { threads: 3, ramMiB: 2048, storageGB: 20, gpus: 0 });
  assert.throws(() => ceilings({ ...hw, cpu: 0.5 }));
  assert.throws(() => ceilings({ ...hw, freeMiB: 30000 }));
});
test('a healthy device uses a distinct server and adds no rent or payment', () => {
  const r = plan(req, { at });
  assert.deepEqual([r.selected, r.standby], ['mock-device-01', 'mock-server-01']);
  assert.deepEqual(r.quote, { grossCents: 10000, ownerCents: 9650, skygridCents: 350, billedCents: 0 });
  assert.equal(r.receipt.proof.upfrontRentCents, 0);
  assert.ok(Object.values(r.receipt.barriers).every((v) => v === false));
  assert.ok(verify(r.receipt));
  assert.equal(plan(req, { at }).receipt.sha256, r.receipt.sha256);
  r.receipt.proof.request.hours = 24;
  assert.equal(verify(r.receipt), false);
});
for (const [scenario, status] of [
  ['degraded', 'BACKUP'],
  ['down', 'BACKUP'],
  ['unknown', 'HOLD'],
  ['all_down', 'HOLD'],
]) {
  test('device state ' + scenario + ' yields ' + status, () => {
    const r = plan({ ...req, scenario }, { at });
    assert.equal(r.status, status);
    assert.equal(r.allowedToExecute, false);
    assert.equal(r.selected, status === 'HOLD' ? null : 'mock-server-01');
  });
}
test('all tiers and the full 16-combination add-on matrix fit only eligible nodes', () => {
  const cat = catalog();
  for (const hours of cat.tiers)
    for (let mask = 0; mask < 16; mask++) {
      const addons = cat.addons.filter((_, i) => mask & (1 << i)).map((a) => a.id);
      const r = plan({ ...req, hours, addons }, { at });
      assert.ok(r.selected);
      const n = cat.nodes.find((x) => x.id === r.selected);
      assert.ok(Object.keys(r.requested).every((k) => r.requested[k] <= n.limits[k]));
      assert.ok(n.consent && n.idle);
      assert.equal(r.receipt.proof.simulatedUnits.gpuHours, mask & 8 ? hours : 0);
      assert.equal(r.quote.billedCents, 0);
    }
});
test('server loss moves all add-ons together to one approved independent standby', () => {
  const r = plan(
    { ...req, primary: 'mock-server-01', addons: ['cpu', 'memory', 'gpu', 'storage'], scenario: 'down' },
    { at },
  );
  assert.deepEqual(r.requested, { threads: 6, ramMiB: 10240, storageGB: 125, gpus: 1 });
  assert.equal(r.selected, 'mock-server-02');
  assert.equal(r.standby, null);
});
test('unknown or stale primary evidence blocks planning despite spare servers', () => {
  for (const patch of [
    { observedAt: at - 300001 },
    { observedAt: at + 1 },
    { health: null },
    { latency: NaN },
  ]) {
    const pool = fixtures(at);
    Object.assign(pool[0], patch);
    const r = plan(req, { at, pool });
    assert.equal(r.status, 'HOLD');
    assert.equal(r.standby, null);
  }
});
test('revoked, busy, stopped, short-window and unhealthy nodes cannot qualify', () => {
  for (const patch of [
    { consent: false },
    { idle: false },
    { stopped: true },
    { expiresAt: at + 5000 },
    { health: 94 },
    { latency: 251 },
  ]) {
    const pool = fixtures(at);
    Object.assign(pool[0], patch);
    const r = plan(req, { at, pool });
    assert.equal(r.selected, 'mock-server-01');
    assert.notEqual(r.standby, 'mock-device-02');
  }
});
test('failover rejects correlated backup sites and exhausted inventory', () => {
  const pool = fixtures(at);
  pool[1].domain = pool[0].domain;
  pool[2].region = pool[0].region;
  assert.equal(plan({ ...req, scenario: 'down' }, { at, pool }).status, 'HOLD');
});
test('invalid requests and client authority claims fail closed', () => {
  for (const partial of [
    { primary: 'nowhere' },
    { hours: 2 },
    { hours: '4' },
    { addons: ['cpu', 'cpu'] },
    { addons: ['miner'] },
    { revenueCents: -1 },
    { revenueCents: 1.2 },
    { revenueCents: 100000001 },
    { execute: true },
    { scenario: 'force' },
    { wallet: 'fake' },
    { primary: 'mock-other' },
  ])
    assert.throws(() => plan({ ...req, ...partial }, { at }));
});

test('an unknown primary always holds, even when its consent has been withdrawn', () => {
  for (const { id } of catalog().nodes) {
    const result = plan({ ...req, primary: id, scenario: 'unknown' }, { at });
    assert.equal(result.status, 'HOLD');
    assert.equal(result.selected, null);
    assert.equal(result.standby, null);
  }
});
