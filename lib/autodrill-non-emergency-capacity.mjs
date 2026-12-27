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

// Separate profile from the transaction-only XML lab. Trust, policy and clock are
// local dependencies, never fields selected by the submitting manifest.
export function selectNonEmergencyCapacity(request, trusted = {}) {
  const result = {
    schema: 'skygrid.non-emergency-capacity-plan.v1',
    service: 'SKYGRID Protocol (skygrid-protocol.net)',
    mode: 'non_emergency_capacity', sentinel: 'fail_closed', status: 'HOLD',
    allowedToExecute: false, activation_allowed: false, emergency_priority: true,
    recommendations: [], resource_drafts: [], held: [], value_status: 'UNVERIFIED'
  };
  const finish = reason => {
    result.reason = reason;
    return { ...result, receipt_hash: capacityDigest(result) };
  };
  try {
    // Snapshot all caller objects before evaluation; no transport or executor exists.
    const r = structuredClone(request);
    const now = (trusted.clock ?? Date.now)();
    if (trusted.emergencyActive !== false) return finish(
      trusted.emergencyActive === true ? 'emergency_routing_priority' : 'emergency_state_unknown');
    if (!Number.isSafeInteger(now) || !validId(r.id) || r.intent !== 'help_ethereum_non_emergency' ||
        r.mode !== 'non_emergency_capacity' || !['recommend', 'draft'].includes(r.action) ||
        !Array.isArray(r.locations) || r.locations.length > 64 ||
        !Number.isSafeInteger(r.at) || !Number.isSafeInteger(r.until) ||
        r.at > now || now >= r.until || r.until <= r.at || r.until - r.at > 120000) {
      return finish('invalid_or_expired_request');
    }
    if (new Set(r.locations.map(x => x.id)).size !== r.locations.length ||
        r.locations.some(x => !validId(x.id))) return finish('ambiguous_locations');
    const policy = structuredClone(trusted.policy);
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
        const proof = trusted.ownerProofs?.[row.id];
        if (proof?.verified !== true || proof.location_hash !== capacityDigest(row) ||
            proof.local_opt_in !== true || proof.off_switch_available !== true ||
            !Number.isSafeInteger(proof.at) || !Number.isSafeInteger(proof.until) ||
            proof.at > now || now >= proof.until || proof.until - proof.at > 120000) {
          hold('local_owner_proof_required'); continue;
        }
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
    return finish('invalid_input_or_trust');
  }
}
