import { existsSync, readFileSync } from 'node:fs';
import { digest, packet } from './evidence.mjs';

// A standalone release includes the same planning module already in Aura-Core.
const bundled = new URL('../vendor/autodrill-regional-lease-fabric.mjs', import.meta.url);
const { planRegionalLeaseFabric } = await import(
  existsSync(bundled)
    ? bundled
    : new URL('../../../lib/autodrill-regional-lease-fabric.mjs', import.meta.url)
);
const spec = JSON.parse(readFileSync(new URL('../openapi.json', import.meta.url), 'utf8'));
const { tiers, addons } = spec.components.schemas.Catalog.example;
const base = { threads: 2, ramMiB: 2048, storageGB: 25, gpus: 0 };
const measurements = ['threads', 'ramMiB', 'storageGB', 'gpus'];
const validInt = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;
const idPattern = /^mock-[a-z0-9-]{1,48}$/;
const hour = 3600000;
const stale = 300000;

// Keep half of free disk space, plus an absolute floor on remaining space.
// Never infer an accelerator from CPU type or use aggregate VRAM as free VRAM.
export function ceilings(hardware) {
  const limits = {
    cpu: 4096,
    totalMiB: 16777216,
    freeMiB: 16777216,
    freeGB: 10000000,
    freeGpuMiB: 16777216,
  };
  if (
    !hardware ||
    Object.keys(limits).some((k) => !validInt(hardware[k], limits[k])) ||
    hardware.freeMiB > hardware.totalMiB ||
    typeof hardware.systemDisk !== 'boolean'
  )
    throw new Error('invalid inventory');
  return {
    threads: Math.floor(hardware.cpu / 2),
    ramMiB: Math.floor(Math.min(hardware.totalMiB / 4, hardware.freeMiB / 2)),
    storageGB: Math.max(
      0,
      Math.floor(Math.min(hardware.freeGB / 2, hardware.freeGB - (hardware.systemDisk ? 100 : 25))),
    ),
    gpus: hardware.freeGpuMiB >= 4096 ? 1 : 0,
  };
}
export function fixtures(at = Date.now()) {
  const raw = [
    ['device-01', 'west', 'edge-a', 8, 16384, 8192, 180, 0, 98, 24, true],
    ['server-01', 'east', 'site-b', 32, 131072, 65536, 900, 12288, 100, 30, true],
    ['server-02', 'central', 'site-c', 16, 65536, 32768, 600, 8192, 97, 50, true],
    ['device-02', 'west', 'edge-d', 8, 16384, 8192, 180, 0, 99, 15, false],
  ];
  return raw.map(
    ([name, region, domain, cpu, totalMiB, freeMiB, freeGB, freeGpuMiB, health, latency, consent]) => {
      const kind = name.split('-')[0];
      const limits = ceilings({
        cpu,
        totalMiB,
        freeMiB,
        freeGB,
        freeGpuMiB,
        systemDisk: kind === 'device',
      });
      return {
        id: 'mock-' + name,
        kind,
        region: 'mock-' + region,
        domain: 'mock-' + domain,
        limits,
        consent,
        idle: true,
        health,
        latency,
        observedAt: at,
        expiresAt: at + 24 * hour,
        stopped: false,
      };
    },
  );
}
export function catalog() {
  return {
    nodes: fixtures().map(({ id, kind, region, domain, limits, consent, idle }) => ({
      id,
      kind,
      region,
      domain,
      limits,
      consent,
      idle,
    })),
    tiers: [...tiers],
    addons: structuredClone(addons),
  };
}
function validate(input) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).sort().join() !== 'addons,hours,primary,revenueCents,scenario' ||
    typeof input.primary !== 'string' ||
    !idPattern.test(input.primary) ||
    !tiers.includes(input.hours) ||
    !['healthy', 'down', 'unknown', 'degraded', 'all_down'].includes(input.scenario) ||
    !validInt(input.revenueCents, 100000000) ||
    !Array.isArray(input.addons) ||
    input.addons.length > addons.length ||
    new Set(input.addons).size !== input.addons.length ||
    input.addons.some((key) => !addons.some((opt) => opt.id === key))
  )
    throw new Error('invalid request');
}
export function requestedFor(ids) {
  const request = { ...base };
  for (const key of ids) {
    const extra = addons.find((item) => item.id === key);
    for (const k of measurements) request[k] += extra[k];
  }
  return request;
}
function reject(node, primary, req, requested, at) {
  const isPrimary = node.id === primary.id;
  if (!Number.isSafeInteger(node.observedAt) || node.observedAt > at || at - node.observedAt > stale)
    return 'stale_observation';
  if (isPrimary && req.scenario === 'unknown') return 'primary_unknown';
  if (node.consent !== true) return 'consent_revoked';
  if (node.stopped !== false) return 'owner_stop';
  if (!Number.isSafeInteger(node.expiresAt) || node.expiresAt < at + req.hours * hour)
    return 'window_too_short';
  if (!isPrimary && (node.region === primary.region || node.domain === primary.domain))
    return 'shared_failure_domain';
  if (req.scenario === 'all_down' || (isPrimary && req.scenario === 'down'))
    return isPrimary ? 'primary_down' : 'standby_down';
  if (isPrimary && req.scenario === 'degraded') return 'primary_degraded';
  if (node.idle !== true) return 'owner_busy';
  if (!validInt(node.health, 100) || !validInt(node.latency, 60000)) return 'invalid_observation';
  if (node.health < 95 || node.latency > 250) return 'outside_health_limits';
  if (measurements.some((k) => !validInt(node.limits?.[k], 16777216) || node.limits[k] < requested[k]))
    return 'insufficient_capacity';
  return null;
}
// Only synthetic observations enter this planner. The HTTP surface never
// accepts client-provided inventory, signed grants, URLs or route decisions.
export function plan(input, { at = Date.now(), pool = fixtures(at) } = {}) {
  validate(input);
  const primary = pool.find((n) => n.id === input.primary);
  if (
    !primary ||
    pool.length > 12 ||
    new Set(pool.map((n) => n.id)).size !== pool.length ||
    !pool.every((n) =>
      [n.id, n.region, n.domain].every((x) => typeof x === 'string' && idPattern.test(x)),
    )
  )
    throw new Error('invalid fixture pool');
  const requested = requestedFor(input.addons);
  const start = new Date(at).toISOString(),
    end = new Date(at + input.hours * hour).toISOString();
  const excluded = [],
    candidates = [];
  const requestHash = digest({ input, requested, start, end });
  for (const node of pool) {
    const reason = reject(node, primary, input, requested, at);
    if (reason) {
      excluded.push({ id: node.id, reason });
      continue;
    }
    // Internal synthetic ranking adapter only. No runtime approvals are issued.
    candidates.push({
      offer_id: node.id,
      region: node.region,
      provider: node.kind,
      resource_class: requested.gpus ? 'gpu' : 'compute',
      time_tier_hours: input.hours,
      cpu_threads: node.limits.threads,
      memory_mb: node.limits.ramMiB,
      storage_gb: node.limits.storageGB,
      gpu_count: node.limits.gpus,
      latency_ms: node.latency,
      health_score: node.health,
      owner_agreement_status: 'owner_accepted_pending_operator',
      activation_grant_present: false,
      pnpk_preflight_decision: 'ROUTE_APPROVED',
      pnpk_receipt_hash: 'sha256:' + digest({ mode: 'mock_only', node, requestHash }),
    });
  }
  const ranking = planRegionalLeaseFabric({ candidates, generatedAt: start });
  if (ranking.selected.some((n) => n.activation_eligible)) throw new Error('unexpected activation');
  const choices = ranking.selected.map((c) => pool.find((n) => n.id === c.offer_id));
  const cause = excluded.find((n) => n.id === primary.id)?.reason;
  const uncertain = ['primary_unknown', 'stale_observation', 'invalid_observation'].includes(cause);
  const alternative = choices.find((n) => n.id !== primary.id);
  const best = uncertain ? null : (choices.find((n) => n.id === primary.id) ?? alternative ?? null);
  const backup = best
    ? choices.find((n) => n.id !== best.id && n.domain !== best.domain && n.region !== best.region)
    : null;
  const status = !best ? 'HOLD' : best.id === primary.id ? 'PRIMARY' : 'BACKUP';
  const reason = uncertain ? cause : !best ? 'no_qualified_capacity' : (cause ?? 'primary_ready');
  const grossCents = input.revenueCents;
  const skygridCents = Math.floor((grossCents * 350) / 10000);
  const quote = { grossCents, skygridCents, ownerCents: grossCents - skygridCents, billedCents: 0 };
  const result = {
    status,
    selected: best?.id ?? null,
    standby: backup?.id ?? null,
    reason,
    requested,
    excluded,
    quote,
    allowedToExecute: false,
  };
  const proof = {
    kind: 'capacity-plan',
    mode: 'mock_only',
    request: structuredClone(input),
    requestHash,
    window: { start, end },
    inventoryHash: digest(pool),
    regionalPlanHash: ranking.plan_hash,
    selectedOfferHash: best ? digest({ node: best, requestHash }) : null,
    standbyOfferHash: backup ? digest({ node: backup, requestHash }) : null,
    terms: ranking.commercial_terms,
    upfrontRentCents: 0,
    recognizedRevenueCents: 0,
    forecastOnly: true,
    simulatedUnits: {
      threadHours: requested.threads * input.hours,
      memoryMiBHours: requested.ramMiB * input.hours,
      storageGBHours: requested.storageGB * input.hours,
      gpuHours: requested.gpus * input.hours,
    },
    ...result,
  };
  return { ...result, receipt: packet(proof, start) };
}
