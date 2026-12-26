/** Read-only health probe for explicitly registered SKYGRID code-server hosts.
 * A live probe can wake any selected host. Use --inventory-only to avoid network I/O.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const SLOT_IDS = ['01', '02', '03', '04', '05'];
const schema = 'skygrid.code-server-fleet.v1';
const digest = value => 'sha256:' + createHash('sha256').update(JSON.stringify(value)).digest('hex');
const responseLimit = config => config.response_limit_bytes ?? 4096;

export function validateFleet(config) {
  if (config?.schema !== schema || !Array.isArray(config.slots)) throw Error('invalid_fleet_schema');
  if (config.slots.length !== 5 || config.slots.some((s, i) => s?.id !== SLOT_IDS[i])) {
    throw Error('fleet_slots_must_be_01_to_05');
  }
  if (!Number.isInteger(config.sample_count) || config.sample_count < 1 || config.sample_count > 10 ||
      !Number.isInteger(config.timeout_ms) || config.timeout_ms < 500 || config.timeout_ms > 30000 ||
      !Number.isInteger(config.latency_warn_ms) || config.latency_warn_ms < 1 ||
      !Number.isInteger(responseLimit(config)) || responseLimit(config) < 128 || responseLimit(config) > 16384) {
    throw Error('invalid_fleet_probe_limits');
  }
  for (const slot of config.slots) {
    if (!['active', 'standby', 'unverified'].includes(slot.mode)) throw Error('invalid_slot_mode');
    if (slot.url === null) {
      if (slot.mode !== 'unverified') throw Error('active_slot_missing_url');
      continue;
    }
    if (slot.mode === 'unverified') throw Error('unverified_slot_cannot_have_url');
    let u;
    try { u = new URL(slot.url); } catch { throw Error('unapproved_editor_target'); }
    if (typeof slot.url !== 'string' || u.protocol !== 'https:' || u.username || u.password || u.port ||
        u.pathname !== '/' || u.search || u.hash ||
        u.hostname !== 'skygrid-code-server-' + slot.id + '-production.up.railway.app' ||
        ![u.origin, u.origin + '/'].includes(slot.url)) {
      throw Error('unapproved_editor_target');
    }
  }
  return config;
}

async function probeHealth(url, config, fetchImpl, nowMs) {
  const started = nowMs();
  const controller = new AbortController();
  let response, reader, timeout, failure, timedOut = false;
  const rejectHealth = code => { failure = code; throw Error(code); };
  const deadline = new Promise((_, reject) => {
    timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(Error('timeout'));
    }, config.timeout_ms);
  });
  const request = (async () => {
    response = await fetchImpl(url, {
      method: 'GET', redirect: 'manual', cache: 'no-store', signal: controller.signal,
      headers: { Accept: 'application/json' }
    });
    if (controller.signal.aborted) {
      void response.body?.cancel().catch(() => {});
      rejectHealth('timeout');
    }
    if (response.status !== 200) rejectHealth('unexpected_http_status');
    if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      rejectHealth('unexpected_content_type');
    }
    if (!response.body) rejectHealth('invalid_health_payload');
    reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > responseLimit(config)) rejectHealth('response_too_large');
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    let health;
    try { health = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { rejectHealth('invalid_health_payload'); }
    // code-server's heartbeat may expire while an otherwise reachable editor is idle.
    if (!health || !['alive', 'expired'].includes(health.status) ||
        !Number.isFinite(health.lastHeartbeat) || health.lastHeartbeat < 0) {
      rejectHealth('invalid_health_payload');
    }
    return { health_status: health.status };
  })();
  try {
    const health = await Promise.race([request, deadline]);
    return { http_status: response.status, duration_ms: Math.round(Math.max(0, nowMs() - started)), ...health };
  } catch {
    return { http_status: response?.status ?? null,
      duration_ms: Math.round(Math.max(0, nowMs() - started)),
      error: timedOut ? 'timeout' : failure ?? 'connection_failed' };
  } finally {
    clearTimeout(timeout);
    controller.abort();
    // Cancel unread bodies on errors/timeouts; do not log their contents or headers.
    if (reader) {
      void reader.cancel().catch(() => {}).finally(() => {
        try { reader.releaseLock(); } catch { /* A pending read is already being canceled. */ }
      });
    } else if (response?.body) {
      void response.body.cancel().catch(() => {});
    }
  }
}

