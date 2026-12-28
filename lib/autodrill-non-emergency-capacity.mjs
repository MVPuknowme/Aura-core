import { createHash, createPublicKey, verify } from 'node:crypto';

export const LANES = Object.freeze({
  base: 'observe', scroll: 'observe', ethereum_mainnet_observe_only: 'observe',
  usdc_quote_only: 'quote', blockscout: 'observe', cloudflare_status: 'observe',
  aws_status: 'observe', community_compute: 'resource_draft', device_compute: 'resource_draft'
});
const canonical = value => Array.isArray(value) ? value.map(canonical) :
  value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort()
    .map(key => [key, canonical(value[key])])) : value;
export const capacityDigest = value => 'sha256:' + createHash('sha256')
  .update(JSON.stringify(canonical(value))).digest('hex');
export const capacityAckMessage = payload => Buffer.from(JSON.stringify(canonical(payload)));
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,80}$/.test(value);
const laneName = lane => lane === 'device_compute_proof_only' ? 'device_compute' : lane;

const MAX_EMERGENCY_WINDOW_MS = 120_000;
const evidenceFields = ['source', 'verified', 'active', 'at', 'until'];

// Only the operator context supplies state. A positive signal takes priority
// even if its timing is suspect or the other signal says inactive.
function checkEmergency(trusted) {
  // Sample time before reading the signals so an update during a clock read
  // is visible. Even if the clock fails, an active signal has priority.
  let now;
  try {
    const { clock = Date.now } = trusted;
    now = clock();
  } catch {
    return { reason: trusted.emergencyActive === true || trusted.emergencyEvidence?.active === true
      ? 'emergency_routing_priority' : 'invalid_input_or_trust' };
  }
  const flag = trusted.emergencyActive;
  if (flag === true) return { reason: 'emergency_routing_priority' };
  const evidence = structuredClone(trusted.emergencyEvidence);
  if (evidence?.active === true) return { reason: 'emergency_routing_priority' };
  if (flag !== false || evidence == null || !Object.hasOwn(trusted, 'emergencyActive') ||
      !Object.hasOwn(trusted, 'emergencyEvidence')) return { reason: 'emergency_state_unknown' };
  if (Object.getPrototypeOf(evidence) !== Object.prototype ||
      Object.keys(evidence).length !== evidenceFields.length ||
      !evidenceFields.every(key => Object.hasOwn(evidence, key)) ||
      evidence.active !== false || evidence.verified !== true) {
    return { reason: 'emergency_evidence_invalid' };
  }
  const { at, until, source } = evidence;
  const policy = trusted.policy;
  if (!validId(source) || !policy || !Object.hasOwn(policy, 'emergency_source') ||
      source !== policy.emergency_source) {
    return { reason: 'emergency_source_untrusted' };
  }
  if (![now, at, until].every(Number.isSafeInteger) || at < 0 || now < 0 ||
      until <= at || until - at > MAX_EMERGENCY_WINDOW_MS) {
    return { reason: 'emergency_evidence_invalid' };
  }
  if (at > now) return { reason: 'emergency_evidence_future' };
  if (now >= until) return { reason: 'emergency_evidence_expired' };
  return { now, source, at, until, hash: capacityDigest(evidence) };
}

