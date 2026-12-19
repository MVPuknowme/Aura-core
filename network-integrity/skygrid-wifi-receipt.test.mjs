import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRecorder, makeReceipt, verifyReceipt } from '../scripts/mesh-receipt.mjs';

const check = { event: 'CHECK', tick: 8, selected_peer: 'peer-1', counts: { sent: 5, ok: 4 } };

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'sg-receipts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('PNPK checksums cover the envelope and nested evidence, independent of key order', () => {
  const packet = makeReceipt(check, 1700000000000);
  assert.equal(verifyReceipt(JSON.parse(JSON.stringify(packet))), true);
  assert.equal(packet.protection.payload_sha256, createHash('sha256').update(JSON.stringify(packet.payload)).digest('hex'));
  packet.proof.counts = { ok: 4, sent: 5 };
  assert.equal(verifyReceipt(packet), true);
  packet.proof.counts.ok++;
  assert.equal(verifyReceipt(packet), false);
  assert.equal(check.counts.ok, 4);
  assert.equal(verifyReceipt(null), false);
  assert.equal(verifyReceipt({ ...makeReceipt(check), signed: true }), false);
  assert.throws(() => makeReceipt({ ...check, selected_peer: 'host-name' }));
  assert.throws(() => makeReceipt({ ...check, tick: -1 }));
});

test('an untrusted packet cannot grant actions even with a recalculated checksum', () => {
  const { sha256, ...packet } = makeReceipt(check);
  packet.execution.executable = true;
  packet.permitted_actions.push('deploy');
  const sorted = JSON.stringify(packet, (_, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value);
  const changed = createHash('sha256').update(sorted).digest('hex');
  assert.notEqual(changed, sha256);
  assert.equal(verifyReceipt({ ...packet, sha256: changed }), false);
});

test('recorder saves changes, checkpoints and stop with bounded flapping history', t => {
  const dir = workspace(t), record = createRecorder(dir);
  const latest = () => join(dir, readdirSync(dir).find(name => name.endsWith('.latest.pnpk')));
  const read = () => JSON.parse(readFileSync(latest(), 'utf8'));
  record({ event: 'HOLD', tick: 1, selected_peer: null });
  record({ event: 'SELECT', tick: 2, selected_peer: 'peer-1' });
  record({ ...check, tick: 3, check_peer: 'peer-1', check_passed: true });
  record(check);
  assert.equal(read().proof.tick, 3);
  if (process.platform !== 'win32') assert.equal(statSync(latest()).mode & 0o777, 0o600);
  record({ ...check, tick: 32 });
  assert.equal(read().proof.tick, 32);
  for (let tick = 33; tick < 100; tick++) {
    record({ event: 'REMAP', tick, selected_peer: tick % 2 ? 'peer-2' : 'peer-1' });
  }
  record({ event: 'LINK_LOST', tick: 100, selected_peer: null });
  assert.equal(read().proof.event, 'LINK_LOST');
  record({ event: 'STOP', tick: 100, selected_peer: null });
  assert.equal(read().proof.event, 'STOP');
  assert.equal(readdirSync(dir).length, 65);
  for (const name of readdirSync(dir)) {
    assert.equal(verifyReceipt(JSON.parse(readFileSync(join(dir, name), 'utf8'))), true);
  }
});

test('verification CLI rejects unreadable or changed proof without printing content', t => {
  const file = join(workspace(t), 'proof.pnpk');
  const script = fileURLToPath(new URL('../scripts/mesh-receipt.mjs', import.meta.url));
  const run = () => spawnSync(process.execPath, [script, file], { encoding: 'utf8' });
  assert.equal(run().status, 1);
  writeFileSync(file, JSON.stringify(makeReceipt(check)));
  assert.equal(run().status, 0);
  writeFileSync(file, 'DO_NOT_PRINT_TEST_INPUT');
  const result = run();
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout + result.stderr, /DO_NOT_PRINT_TEST_INPUT/);
});
