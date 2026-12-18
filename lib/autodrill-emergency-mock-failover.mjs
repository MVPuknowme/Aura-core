import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { planRegionalLeaseFabric } from './autodrill-regional-lease-fabric.mjs';
import { canonicalPayload } from './autodrill-lease-use.mjs';

export const PRIORITY = Object.freeze(['cellular','wifi_mesh','isp','lorawan','satellite','bluetooth_mesh']);
export const MOCK_LANE = 'emergency_mock_failover';
const HASH = /^sha256:[0-9a-f]{64}$/;
const MOCK_ID = /^mock-[a-zA-Z0-9_-]{1,100}$/;
const CLOUD_STATES = new Set(['healthy','degraded','down','unknown']);
const PROVIDERS = {'aws': 'mock-us-east-1', 'azure': 'mock-eastus'};
const hash = value => 'sha256:' + createHash('sha256').update(canonicalPayload(value)).digest('hex');
const check = (ok, reason) => { if (!ok) throw new Error(reason); };
const date = value => typeof value === 'string' ? Date.parse(value) : NaN;

export function validateEmergencyMockPolicy(policy) {
  const lane = policy?.provisioning_router?.[MOCK_LANE];
  check(policy?.pnpk_profile === 'runtime-policy' && policy?.mode === 'controlled_pilot' && policy?.sentinel === 'fail_closed', 'runtime_policy_required');
  check(['payment_execution','device_activation','production_failover','private_data_movement'].every(key => policy.runtime_policy?.[key] === false), 'runtime_guardrails_required');
  check(lane?.enabled === true && lane.execution_authority === 'none' && lane.mode === 'mock_only' && lane.sentinel === 'fail_closed', 'mock_lane_required');
  check(JSON.stringify(lane.transport_preference) === JSON.stringify(PRIORITY), 'transport_policy_mismatch');
  check(lane.exact_route_offer_receipt_binding_required === true && lane.activation_grant_required_for_production === true &&
    lane.mock_receipt_production_use_allowed === false && lane.production_failover_allowed === false &&
    lane.payment_execution_allowed === false && lane.billable === false, 'mock_boundary_required');
  const terms = policy.provisioning_router.capacity_lease_delivery?.commercial_model;
  check(terms?.type === 'shared_capacity_revenue_share' && terms.skygrid_fee_bps === 350 && terms.capacity_owner_share_bps === 9650 &&
    terms.upfront_capacity_cost_usd === 0 && terms.invoice_required === true && terms.revenue_event_receipt_required === true, 'commercial_terms_mismatch');
  return lane;
}

function verifyEdge(envelope, key, runId, now) {
  check(typeof key === 'string' && Buffer.byteLength(key) >= 32 &&
    typeof envelope?.payload_b64 === 'string' && envelope.payload_b64.length <= 16000 &&
    typeof envelope.hmac_sha256 === 'string' && /^[0-9a-f]{64}$/.test(envelope.hmac_sha256), 'mock_edge_signature_required');
  const bytes = Buffer.from(envelope.payload_b64,'base64');
  check(bytes.toString('base64') === envelope.payload_b64, 'mock_edge_encoding_invalid');
  const expected = createHmac('sha256',key).update(bytes).digest();
  check(timingSafeEqual(expected, Buffer.from(envelope.hmac_sha256,'hex')), 'mock_edge_signature_invalid');
  const edge = JSON.parse(bytes.toString('utf8'));
  check(edge.schema === 'skygrid.edge-mock-handoff.v1' && edge.mode === 'mock_only' &&
    MOCK_ID.test(runId) && edge.run_id === runId && HASH.test(edge.edge_report_hash), 'mock_edge_binding_invalid');
  const issued = date(edge.issued_at), expires = date(edge.expires_at);
  check(Number.isFinite(issued) && Number.isFinite(expires) && issued <= now && now < expires && expires-issued <= 300000, 'mock_edge_expired');
  check(JSON.stringify(edge.priority) === JSON.stringify(PRIORITY) && edge.status === 'candidate_verified' &&
    edge.workload === 'emergency_telemetry' && PRIORITY.includes(edge.selected_transport) &&
    Number.isSafeInteger(edge.selected_route) && edge.selected_route > 0, 'mock_edge_not_ready');
  return edge;
}

/** Cloud observations are from loopback mocks or explicitly configured Postman mock endpoints.
 * No actual cloud identity, capacity, owner approval, invoice, or production authorization is asserted. */
function cloudState(observation, provider, now, runId) {
  check(observation?.schema === 'skygrid.mock-cloud-observation.v1' && observation.mode === 'mock_only' &&
    observation.provider === provider && observation.region === PROVIDERS[provider] &&
    observation.run_id === runId && CLOUD_STATES.has(observation.status), 'mock_provider_unverified');
  const observed = date(observation.observed_at);
  check(Number.isFinite(observed) && observed <= now && now-observed <= 300000, 'mock_provider_stale');
  return observation;
}

