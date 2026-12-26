import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, ordered(value[k])]),
    );
  }
  return value;
}
export const digest = (value) =>
  createHash('sha256')
    .update(JSON.stringify(ordered(value)))
    .digest('hex');
export const barriers = Object.freeze({
  allowedToExecute: false,
  deviceActivation: false,
  productionFailover: false,
  paymentExecution: false,
  walletSigning: false,
  billing: false,
  provisioning: false,
  networkSwitching: false,
  tokenIssuance: false,
  externalInference: false,
});
const system = 'SKYGRID Emergency Data On-Ramp';

// Local checksums bind the full packet, including the execution boundary. They
// do not authenticate the person who provided the inventory or grant consent.
export function packet(proof, created = new Date().toISOString()) {
  if (
    ![
      'capacity-plan',
      'owner-draft',
      'pilot-summary',
      'budget-preview',
      'analytics-translation',
    ].includes(proof?.kind) ||
    new Date(created).toISOString() !== created
  )
    throw new Error('invalid evidence');
  const payload = { kind: proof.kind, proof_sha256: digest(proof) };
  const envelope = {
    format: 'aura.pnpk',
    version: '0.1.0',
    pnpk_version: '0.1',
    packet_type: 'sentinel_preflight',
    name: 'SKYGRID capacity pilot',
    service: system,
    system,
    mode: 'local',
    purpose: 'Review capacity, failover and resource estimates without activating a lease.',
    created_by: 'Aura-Core capacity pilot',
    created_at: created,
    signed: false,
    execution_authority: 'none',
    raw_shell_execution: false,
    wallet_mode: 'read-only',
    openai_required: false,
    permitted_actions: ['read_evidence', 'verify_receipt'],
    blocked_actions: [
      'raw_shell',
      'push',
      'deploy',
      'wallet_sign',
      'wallet_send',
      'secret_print',
      'device_activation',
      'production_failover',
      'payment_execution',
      'token_mint',
      'network_switching',
    ],
    inputs: ['Redacted local evidence'],
    expected_outputs: ['Operator review only'],
    proof_files: [],
    checkpoint_recommendation:
      'Check fresh consent, capacity and independent authorization before any live use.',
    source: { origin: 'local capacity pilot', captured_utc: created },
    audit: { created_utc: created, review_status: 'unreviewed' },
    payload_type: 'redacted-evidence',
    classification: 'internal',
    redaction_status: 'redacted',
    postman: {},
    kafka: {},
    auto_drill: { enabled: false, mode: 'verify-only' },
    protection: { contains_secrets: false, hash_algorithm: 'SHA-256', payload_sha256: digest(payload) },
    payload,
    proof_reference: '#/proof',
    proof,
    barriers,
    sentinel: {
      decision: 'blocked',
      reason: 'Planning only. This packet grants no authority to execute.',
    },
    execution: {
      executable: false,
      payments_executed: false,
      devices_activated: false,
      private_data_moved: false,
      production_failover_triggered: false,
    },
  };
  return { ...envelope, sha256: digest(envelope) };
}
export function verify(evidence) {
  try {
    return isDeepStrictEqual(evidence, packet(evidence.proof, evidence.created_at));
  } catch {
    return false;
  }
}
