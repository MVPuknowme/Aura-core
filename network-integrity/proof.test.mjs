import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sealReport, verifyReport, persistReport } from './proof.mjs';

const digest = 'a'.repeat(64);
const at = '2026-12-18T12:00:00.000Z';
const example = () => ({
  version: 1, mode: 'demo', generatedAt: at, intervalSeconds: 10, thresholdPct: 70,
  samples: [{ at, signalPct: 51, channel: 6, ssidMatch: null, channelMatch: null,
    tcpListeners: 0, udpEndpoints: 2, bluetoothDevices: null, wifiDirectAdapters: 1,
    dnsServers: 2, firewallEnabled: true, firewallDrops: null,
    status: 'DEGRADED', alerts: ['WIFI_BELOW_THRESHOLD'] }]
});

test('local PNPK package binds policy, report, permissions and exact proof path', () => {
  const draft = example();
  const { report, receipt } = sealReport(draft, digest);
  assert.equal(receipt.format, 'aura.pnpk');
  assert.equal(receipt.version, '0.1.0');
  assert.equal(receipt.signed, false);
  assert.equal(receipt.wallet_mode, 'read-only');
  assert.equal(receipt.raw_shell_execution, false);
  assert.equal(receipt.openai_required, false);
  for (const code of ['raw_shell', 'push', 'deploy', 'wallet_sign', 'wallet_send', 'secret_print']) {
    assert.ok(receipt.blocked_actions.includes(code) && !receipt.permitted_actions.includes(code));
  }
  draft.samples[0].signalPct = 6;
  assert.equal(report.samples[0].signalPct, 51);
  assert.equal(verifyReport(report, receipt, digest), true);
  assert.equal(verifyReport(report, receipt, 'b'.repeat(64)), false);
  for (const mutate of [
    x => x.report.samples[0].signalPct++, x => x.report.receiptId = 'b'.repeat(64),
    x => x.receipt.permitted_actions.push('deploy'), x => x.receipt.blocked_actions.pop(),
    x => x.receipt.proof_files[0] = '../bad', x => x.receipt.extra = 1, x => x.receipt.signed = true,
    x => x.receipt.proof_sha256 = '0'.repeat(64), x => x.report.mode = 'windows'
  ]) {
    const pair = structuredClone({ report, receipt });
    mutate(pair);
    assert.equal(verifyReport(pair.report, pair.receipt, digest), false);
  }
  assert.equal(verifyReport(null, null, digest), false);
});

test('no raw fields, unexpected types, unbounded reports or malformed timestamps', () => {
  for (const changes of [
    { ssid: 'private' }, { tcpListeners: '0' }, { signalPct: Infinity }, { channel: -1 },
    { at: '2026-12-19' }, { alerts: ['identifying data'] }, { alerts: ['A'.repeat(49)] },
    { bluetoothDevices: NaN }, { ssidMatch: 1 }, { status: 'SAFE' }
  ]) {
    const draft = example();
    Object.assign(draft.samples[0], changes);
    assert.throws(() => sealReport(draft, digest));
  }
  for (const changes of [
    { samples: [] }, { samples: Array(361).fill(example().samples[0]) }, { name: 'private' },
    { thresholdPct: 0 }, { intervalSeconds: 3601 }, { generatedAt: '2026-01-01T00:00:00.000Z' }
  ]) assert.throws(() => sealReport({ ...example(), ...changes }, digest));
  assert.throws(() => sealReport(example(), 'bad digest'));
});

async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(), 'skygrid-proof-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('only the latest verified window and its package remain on disk', async t => {
  const root = await temporary(t);
  const first = sealReport(example(), digest);
  const next = sealReport({ ...example(), mode: 'windows' }, digest);
  await persistReport(root, first);
  await persistReport(root, next);
  next.receipt.raw_shell_execution = true;
  await assert.rejects(persistReport(root, next));
  const folder = join(root, 'artifacts/pnpk');
  const receiptPath = join(folder, 'packages/network-integrity.pnpk');
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
  const path = join(root, 'artifacts/pnpk/proofs/network-integrity.json');
  const bytes = await readFile(path);
  assert.equal(receipt.proof_sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(verifyReport(JSON.parse(bytes), receipt, digest), true);
  assert.equal(verifyReport(first.report, receipt, digest), false);
  assert.deepEqual(await readdir(join(folder, 'proofs')), ['network-integrity.json']);
  assert.deepEqual(await readdir(join(folder, 'packages')), ['network-integrity.pnpk']);
  if (process.platform !== 'win32') {
    for (const file of [path, receiptPath]) assert.equal((await stat(file)).mode & 0o777, 0o600);
  }
});

test('directory links below a private root cannot redirect proofs', async t => {
  const root = await temporary(t);
  const elsewhere = await temporary(t);
  await symlink(elsewhere, join(root, 'artifacts'), 'junction');
  await assert.rejects(persistReport(root, sealReport(example(), digest)));
  assert.deepEqual(await readdir(elsewhere), []);
});
