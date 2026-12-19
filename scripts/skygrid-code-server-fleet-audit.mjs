/** Read-only health probe for explicitly registered SKYGRID code-server hosts.
 * Does not authenticate to editor sessions, follow redirects, or wake standby by default.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const SLOT_IDS = ['01', '02', '03', '04', '05'];
const schema = 'skygrid.code-server-fleet.v1';
const digest = value => 'sha256:' + createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function validateFleet(config) {
  if (config?.schema !== schema || !Array.isArray(config.slots)) throw Error('invalid_fleet_schema');
  if (config.slots.length !== 5 || config.slots.some((s, i) => s.id !== SLOT_IDS[i])) {
    throw Error('fleet_slots_must_be_01_to_05');
  }
  if (!Number.isInteger(config.sample_count) || config.sample_count < 1 || config.sample_count > 10 ||
      !Number.isInteger(config.timeout_ms) || config.timeout_ms < 500 || config.timeout_ms > 30000 ||
      !Number.isInteger(config.latency_warn_ms) || config.latency_warn_ms < 1) {
    throw Error('invalid_fleet_probe_limits');
  }
  for (const slot of config.slots) {
    if (!['active', 'standby', 'unverified'].includes(slot.mode)) throw Error('invalid_slot_mode');
    if (slot.url === null) {
      if (slot.mode !== 'unverified') throw Error('active_slot_missing_url');
      continue;
    }
    if (slot.mode === 'unverified') throw Error('unverified_slot_cannot_have_url');
    const u = new URL(slot.url);
    if (u.protocol !== 'https:' || u.username || u.password || u.port || u.pathname !== '/' ||
        u.search || u.hash || !/^skygrid-code-server-0[1-5]-production\.up\.railway\.app$/.test(u.hostname) ||
        u.hostname !== 'skygrid-code-server-' + slot.id + '-production.up.railway.app') {
      throw Error('unapproved_editor_target');
    }
  }
  return config;
}

function p95(numbers) {
  if (!numbers.length) return null;
  const sorted = [...numbers].sort((a, b) => a - b);
  return Math.round(sorted[Math.ceil(0.95 * sorted.length) - 1]);
}

export async function auditFleet(config, { probeStandby = false, fetchImpl = fetch,
  nowMs = () => performance.now(), observedAt = () => new Date().toISOString() } = {}) {
  validateFleet(config);
  const results = [];
  for (const slot of config.slots) {
    const item = { id: slot.id, mode: slot.mode, url: slot.url };
    if (slot.url === null) { results.push({ ...item, status: 'UNVERIFIED' }); continue; }
    if (slot.mode === 'standby' && !probeStandby) {
      results.push({ ...item, status: 'SKIPPED_STANDBY' }); continue;
    }
    const samples = [];
    for (let i = 0; i < config.sample_count; i++) {
      const started = nowMs();
      try {
        const response = await fetchImpl(slot.url + '/healthz', {
          method: 'GET', redirect: 'manual', cache: 'no-store',
          signal: AbortSignal.timeout(config.timeout_ms)
        });
        samples.push({ http_status: response.status, latency_ms: Math.round(Math.max(0, nowMs() - started)) });
        // Don't read or log bodies, cookies, credentials, or editor content.
      } catch (error) {
        samples.push({ http_status: null, latency_ms: null, error: error?.name === 'TimeoutError' ? 'timeout' : 'connection_failed' });
      }
    }
    const latency = p95(samples.map(s => s.latency_ms).filter(v => v !== null));
    const ok = samples.every(s => s.http_status === 200);
    results.push({ ...item, status: !ok ? 'FAIL_CLOSED' : latency > config.latency_warn_ms ? 'DEGRADED' : 'HEALTHY',
      sample_count: samples.length, p95_latency_ms: latency, samples });
  }
  const audit = { schema, observed_at: observedAt(), probe_type: 'unauthenticated_read_only_healthz',
    results, decision: results.some(s => s.status === 'FAIL_CLOSED') ? 'FAIL_CLOSED' :
      results.every(s => s.status === 'HEALTHY') ? 'FLEET_PASS' : 'FLEET_PARTIAL_UNVERIFIED' };
  return { ...audit, receipt_hash: digest(audit) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.some(a => a !== '--probe-standby')) {
    console.error('Usage: node scripts/skygrid-code-server-fleet-audit.mjs [--probe-standby]');
    process.exitCode = 2;
  } else {
    const config = JSON.parse(await readFile(new URL('../config/skygrid-code-server-fleet.json', import.meta.url), 'utf8'));
    const receipt = await auditFleet(config, { probeStandby: args.includes('--probe-standby') });
    console.log(JSON.stringify(receipt, null, 2));
    if (receipt.decision === 'FAIL_CLOSED') process.exitCode = 1;
  }
}
