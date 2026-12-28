import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const proofFile = 'artifacts/pnpk/proofs/network-integrity.json';
const packageFile = 'artifacts/pnpk/packages/network-integrity.pnpk';
const serialize = value => JSON.stringify(value, null, 2) + '\n';
const sha256 = text => createHash('sha256').update(text).digest('hex');
const integer = (n, lo, hi) => Number.isSafeInteger(n) && n >= lo && n <= hi;
const counts = ['tcpListeners', 'udpEndpoints', 'bluetoothDevices', 'wifiDirectAdapters', 'dnsServers', 'firewallDrops'];
const flags = ['ssidMatch', 'channelMatch', 'firewallEnabled'];

function requireValid(condition) {
  if (!condition) throw new Error('Invalid network integrity proof');
}

function fields(value, names) {
  requireValid(value && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === names.length && names.every(k => Object.hasOwn(value, k)));
}

function time(value) {
  requireValid(typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value);
  return Date.parse(value);
}

function validate(draft, digest) {
  fields(draft, ['version', 'mode', 'generatedAt', 'intervalSeconds', 'thresholdPct', 'samples']);
  requireValid(typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest) &&
    draft.version === 1 && ['demo', 'windows'].includes(draft.mode) &&
    integer(draft.intervalSeconds, 1, 3600) && integer(draft.thresholdPct, 1, 100) &&
    Array.isArray(draft.samples) && integer(draft.samples.length, 1, 360));
  const end = time(draft.generatedAt);
  let previous = -Infinity;
  for (const s of draft.samples) {
    fields(s, ['at', 'signalPct', 'channel', ...flags, ...counts, 'status', 'alerts']);
    const at = time(s.at);
    requireValid(previous <= at && at <= end &&
      (s.signalPct === null || integer(s.signalPct, 0, 100)) &&
      (s.channel === null || integer(s.channel, 1, 233)) &&
      counts.every(k => s[k] === null || integer(s[k], 0, Number.MAX_SAFE_INTEGER)) &&
      flags.every(k => s[k] === null || typeof s[k] === 'boolean') &&
      ['OK', 'DEGRADED', 'UNKNOWN'].includes(s.status) &&
      Array.isArray(s.alerts) && s.alerts.length <= 64);
    for (const code of s.alerts) requireValid(typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,47}$/.test(code));
    previous = at;
  }
}

// Derive the ID before adding it to the report. Bind the final on-disk bytes
// separately so no digest depends on itself. This is an unsigned local proof.
export function sealReport(draft, policyDigest) {
  validate(draft, policyDigest);
  const receiptId = sha256(JSON.stringify(['skygrid.network-integrity.v1', policyDigest, draft]));
  const report = { ...structuredClone(draft), receiptId };
  const receipt = {
    format: 'aura.pnpk', version: '0.1.0', name: 'SKYGRID Network Integrity Monitor',
    purpose: 'Review a bounded local window of redacted connectivity indicators.',
    created_at: draft.generatedAt, created_by: 'Aura-Core', mode: 'local',
    openai_required: false, raw_shell_execution: false, wallet_mode: 'read-only',
    permitted_actions: ['review_local_summary', 'verify_local_proof'],
    blocked_actions: ['raw_shell', 'push', 'deploy', 'wallet_sign', 'wallet_send', 'secret_print',
      'private_data_movement', 'production_failover', 'device_activation', 'os_level_network_switching'],
    inputs: [draft.mode], expected_outputs: ['redacted_network_summary'],
    proof_files: [proofFile], proof_sha256: sha256(serialize(report)),
    policy_sha256: policyDigest, receipt_id: receiptId, signed: false,
    checkpoint_recommendation: 'Verify against the trusted runtime policy and review unknown readings before use.'
  };
  return { report, receipt };
}

export function verifyReport(report, receipt, policyDigest) {
  try {
    const { receiptId, ...draft } = report;
    const expected = sealReport(draft, policyDigest);
    return receiptId === expected.report.receiptId &&
      sha256(serialize(report)) === expected.receipt.proof_sha256 &&
      isDeepStrictEqual(receipt, expected.receipt);
  } catch {
    return false;
  }
}

async function directory(parent, name) {
  const path = join(parent, name);
  try { await mkdir(path, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  requireValid((await lstat(path)).isDirectory());
  return path;
}

async function replace(path, bytes) {
  const temp = path + '.' + randomUUID() + '.tmp';
  const handle = await open(temp, 'wx', 0o600);
  try {
    try { await handle.writeFile(bytes); }
    finally { await handle.close(); }
    await rename(temp, path);
  } finally {
    await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

// One writer per private root. Publish the package last. A reader overlapping
// a replacement must retry if the report and package no longer match.
export async function persistReport(root, { report, receipt }) {
  requireValid(verifyReport(report, receipt, receipt?.policy_sha256));
  const proofBytes = serialize(report);
  const packageBytes = serialize(receipt);
  await mkdir(root, { recursive: true, mode: 0o700 });
  requireValid((await lstat(root)).isDirectory());
  const pnpk = await directory(await directory(root, 'artifacts'), 'pnpk');
  await directory(pnpk, 'proofs');
  await directory(pnpk, 'packages');
  await replace(join(root, proofFile), proofBytes);
  await replace(join(root, packageFile), packageBytes);
}
