import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { LANES, capacityDigest, capacityAckMessage, selectNonEmergencyCapacity } from '../lib/autodrill-non-emergency-capacity.mjs';
import { buildDraft } from '../scripts/skygrid-ethereum-collection-draft.mjs';

// Disposable synthetic test credentials only; no wallet or live signing path.
const now = 1800000000000;
function fixture() {
  const keys = Object.fromEntries(['sender', 'receiver'].map(role => [role, generateKeyPairSync('ed25519')]));
  const trusted = { emergencyActive: false, clock: () => now,
    policy: { schema: 'skygrid.non-emergency-capacity-policy.v1', allowed_lanes: Object.keys(LANES) },
    parties: Object.fromEntries(Object.entries(keys).map(([role, key]) => [role, {
      id: role, publicKey: key.publicKey.export({ type: 'spki', format: 'pem' })
    }])) };
  const request = { id: 'synthetic-request', mode: 'non_emergency_capacity', intent: 'help_ethereum_non_emergency',
    action: 'draft', at: now - 1000, until: now + 60000,
    locations: Object.keys(LANES).map(lane => ({ id: lane, lane, authorized: true, status: 'observe_only' })) };
  function attest() {
    const { pnpk, ...body } = request;
    request.pnpk = { u: 2, acks: ['sender', 'receiver'].map(role => {
      const payload = { schema: 'skygrid.capacity-ack.v1', role, party: trusted.parties[role].id,
        request_hash: capacityDigest(body), policy_hash: capacityDigest(trusted.policy),
        decision: 'REVIEW_ONLY', at: request.at, until: request.until };
      return { payload, signature: sign(null, capacityAckMessage(payload), keys[role].privateKey).toString('base64') };
    }) };
  }
  attest();
  return { request, trusted, attest, run: () => selectNonEmergencyCapacity(request, trusted) };
}
const hold = result => { assert.equal(result.status, 'HOLD'); assert.equal(result.allowedToExecute, false); assert.deepEqual(result.recommendations, []); };
test('ranks eligible lanes, preserves mainnet observation and quote operations', () => {
  const f = fixture(), r = f.run();
  assert.equal(r.status, 'REVIEW_ONLY');
  assert.equal(r.recommendations[0].lane, 'base');
  assert.equal(r.recommendations.find(x => x.lane === 'ethereum_mainnet_observe_only').operation, 'observe');
  assert.equal(r.recommendations.find(x => x.lane === 'usdc_quote_only').operation, 'quote');
  assert.equal(r.held.length, 2);
  assert.equal(r.allowedToExecute, false);
  assert.equal(r.value_status, 'UNVERIFIED');
});
for (const state of [true, undefined, 'false', null]) test(`emergency state ${state} prevents selection`, () => {
  const f = fixture(); f.trusted.emergencyActive = state; hold(f.run());
});
for (const action of ['sign', 'transfer', 'bridge', 'activate', 'pay']) test(`denies ${action}`, () => {
  const f = fixture(); f.request.action = action; f.attest(); hold(f.run());
});
test('missing ACK, repeated role, u mismatch and self-issued pins fail closed', () => {
  for (const change of [f => f.request.pnpk.acks.pop(),
    f => f.request.pnpk.acks[1] = f.request.pnpk.acks[0],
    f => f.request.pnpk.u = '2', f => delete f.trusted.parties]) {
    const f = fixture(); change(f); hold(f.run());
  }
});
test('distinct party IDs and distinct pinned keys are both required', () => {
  for (const same of ['id', 'publicKey']) {
    const f = fixture(); f.trusted.parties.receiver[same] = f.trusted.parties.sender[same];
    f.attest(); hold(f.run());
  }
});
test('tampered body, policy, signature and expiry fail closed', () => {
  for (const change of [f => f.request.locations[0].authorized = false,
    f => f.trusted.policy.allowed_lanes.pop(),
    f => f.request.pnpk.acks[0].signature = 'A'.repeat(86) + '==',
    f => f.trusted.clock = () => f.request.until]) {
    const f = fixture(); change(f); hold(f.run());
  }
});
test('future and overlong requests fail closed even with valid test attestations', () => {
  for (const change of [f => f.request.at = now + 1, f => f.request.until = now + 120001]) {
    const f = fixture(); change(f); f.attest(); hold(f.run());
  }
});
test('unapproved and unknown lanes cannot enter the draft', () => {
  const f = fixture(); f.request.locations = [{ id: 'x', lane: 'arbitrary', authorized: true, status: 'observe_only' },
    { id: 'y', lane: 'base', authorized: false, status: 'observe_only' }];
  f.attest(); assert.equal(f.run().held.length, 2); hold(f.run());
});
test('equipment requires fresh row-bound local proof, opt-in and off-switch', () => {
  const f = fixture(); const row = f.request.locations.find(x => x.lane === 'device_compute');
  const proof = { verified: true, location_hash: capacityDigest(row), local_opt_in: true,
    off_switch_available: true, at: now - 1, until: now + 1000 };
  f.trusted.ownerProofs = { [row.id]: proof };
  assert.equal(f.run().resource_drafts.length, 1);
  for (const bad of [{ local_opt_in: false }, { off_switch_available: false },
    { until: now }, { location_hash: 'sha256:bad' }]) {
    f.trusted.ownerProofs[row.id] = { ...proof, ...bad };
    assert.equal(f.run().resource_drafts.length, 0);
  }
});
test('duplicate IDs and malformed objects return HOLD', () => {
  const f = fixture(); f.request.locations.push(f.request.locations[0]); f.attest(); hold(f.run());
  for (const input of [null, {}, [], { locations: [null] }]) hold(selectNonEmergencyCapacity(input, f.trusted));
});
test('CLI adapter uses guarded selector and ignores manifest trust claims', () => {
  const f = fixture(); const manifest = { request: f.request, locations: f.request.locations, ...f.trusted };
  hold(buildDraft(manifest));
  const draft = buildDraft(manifest, f.trusted);
  assert.equal(draft.collection_draft.included_locations.length, 7);
  assert.equal(draft.allowedToExecute, false);
});
test('output checksum reconstructs and input objects remain unchanged', () => {
  const f = fixture(), before = JSON.stringify(f.request), r = f.run();
  const { receipt_hash, ...body } = r; assert.equal(receipt_hash, capacityDigest(body));
  assert.equal(JSON.stringify(f.request), before);
  assert.ok(r.recommendations.every(x => x.allowedToExecute === false));
});