export function planEmergencyMockFailover({runtimePolicy, runId, edgeReceipt, clouds, now=Date.now()}={}, {handoffKey}={}) {
  const report = {
    schema:'skygrid.autodrill-emergency-mock-plan.v1', service:'SKYGRID Emergency Data On-Ramp',
    mode:'mock_only', sentinel:'fail_closed', run_id: MOCK_ID.test(runId ?? '') ? runId : null,
    status:'HOLD', reason:'evidence_unverified', selected:null, pnpk_mock_receipt:null,
    cloud_baseline:{aws:'unknown',azure:'unknown'},
    costs:{upfront_capacity_cost_usd:0,billed_cents:'0',realized_revenue_cents:'0',billable:false},
    execution:{production_failover_allowed:false, network_switching_allowed:false, provisioning_allowed:false,
      device_activation_allowed:false, payment_execution_allowed:false, wallet_signing_allowed:false, real_lease_activation_allowed:false}
  };
  try {
    validateEmergencyMockPolicy(runtimePolicy);
    check(Number.isFinite(now) && typeof runId === 'string' && MOCK_ID.test(runId), 'mock_run_invalid');
    const edge = verifyEdge(edgeReceipt,handoffKey,runId,now);
    const primary = cloudState(clouds?.aws,'aws',now,runId);
    report.cloud_baseline.aws=primary.status;
    check(primary.status !== 'unknown', 'primary_provider_unverified');
    // Never mistake absent consent or capacity for an active agreement. Try the next verified provider.
    let standby = null;
    if (clouds?.azure) standby = cloudState(clouds.azure,'azure',now,runId);
    if (standby) report.cloud_baseline.azure=standby.status;
    for (const cloud of [primary,standby]) {
      if (!cloud || cloud.status !== 'healthy') continue;
      const offer = cloud.offer;
      if (!offer || offer.mode !== 'mock_only' || !MOCK_ID.test(offer.offer_id) ||
        offer.owner_agreement !== 'synthetic_owner_accepted' || offer.available !== true ||
        offer.provider !== cloud.provider || offer.region !== cloud.region ||
        offer.commercial_model !== 'shared_capacity_revenue_share' ||
        offer.upfront_capacity_cost_usd !== 0 || offer.skygrid_fee_bps !== 350 ||
        offer.capacity_owner_share_bps !== 9650 || !Number.isSafeInteger(offer.time_tier_hours) ||
        !Number.isFinite(offer.health_score) || !Number.isFinite(offer.latency_ms) ||
        !Number.isSafeInteger(offer.cpu_threads) || offer.cpu_threads <= 0) continue;
      const binding = {
        schema:'skygrid.pnpk.mock-emergency-route.v1', mode:'mock_only', run_id:runId,
        edge_report_hash:edge.edge_report_hash, edge_attestation_hash:hash(edgeReceipt),
        mock_cloud_observation_hash:hash(cloud), mock_offer_hash:hash(offer),
        transport:edge.selected_transport, route_index:edge.selected_route, provider:cloud.provider,
        region:cloud.region, offer_id:offer.offer_id, workload:edge.workload,
        expires_at:edge.expires_at, decision:'MOCK_ROUTE_APPROVED', production_authority:false, billable:false,
        terms:{upfront_capacity_cost_usd:0,skygrid_fee_bps:350,capacity_owner_share_bps:9650,
          settlement_basis:'verified_operating_revenue', invoice_required:true, revenue_event_receipt_required:true}
      };
      const mockHash = hash(binding);
      // Exercise the existing planner on synthetic fixtures only; do not export this
      // internal ROUTE_APPROVED candidate or pass it into paid-use/billing/activation paths.
      const plan = planRegionalLeaseFabric({ candidates:[{
        region:cloud.region,provider:cloud.provider,offer_id:offer.offer_id,resource_class:'compute',
        commercial_model:offer.commercial_model,time_tier_hours:offer.time_tier_hours,
        upfront_capacity_cost_usd:offer.upfront_capacity_cost_usd,skygrid_fee_bps:offer.skygrid_fee_bps,
        capacity_owner_share_bps:offer.capacity_owner_share_bps, latency_ms:offer.latency_ms,
        health_score:offer.health_score,cpu_threads:offer.cpu_threads,
        pnpk_preflight_decision:'ROUTE_APPROVED',pnpk_receipt_hash:mockHash,
        owner_agreement_status:'owner_accepted_pending_operator',activation_grant_present:false
      }],generatedAt:new Date(now).toISOString() });
      if (!plan.selected.length || plan.selected[0].activation_eligible) continue;
      report.status='MOCK_ROUTE_READY';
      report.reason='synthetic_reservation_envelope_only';
      report.selected={transport:edge.selected_transport,provider:cloud.provider,region:cloud.region,
        mock_offer_id:offer.offer_id,route_index:edge.selected_route,mock_lease_envelope_hash:plan.plan_hash};
      report.pnpk_mock_receipt={...binding,receipt_hash:mockHash};
      break;
    }
    if (report.status==='HOLD') report.reason='no_verified_mock_provider_capacity';
  } catch (err) {
    // Never expose raw input, crypto key material or stack traces.
    const allowed = new Set(['runtime_policy_required','runtime_guardrails_required','mock_lane_required','transport_policy_mismatch',
      'mock_boundary_required','commercial_terms_mismatch','mock_run_invalid','mock_edge_signature_required','mock_edge_encoding_invalid',
      'mock_edge_signature_invalid','mock_edge_binding_invalid','mock_edge_expired','mock_edge_not_ready',
      'mock_provider_unverified','mock_provider_stale','primary_provider_unverified']);
    report.reason=allowed.has(err.message)?err.message:'mock_evidence_invalid';
  }
  return {...report,report_hash:hash(report)};
}
