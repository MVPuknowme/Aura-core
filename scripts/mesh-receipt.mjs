import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

// SHA-256 covers UTF-8 compact JSON of every field except the top-level sha256.
// Recursively sort object keys using JS string order and preserve array order.
// The digest detects accidental changes. Anyone can recompute an unsigned hash.
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}

const events = new Set(['HOLD', 'SELECT', 'REMAP', 'LINK_LOST', 'CHECK', 'STOP']);
const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
const service = 'SKYGRID Emergency Data On-Ramp';

// The caller supplies only redacted observations, with ordinal peer labels.
export function makeReceipt(proof, timestamp = Date.now()) {
  if (!events.has(proof?.event) || !Number.isSafeInteger(proof.tick) || proof.tick < 0 ||
      !(proof.selected_peer === null || (typeof proof.selected_peer === 'string' && /^peer-[1-8]$/.test(proof.selected_peer)))) {
    throw new Error('Invalid mesh observation.');
  }
  const time = new Date(timestamp).toISOString();
  const evidence = JSON.parse(JSON.stringify(proof));
  const payload = { event: evidence.event, proof_sha256: digest(evidence),
    selected_peer: evidence.selected_peer, tick: evidence.tick };
  const packet = {
    format: 'aura.pnpk', version: '0.1.0', pnpk_version: '0.1', packet_type: 'route_health_proof',
    service, system: service, name: 'SKYGRID mesh reliability',
    purpose: 'Record a local application link check. No authority to switch networks or forward traffic.',
    created_by: 'SKYGRID Wi-Fi', created_at: time, mode: 'local',
    source: { origin: 'SKYGRID Wi-Fi', captured_utc: time },
    audit: { created_utc: time, created_by: 'SKYGRID Wi-Fi', review_status: 'unreviewed' },
    payload_type: 'redacted-evidence', classification: 'internal', redaction_status: 'redacted',
    postman: {}, kafka: {}, auto_drill: { enabled: false, mode: 'verify-only' },
    protection: { contains_secrets: false, hash_algorithm: 'SHA-256', payload_sha256: digest(payload) },
    payload,
    openai_required: false, raw_shell_execution: false, wallet_mode: 'read-only',
    signed: false, execution_authority: 'none',
    permitted_actions: ['read_evidence', 'verify_receipt'],
    blocked_actions: ['raw_shell', 'push', 'deploy', 'wallet_sign', 'wallet_send', 'secret_print',
      'device_activation', 'production_failover', 'network_switching'],
    inputs: ['Local mesh observations'], expected_outputs: ['Local route health evidence'],
    proof_files: [], proof_reference: '#/proof', proof: evidence,
    checkpoint_recommendation: 'Recheck the current peer and network before relying on a local observation.',
    sentinel: { decision: 'blocked', reason: 'Evidence only. Production routing is disabled.' },
    execution: { executable: false, payments_executed: false, devices_activated: false,
      private_data_moved: false, production_failover_triggered: false }
  };
  return { ...packet, sha256: digest(packet) };
}

// Rebuild the fixed envelope so recomputing a digest cannot enable an action.
export function verifyReceipt(packet) {
  try {
    return isDeepStrictEqual(packet, makeReceipt(packet.proof, packet.created_at));
  } catch {
    return false;
  }
}

function writeAtomic(path, data) {
  const temp = path + '.' + randomUUID() + '.tmp';
  writeFileSync(temp, data, { flag: 'wx', mode: 0o600 });
  try {
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

// One bounded ring per process session, even if links repeatedly flap.
export function createRecorder(directory = join(homedir(), '.skygrid', 'receipts')) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const prefix = join(directory, 'mesh-' + randomUUID() + '.');
  let previous, confirmNext = false, count = 0;
  return proof => {
    const firstCheck = confirmNext && proof.event === 'CHECK' && proof.check_peer === previous;
    if (previous === proof.selected_peer && !firstCheck && proof.event !== 'STOP' && proof.tick % 32 !== 0) return;
    const data = JSON.stringify(makeReceipt(proof), null, 2) + '\n';
    writeAtomic(prefix + String(count % 64).padStart(2, '0') + '.pnpk', data);
    writeAtomic(prefix + 'latest.pnpk', data);
    confirmNext = ['SELECT', 'REMAP'].includes(proof.event);
    previous = proof.selected_peer;
    count++;
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3 || !verifyReceipt(JSON.parse(readFileSync(process.argv[2], 'utf8')))) {
      throw new Error();
    }
    console.log('Valid unsigned SKYGRID mesh receipt. Local structure and checksum verified.');
  } catch {
    console.error('Missing, unreadable or invalid SKYGRID mesh receipt.');
    process.exitCode = 1;
  }
}
