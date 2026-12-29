import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { approvalBytes, verifyApprovals } from '../lib/atm-approvals.mjs';

const roles = ['sender', 'receiver', 'owner'];
const keys = Object.fromEntries(roles.map(role => [role, generateKeyPairSync('ed25519')]));
const pem = key => key.export({ type: 'spki', format: 'pem' });
function fixture(times = [101, 102, 103]) {
  const scope = { routeHash: 'sha256:' + 'a'.repeat(64), issuedAt: 100, expiresAt: 220 };
  const registry = {}, approvals = [];
  for (const [i, role] of roles.entries()) {
    const id = 'fixture-' + role;
    registry[role] = { id, publicKey: pem(keys[role].publicKey) };
    const fields = { role, id, at: times[i] };
    const data = approvalBytes({ ...scope, ...fields, prior: approvals });
    approvals.push({ ...fields, signature: sign(null, data, keys[role].privateKey).toString('base64') });
  }
  return { ...scope, registry, approvals, now: 104 };
}
const blocked = (input, u = 0) => {
  const out = verifyApprovals(input);
  assert.equal(out.gate9, false);
  assert.equal(out.u, u);
  assert.notEqual(out.reason, 'ok');
};

test('u=2 alone cannot satisfy Gate 9, even when all approvals occur in one second', () => {
  const input = fixture([100, 100, 100]);
  for (const [i, role] of roles.entries()) {
    assert.deepEqual(verifyApprovals({ ...input, approvals: input.approvals.slice(0, i) }),
      { u: i, gate9: false, reason: role + '_required' });
  }
  assert.deepEqual(verifyApprovals(input), { u: 2, gate9: true, reason: 'ok' });
});

test('reordered, omitted, repeated or modified attestations fail closed', () => {
  const input = fixture();
  const [s, r, o] = input.approvals;
  blocked({ ...input, approvals: [r, s, o] });
  blocked({ ...input, approvals: [s, o] }, 1);
  blocked({ ...input, approvals: [s, r, o, o] });
  blocked({ ...input, approvals: [s, r, { ...o, signature: r.signature }] }, 2);
  blocked({ ...input, approvals: [s, { ...r, id: o.id }, o] }, 1);
  blocked({ ...input, approvals: [s, r, { ...o, at: 104 }] }, 2);
  blocked({ ...input, routeHash: 'sha256:' + 'b'.repeat(64) });
  blocked({ ...input, issuedAt: 101 });
  blocked({ ...input, expiresAt: 219 });
});

test('receiver and owner each bind the exact signed history, even among valid approvals', () => {
  const input = fixture();
  const [s, r, o] = input.approvals;
  const [otherSender] = fixture([100, 102, 103]).approvals;
  const [, otherReceiver] = fixture([101, 101, 103]).approvals;
  blocked({ ...input, approvals: [otherSender, r, o] }, 1);
  blocked({ ...input, approvals: [s, otherReceiver, o] }, 2);
});

test('time bounds reject expiry, future, out-of-order, backdated and fractional approvals', () => {
  const input = fixture();
  blocked({ ...input, expiresAt: 221 });
  blocked({ ...input, now: 220 });
  blocked({ ...input, now: 99 });
  blocked({ ...input, now: NaN });
  blocked(fixture([99, 102, 103]));
  blocked(fixture([101, 100, 103]), 1);
  blocked(fixture([101, 102, 101]), 2);
  blocked(fixture([101, 102, 105]), 2);
  blocked(fixture([101, 102.5, 103]), 1);
});

test('registry rejects aliased identities, duplicate keys, non-Ed25519 keys and private keys', () => {
  const input = fixture();
  const { sender, owner } = input.registry;
  for (const overrides of [
    { id: sender.id.toUpperCase() },
    { publicKey: sender.publicKey.replaceAll('\n', '\r\n') },
    { publicKey: pem(generateKeyPairSync('ed448').publicKey) },
    { publicKey: keys.owner.privateKey.export({ type: 'pkcs8', format: 'pem' }) },
    { publicKey: owner.publicKey + sender.publicKey },
    { publicKey: 'invalid' },
    { extra: true },
  ]) blocked({ ...input, registry: { ...input.registry, owner: { ...owner, ...overrides } } });
});

test('malformed, noncanonical and self-keyed records never authorize', () => {
  const input = fixture();
  for (const bad of [null, {}, { ...input, approvals: null }, { ...input, registry: null },
    { ...input, routeHash: 'invalid' }, { ...input, bypass: true }, { ...input, approvals: Array(3) }])
    blocked(bad);
  const [s, r, o] = input.approvals;
  const alias = s.signature.slice(0, -2) + '  ';
  for (const overrides of [{ signature: alias }, { signature: 'junk' }, { publicKey: input.registry.sender.publicKey }])
    blocked({ ...input, approvals: [{ ...s, ...overrides }, r, o] });
});