// Separate profile from the transaction-only XML lab. Trust, policy and clock are
// local dependencies, never fields selected by the submitting manifest.
export function selectNonEmergencyCapacity(request, trusted = {}) {
  const emptyPlan = () => ({
    schema: 'skygrid.non-emergency-capacity-plan.v1',
    service: 'SKYGRID Protocol (skygrid-protocol.net)',
    mode: 'non_emergency_capacity', sentinel: 'fail_closed', status: 'HOLD',
    allowedToExecute: false, activation_allowed: false, emergency_priority: true,
    recommendations: [], resource_drafts: [], held: [], value_status: 'UNVERIFIED'
  });
  const seal = (reason, plan = emptyPlan()) => {
    const body = { ...plan, reason };
    return { ...body, receipt_hash: capacityDigest(body) };
  };
  try {
    const emergency = checkEmergency(trusted);
    if (emergency.reason) return seal(emergency.reason);
    const { now } = emergency;
    // Snapshot the submitted request only after the emergency gate.
    const r = structuredClone(request);
    if (!validId(r.id) || r.intent !== 'help_ethereum_non_emergency' ||
        r.mode !== 'non_emergency_capacity' || !['recommend', 'draft'].includes(r.action) ||
        !Array.isArray(r.locations) || r.locations.length > 64 ||
        !Number.isSafeInteger(r.at) || !Number.isSafeInteger(r.until) ||
        r.at > now || now >= r.until || r.until <= r.at || r.until - r.at > 120000) {
      return seal('invalid_or_expired_request');
    }
    const result = emptyPlan();
    let reviewUntil = Math.min(r.until, emergency.until);
    // Recheck even on a PNPK denial. A new emergency supersedes the review
    // reason, and no provisional rankings or proof claims may escape on error.
    const finish = reason => {
      const final = checkEmergency(trusted);
      if (final.reason) return seal(final.reason);
      if (final.hash !== emergency.hash || final.now < now) return seal('emergency_state_changed');
      if (final.now >= r.until) return seal('invalid_or_expired_request');
      if (final.now >= reviewUntil) return seal('local_owner_proof_expired');
      result.emergency_evidence_hash = emergency.hash;
      result.emergency_observed_at = emergency.at;
      result.emergency_valid_until = emergency.until;
      result.evaluated_at = final.now;
      if (result.status === 'REVIEW_ONLY') result.review_valid_until = reviewUntil;
      return seal(reason, result);
    };
    if (new Set(r.locations.map(x => x.id)).size !== r.locations.length ||
        r.locations.some(x => !validId(x.id))) return finish('ambiguous_locations');
    const policy = structuredClone(trusted.policy);
    if (policy?.emergency_source !== emergency.source) return finish('emergency_source_untrusted');
    if (policy?.schema !== 'skygrid.non-emergency-capacity-policy.v1' ||
        !Array.isArray(policy.allowed_lanes) || policy.allowed_lanes.some(l => !Object.hasOwn(LANES, l))) {
      return finish('local_policy_required');
    }
    const { pnpk, ...body } = r;
    if (pnpk?.u !== 2 || !Array.isArray(pnpk.acks) || pnpk.acks.length !== 2) return finish('pnpk_u2_required');
    const requestHash = capacityDigest(body), policyHash = capacityDigest(policy);
    const parties = new Set(), keys = [];
    for (const role of ['sender', 'receiver']) {
      const ack = pnpk.acks.find(a => a.payload?.role === role);
      const pin = trusted.parties?.[role];
      const p = ack?.payload;
      if (!pin || !validId(pin.id) || !p || p.schema !== 'skygrid.capacity-ack.v1' ||
          p.party !== pin.id || p.request_hash !== requestHash || p.policy_hash !== policyHash ||
          p.decision !== 'REVIEW_ONLY' || p.at !== r.at || p.until !== r.until ||
          typeof ack.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(ack.signature)) {
        return finish('pnpk_attestation_invalid');
      }
      const key = createPublicKey(pin.publicKey);
      if (key.asymmetricKeyType !== 'ed25519' ||
          !verify(null, capacityAckMessage(p), key, Buffer.from(ack.signature, 'base64'))) {
        return finish('pnpk_attestation_invalid');
      }
      parties.add(pin.id);
      keys.push(key.export({ format: 'der', type: 'spki' }).toString('hex'));
    }
    if (parties.size !== 2 || keys[0] === keys[1]) return finish('independent_parties_required');
    result.request_hash = requestHash;
    result.policy_hash = policyHash;
    result.pnpk = { u: 2, status: 'VERIFIED_FOR_REVIEW_ONLY' };
    for (const row of r.locations) {
      const lane = laneName(row.lane);
      const hold = reason => result.held.push({ id: row.id, lane, reason });
      if (!Object.hasOwn(LANES, lane) || !policy.allowed_lanes.includes(lane)) {
        hold('lane_not_allowed'); continue;
      }
      if (row.authorized !== true || row.status !== 'observe_only') {
        hold('location_not_ready'); continue;
      }
      const operation = LANES[lane];
      if (operation === 'resource_draft') {
        const proof = structuredClone(trusted.ownerProofs?.[row.id]);
        if (proof?.verified !== true || proof.location_hash !== capacityDigest(row) ||
            proof.local_opt_in !== true || proof.off_switch_available !== true ||
            !Number.isSafeInteger(proof.at) || !Number.isSafeInteger(proof.until) ||
            proof.at > now || now >= proof.until || proof.until - proof.at > 120000) {
          hold('local_owner_proof_required'); continue;
        }
        reviewUntil = Math.min(reviewUntil, proof.until);
      }
      // Ranking is a transparent local preference, not measured yield or revenue.
      const score = ['base', 'scroll'].includes(lane) ? 90 : operation === 'resource_draft' ? 60 : 70;
      const item = { id: row.id, lane, operation, score, allowedToExecute: false };
      result.recommendations.push(item);
      if (operation === 'resource_draft' && r.action === 'draft') {
        result.resource_drafts.push({ ...item, status: 'DRAFT_ONLY', activation_allowed: false });
      }
    }
    result.recommendations.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    result.status = result.recommendations.length ? 'REVIEW_ONLY' : 'HOLD';
    return finish(result.recommendations.length ? 'ranked_for_review' : 'no_eligible_lane');
  } catch {
    // Never echo malformed submitted data or errors containing local configuration.
    return seal('invalid_input_or_trust');
  }
}