export async function auditFleet(config, { inventoryOnly = false, probeStandby = false, fetchImpl = fetch,
  nowMs = () => performance.now(), observedAt = () => new Date().toISOString() } = {}) {
  validateFleet(config);
  if (typeof inventoryOnly !== 'boolean' || (inventoryOnly && probeStandby)) {
    throw Error('invalid_inventory_mode');
  }
  const results = [];
  for (const slot of config.slots) {
    const item = { id: slot.id, mode: slot.mode, url: slot.url };
    if (slot.url === null) { results.push({ ...item, status: 'UNVERIFIED' }); continue; }
    if (inventoryOnly) {
      results.push({ ...item, status: 'NOT_PROBED' }); continue;
    }
    if (slot.mode === 'standby' && !probeStandby) {
      results.push({ ...item, status: 'SKIPPED_STANDBY' }); continue;
    }
    const samples = [];
    const target = new URL('/healthz', slot.url).href;
    for (let i = 0; i < config.sample_count; i++) {
      samples.push(await probeHealth(target, config, fetchImpl, nowMs));
    }
    const maxDuration = Math.max(...samples.map(s => s.duration_ms));
    const ok = samples.every(s => !s.error);
    results.push({ ...item,
      status: !ok ? 'FAIL_CLOSED' : maxDuration > config.latency_warn_ms ? 'DEGRADED' : 'HEALTHY',
      sample_count: samples.length, max_duration_ms: maxDuration, samples });
  }
  const audit = { schema, observed_at: observedAt(),
    probe_type: inventoryOnly ? 'offline_inventory' : 'unauthenticated_read_only_healthz',
    config_hash: digest(config),
    coverage: { total: results.length, registered: results.filter(s => s.url !== null).length,
      probed: results.filter(s => s.samples).length },
    results, decision: inventoryOnly ? 'INVENTORY_ONLY' :
      results.some(s => s.status === 'FAIL_CLOSED') ? 'FAIL_CLOSED' :
      results.some(s => s.status === 'DEGRADED') ? 'FLEET_DEGRADED' :
      results.every(s => s.status === 'HEALTHY') ? 'FLEET_PASS' : 'FLEET_PARTIAL_UNVERIFIED' };
  return { ...audit, receipt_hash: digest(audit) };
}

export function exitCodeForReceipt(receipt, { allowPartial = false } = {}) {
  return receipt.decision === 'FLEET_PASS' ||
    (allowPartial && receipt.decision === 'FLEET_PARTIAL_UNVERIFIED') ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const inventoryOnly = args.includes('--inventory-only');
  if (inventoryOnly ? args.length !== 1 : args.some(a => !['--probe-standby', '--allow-partial'].includes(a))) {
    console.error('Usage: node scripts/skygrid-code-server-fleet-audit.mjs --inventory-only | [--probe-standby] [--allow-partial]');
    process.exitCode = 2;
  } else {
    try {
      const config = JSON.parse(await readFile(new URL('../config/skygrid-code-server-fleet.json', import.meta.url), 'utf8'));
      const receipt = await auditFleet(config, { inventoryOnly, probeStandby: args.includes('--probe-standby') });
      console.log(JSON.stringify(receipt, null, 2));
      process.exitCode = exitCodeForReceipt(receipt, { allowPartial: args.includes('--allow-partial') });
    } catch {
      console.error('Fleet audit configuration is invalid; no health approval was issued.');
      process.exitCode = 2;
    }
  }
}

