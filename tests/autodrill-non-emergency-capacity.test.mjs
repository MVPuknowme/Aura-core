import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { LANES, capacityDigest, capacityAckMessage, selectNonEmergencyCapacity } from '../lib/autodrill-non-emergency-capacity.mjs';
import { buildDraft } from '../scripts/skygrid-ethereum-collection-draft.mjs';

// Disposable synthetic test credentials only; no wallet or live signing path.
const now = 1800000000000;
function inactiveEvidence() {
  return { source: 'dispatch-test', verified: true, active: false, at: now - 1000, until: now + 30000 };
}
function reviewInputs() {
  const trusted = { emergencyActive: false, emergencyEvidence: inactiveEvidence(), clock: () => now,
    policy: { schema: 'skygrid.non-emergency-capacity-policy.v1', emergency_source: 'dispatch-test',
      allowed_lanes: Object.keys(LANES) } };
  const request = { id: 'synthetic-request', mode: 'non_emergency_capacity', intent: 'help_ethereum_non_emergency',
    action: 'draft', at: now - 1000, until: now + 60000,
    locations: Object.keys(LANES).map(lane => ({ id: lane, lane, authorized: true, status: 'observe_only' })) };
  return { request, trusted };
}
function fixture() {
  const keys = Object.fromEntries(['sender', 'receiver'].map(role => [role, generateKeyPairSync('ed25519')]));
  const { request, trusted } = reviewInputs();
  trusted.parties = Object.fromEntries(Object.entries(keys).map(([role, key]) => [role, {
    id: role, publicKey: key.publicKey.export({ type: 'spki', format: 'pem' })
  }]));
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
  assert.equal(r.emergency_evidence_hash, capacityDigest(f.trusted.emergencyEvidence));
  assert.equal(r.emergency_valid_until, f.trusted.emergencyEvidence.until);
  assert.equal(r.review_valid_until, f.trusted.emergencyEvidence.until);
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
    f => { f.trusted.emergencyEvidence.until = now + 90000; f.trusted.clock = () => f.request.until; }]) {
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
  assert.equal(f.run().review_valid_until, proof.until);
  let reads = 0;
  f.trusted.clock = () => reads++ === 0 ? now : proof.until;
  assertEmergencyHold(f.run(), 'local_owner_proof_expired');
  f.trusted.clock = () => now;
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

// Run just these tests with --test-name-pattern='^freshness ' without generating
// credentials. A valid observation must reach the independent PNPK gate.
function assertEmergencyHold(plan, reason) {
  hold(plan);
  assert.equal(plan.reason, reason);
  assert.equal(plan.emergency_priority, true);
  assert.equal(plan.activation_allowed, false);
  assert.deepEqual(plan.resource_drafts, []);
  assert.deepEqual(plan.held, []);
  const { receipt_hash, ...body } = plan;
  assert.equal(receipt_hash, capacityDigest(body));
}
for (const [name, change, reason] of [
  ['missing observation', t => delete t.emergencyEvidence, 'emergency_state_unknown'],
  ['active flag without observation', t => { t.emergencyActive = true; delete t.emergencyEvidence; },
    'emergency_routing_priority'],
  ['inactive string flag', t => t.emergencyActive = 'false', 'emergency_state_unknown'],
  ['negative observation', (t, e) => { t.clock = () => 0; e.at = -1; e.until = 1; }, 'emergency_evidence_invalid'],
  ['missing verification', (t, e) => delete e.verified, 'emergency_evidence_invalid'],
  ['string verification', (t, e) => e.verified = 'true', 'emergency_evidence_invalid'],
  ['missing source', (t, e) => delete e.source, 'emergency_evidence_invalid'],
  ['missing flag', t => delete t.emergencyActive, 'emergency_state_unknown'],
  ['missing observation time', (t, e) => delete e.at, 'emergency_evidence_invalid'],
  ['missing expiry', (t, e) => delete e.until, 'emergency_evidence_invalid'],
  ['unverified source', (t, e) => e.verified = false, 'emergency_evidence_invalid'],
  ['unpinned source', t => delete t.policy.emergency_source, 'emergency_source_untrusted'],
  ['wrong source', (t, e) => e.source = 'other', 'emergency_source_untrusted'],
  ['string flag', (t, e) => e.active = 'false', 'emergency_evidence_invalid'],
  ['string timestamp', (t, e) => e.at = String(now), 'emergency_evidence_invalid'],
  ['unsafe timestamp', (t, e) => e.until = Number.MAX_SAFE_INTEGER + 1, 'emergency_evidence_invalid'],
  ['fractional timestamp', (t, e) => e.at = now - 0.5, 'emergency_evidence_invalid'],
  ['invalid clock', t => t.clock = () => NaN, 'emergency_evidence_invalid'],
  ['zero length', (t, e) => e.until = e.at, 'emergency_evidence_invalid'],
  ['inverted window', (t, e) => e.until = e.at - 1, 'emergency_evidence_invalid'],
  ['over 120 seconds', (t, e) => e.until = e.at + 120001, 'emergency_evidence_invalid'],
  ['stale despite extended expiry', (t, e) => e.at = now - 120001, 'emergency_evidence_invalid'],
  ['stale', (t, e) => e.until = now - 1, 'emergency_evidence_expired'],
  ['exact expiry', (t, e) => e.until = now, 'emergency_evidence_expired'],
  ['future by one ms', (t, e) => e.at = now + 1, 'emergency_evidence_future'],
  ['conflicting active flag', t => t.emergencyActive = true, 'emergency_routing_priority'],
  ['conflicting active evidence', (t, e) => e.active = true, 'emergency_routing_priority'],
  ['active', (t, e) => t.emergencyActive = e.active = true, 'emergency_routing_priority'],
  ['ambiguous observations', (t, e) => t.emergencyEvidence = [e, { ...e, active: true }], 'emergency_evidence_invalid'],
  ['contradictory extra field', (t, e) => e.emergencyActive = true, 'emergency_evidence_invalid']
]) test('freshness ' + name, () => {
  const { request, trusted } = reviewInputs();
  change(trusted, trusted.emergencyEvidence);
  assertEmergencyHold(selectNonEmergencyCapacity(request, trusted), reason);
});
test('freshness active emergency preempts malformed input and clock failure', () => {
  const { trusted } = reviewInputs();
  trusted.clock = () => { throw Error('clock unavailable'); };
  trusted.emergencyEvidence.active = true;
  trusted.emergencyEvidence.until = now - 1;
  assertEmergencyHold(selectNonEmergencyCapacity({ invalid() {} }, trusted), 'emergency_routing_priority');
});
test('freshness manifest cannot supply or refresh trusted evidence in the CLI adapter', () => {
  const { request, trusted } = reviewInputs();
  const manifest = { request: { ...request, emergencyEvidence: inactiveEvidence() },
    locations: request.locations, emergencyActive: false, emergencyEvidence: inactiveEvidence() };
  trusted.emergencyEvidence.until = now;
  const draft = buildDraft(manifest, trusted);
  assert.equal(draft.reason, 'emergency_evidence_expired');
  hold(draft);
  for (const key of ['included_locations', 'recommended_order', 'resource_drafts']) {
    assert.deepEqual(draft.collection_draft[key], []);
  }
});
test('freshness inclusive start and final millisecond still require PNPK u=2', () => {
  const { request, trusted } = reviewInputs();
  for (const at of [now, now - 119999]) {
    trusted.emergencyEvidence = { ...inactiveEvidence(), at, until: at + 120000 };
    assertEmergencyHold(selectNonEmergencyCapacity(request, trusted), 'pnpk_u2_required');
  }
});
test('freshness repeated review rechecks time independently of the request', () => {
  const { request, trusted } = reviewInputs();
  assertEmergencyHold(selectNonEmergencyCapacity(request, trusted), 'pnpk_u2_required');
  trusted.clock = () => trusted.emergencyEvidence.until;
  assertEmergencyHold(selectNonEmergencyCapacity(request, trusted), 'emergency_evidence_expired');
});

test('freshness valid observation cannot substitute for two independent ACKs', () => {
  const { request, trusted } = reviewInputs();
  for (const pnpk of [{ u: 1, acks: [{}, {}] }, { u: '2', acks: [{}, {}] }, { u: 2, acks: [{}] }]) {
    assertEmergencyHold(selectNonEmergencyCapacity({ ...request, pnpk }, trusted), 'pnpk_u2_required');
  }
  const pnpk = { u: 2, acks: [{}, {}] };
  assertEmergencyHold(selectNonEmergencyCapacity({ ...request, pnpk }, trusted), 'pnpk_attestation_invalid');
});
test('freshness fail closed on clock error without leaking local details', () => {
  const { request, trusted } = reviewInputs();
  trusted.clock = () => { throw Error('private-local-detail'); };
  const plan = selectNonEmergencyCapacity(request, trusted);
  assertEmergencyHold(plan, 'invalid_input_or_trust');
  assert.ok(!JSON.stringify(plan).includes('private-local-detail'));
});

for (const [name, update, reason] of [
  ['turns active', e => ({ ...e, active: true }), 'emergency_routing_priority'],
  ['disappears', () => undefined, 'emergency_state_unknown'],
  ['is replaced while fresh', e => ({ ...e, at: now }), 'emergency_state_changed'],
  ['loses verification', e => ({ ...e, verified: false }), 'emergency_evidence_invalid'],
  ['switches source', e => ({ ...e, source: 'alternate' }), 'emergency_source_untrusted']
]) test('freshness recheck when observation ' + name, () => {
  const { request, trusted } = reviewInputs();
  const initial = trusted.emergencyEvidence;
  let reads = 0;
  Object.defineProperty(trusted, 'emergencyEvidence', {
    get: () => reads++ === 0 ? initial : update(initial)
  });
  const plan = selectNonEmergencyCapacity(request, trusted);
  assertEmergencyHold(plan, reason);
  assert.equal(reads, 2);
  assert.ok(!('emergency_evidence_hash' in plan));
  assert.ok(!('pnpk' in plan));
});
for (const [name, end, reason] of [
  ['clock rollback', now - 1, 'emergency_state_changed'],
  ['observation expires', now + 30000, 'emergency_evidence_expired'],
  ['request expires', now + 20000, 'invalid_or_expired_request'],
  ['clock unavailable', NaN, 'emergency_evidence_invalid']
]) test('freshness recheck when ' + name, () => {
  const { request, trusted } = reviewInputs();
  if (reason === 'invalid_or_expired_request') request.until = end;
  let calls = 0;
  trusted.clock = () => calls++ === 0 ? now : end;
  assertEmergencyHold(selectNonEmergencyCapacity(request, trusted), reason);
  assert.equal(calls, 2);
});
test('freshness binds the observation and final clock to the selector checksum', () => {
  const { request, trusted } = reviewInputs();
  const snapshot = JSON.stringify({ request, trusted });
  const plan = selectNonEmergencyCapacity(request, trusted);
  assertEmergencyHold(plan, 'pnpk_u2_required');
  assert.equal(plan.emergency_evidence_hash, capacityDigest(trusted.emergencyEvidence));
  assert.equal(plan.emergency_observed_at, trusted.emergencyEvidence.at);
  assert.equal(plan.emergency_valid_until, trusted.emergencyEvidence.until);
  assert.equal(plan.evaluated_at, now);
  assert.ok(!('review_valid_until' in plan));
  assert.equal(JSON.stringify({ request, trusted }), snapshot);
  trusted.emergencyEvidence.at += 1;
  const other = selectNonEmergencyCapacity(request, trusted);
  assert.notEqual(plan.receipt_hash, other.receipt_hash);
});
test('freshness rejects an inactive flag and evidence inherited from a prototype', () => {
  const { request, trusted } = reviewInputs();
  assertEmergencyHold(selectNonEmergencyCapacity(request, Object.create(trusted)), 'emergency_state_unknown');
});
test('freshness cannot accept a manifest-only policy pin or clock', () => {
  const { request, trusted } = reviewInputs();
  request.policy = { ...trusted.policy };
  request.clock = now;
  delete trusted.policy.emergency_source;
  assertEmergencyHold(selectNonEmergencyCapacity(request, trusted), 'emergency_source_untrusted');
  trusted.policy = { ...request.policy };
  trusted.clock = () => trusted.emergencyEvidence.until;
  assertEmergencyHold(selectNonEmergencyCapacity(request, trusted), 'emergency_evidence_expired');
});

test('freshness active update during final clock read overrides PNPK denial', () => {
  const { request, trusted } = reviewInputs();
  let calls = 0;
  trusted.clock = () => {
    if (++calls === 2) trusted.emergencyActive = true;
    return now;
  };
  assertEmergencyHold(selectNonEmergencyCapacity(request, trusted), 'emergency_routing_priority');
});
test('freshness requires an explicit source pin on the local policy', () => {
  const { request, trusted } = reviewInputs();
  const { emergency_source, ...rest } = trusted.policy;
  trusted.policy = Object.assign(Object.create({ emergency_source }), rest);
  assertEmergencyHold(selectNonEmergencyCapacity(request, trusted), 'emergency_source_untrusted');
});

// Full-suite checks use the existing disposable ACK fixture.
test('valid review ACKs cannot override stale, missing, future, conflicting or active evidence', () => {
  for (const change of [
    t => t.emergencyEvidence.until = now,
    t => delete t.emergencyEvidence,
    t => t.emergencyEvidence.at = now + 1,
    t => t.emergencyEvidence.active = true,
    t => t.emergencyActive = t.emergencyEvidence.active = true
  ]) {
    const f = fixture();
    assert.equal(f.run().status, 'REVIEW_ONLY');
    change(f.trusted);
    const r = f.run();
    hold(r);
    assert.deepEqual(r.resource_drafts, []);
    assert.equal(r.activation_allowed, false);
  }
});
test('the source pin is covered by both review ACKs', () => {
  const f = fixture();
  f.trusted.policy.emergency_source = f.trusted.emergencyEvidence.source = 'replacement';
  assertEmergencyHold(f.run(), 'pnpk_attestation_invalid');
});
test('expiry or emergency during ranking discards all recommendations and drafts', () => {
  for (const reason of ['emergency_evidence_expired', 'emergency_routing_priority', 'emergency_state_changed']) {
    const f = fixture();
    const row = f.request.locations.find(x => x.lane === 'device_compute');
    f.trusted.ownerProofs = { [row.id]: { verified: true, location_hash: capacityDigest(row),
      local_opt_in: true, off_switch_available: true, at: now - 1, until: now + 50000 } };
    if (reason === 'emergency_evidence_expired') {
      let calls = 0;
      f.trusted.clock = () => calls++ ? f.trusted.emergencyEvidence.until : now;
    } else {
      const evidence = f.trusted.emergencyEvidence;
      let reads = 0;
      Object.defineProperty(f.trusted, 'emergencyEvidence', { get: () => reads++ ?
        { ...evidence, at: now, active: reason === 'emergency_routing_priority' } : evidence });
    }
    assertEmergencyHold(f.run(), reason);
  }
});
