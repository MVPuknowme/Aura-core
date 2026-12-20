// Dedicated, advisory-only lane. This never invokes the route/lease decision engine.
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

export const source = 'skygrid-network-integrity';
export const type = 'network.integrity.v1';
export const endpoint = '/api/agent/signals';
export const sha256 = data => createHash('sha256').update(data).digest('hex');
const rules = {
  path: endpoint, mode: 'advisory_only', default_reporting: false,
  scope: 'health_status_only', require_explicit_consent: true,
  max_consent_seconds: 900, max_sample_age_seconds: 60,
  raw_identifiers: false, content_capture: false, execution_authority: 'none'
};

export function validateMonitorPolicy(policy) {
  const access = policy?.access_transparency;
  const control = policy?.aura_core_ai_switch;
  const forbidden = ['payment_execution', 'device_activation', 'production_failover', 'private_data_movement'];
  if (policy?.pnpk_profile !== 'runtime-policy' || policy.pnpk_version !== '1.3.0' ||
      policy.service !== 'SKYGRID Emergency Data On-Ramp' ||
      policy.mode !== 'controlled_pilot' || policy.sentinel !== 'fail_closed' ||
      !isDeepStrictEqual(policy.network_integrity_monitor, rules) ||
      !Array.isArray(control?.blocked_actions) || !Array.isArray(control?.allowed_actions) ||
      !forbidden.every(k => policy.runtime_policy?.[k] === false) ||
      ![...forbidden, 'rf_control', 'os_level_network_switching'].every(k =>
        control?.blocked_actions?.includes(k) && !control.allowed_actions?.includes(k)) ||
      access?.enabled !== true || access.instrumented_boundary_only !== true ||
      access.content_capture_default !== false || access.interception_execution_allowed !== false) {
    throw Error('monitor_policy_hold');
  }
}

export function loadMonitorPolicy() {
  const raw = readFileSync(new URL('../bridge/skygrid-emergency-onramp.pnpk', import.meta.url));
  const policy = JSON.parse(raw);
  validateMonitorPolicy(policy);
  // Cross-platform Git checkouts may vary only in line endings.
  return sha256(raw.toString('utf8').replaceAll('\r\n', '\n'));
}

export const isBleSignal = body => body.mode === 'ios_ble';
// Reserve the mode even when both envelope identifiers are malformed.
export const isMonitor = body => isBleSignal(body) || body.source === source || body.type === type;
const shape = ['source','type','status','mode','at','receiptId','policyDigest','consentFrom','consentUntil'].sort();
const isIso = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

export function validateSignal(body, policyDigest, now = Date.now()) {
  if (!body || !isDeepStrictEqual(Object.keys(body).sort(), shape) ||
      body.source !== source || body.type !== type ||
      !digest(body.receiptId) || !digest(policyDigest) || body.policyDigest !== policyDigest ||
      ![body.at, body.consentFrom, body.consentUntil].every(isIso)) return false;
  const [sample, start, end] = [body.at, body.consentFrom, body.consentUntil].map(Date.parse);
  if (isBleSignal(body)) {
    // One current, user-confirmed link observation. No ongoing monitoring grant.
    return body.status === 'OK' && start === sample && end - start === 30_000 &&
      sample <= now && now < end;
  }
  if (!['demo', 'windows'].includes(body.mode) || !['OK','DEGRADED','UNKNOWN'].includes(body.status)) return false;
  return start <= sample && sample <= now && now - sample <= rules.max_sample_age_seconds * 1000 &&
    now < end && end - start <= rules.max_consent_seconds * 1000;
}

function dedicatedKey(key, other, env) {
  if (!digest(key) || key === other ||
      key === env.SKYGRID_INGEST_SECRET || key === env.SKYGRID_PROOF_SECRET) return '';
  return key;
}

export const monitorKey = env => dedicatedKey(env.SKYGRID_MONITOR_SECRET, env.SKYGRID_BLE_SECRET, env);
export const bleKey = env => dedicatedKey(env.SKYGRID_BLE_SECRET, env.SKYGRID_MONITOR_SECRET, env);

export function acknowledgement(body, rawBody, nonce, key) {
  const decision = body.mode === 'demo' ? 'TRAINING_ONLY'
    : body.status === 'DEGRADED' ? 'REVIEW_CONNECTIVITY'
    : body.status === 'UNKNOWN' ? 'HOLD' : 'OBSERVE';
  const receipt = { accepted: true, advisoryOnly: true, execution: false, stored: false,
    decision, receiptId: body.receiptId, payloadSha256: sha256(rawBody) };
  return { ...receipt, mac: createHmac('sha256', key)
    .update('network-integrity.ack.' + nonce + '.' + JSON.stringify(receipt)).digest('hex') };
}
