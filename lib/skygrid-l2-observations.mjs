import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { L2_OBSERVER_LIMITS, L2_OBSERVER_PROFILES } from "../config/skygrid-l2-observers.mjs";
import { createL2ReadOnlyRpc, L2RpcError } from "./skygrid-l2-rpc.mjs";

const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const WORD = /^0x[0-9a-fA-F]{64}$/;
const SOURCE_ID = /^[a-z][a-z0-9_-]{0,63}$/;
const BLOCKED_ACTIONS = [
  "wallet_signing", "transaction_broadcast", "payment_execution",
  "device_activation", "production_failover", "private_data_movement",
  "autonomous_cloud_provisioning", "third_party_network_mutation"
];

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

export function observationDigest(value) {
  return `sha256:${createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex")}`;
}

// Binds each sample to the actual local implementation, including uncommitted edits.
const IMPLEMENTATION_HASH = observationDigest([
  "../config/skygrid-l2-observers.mjs", "./skygrid-l2-rpc.mjs", "./skygrid-l2-observations.mjs"
].map((path) => ({ path, content: readFileSync(new URL(path, import.meta.url), "utf8") })));

class ObservationError extends Error {
  constructor(code) { super(code); this.code = code; }
}

function check(condition, code) {
  if (!condition) throw new ObservationError(code);
}

function quantity(value) {
  check(typeof value === "string" && value.length <= 66 && QUANTITY.test(value), "quantity_invalid");
  return BigInt(value);
}

function timeValue(now) {
  const value = now();
  check(Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000, "clock_invalid");
  return value;
}

function safeFailure(error) {
  if (error instanceof ObservationError) return error.code;
  if (error instanceof L2RpcError) return error.code;
  return "observation_failed";
}

function unknown(status = "not_observed") {
  return { status, observed_at: null, value: null, reason: null };
}

function normalizeBlock(raw, nowMs) {
  check(raw && typeof raw === "object" && !Array.isArray(raw), "block_invalid");
  const number = quantity(raw.number);
  const timestamp = quantity(raw.timestamp);
  check(typeof raw.hash === "string" && WORD.test(raw.hash), "block_hash_invalid");
  check(typeof raw.parentHash === "string" && WORD.test(raw.parentHash), "block_parent_hash_invalid");
  check(timestamp <= BigInt(Math.floor(8_640_000_000_000_000 / 1000)), "block_timestamp_invalid");
  const timestampMs = Number(timestamp) * 1000;
  check(timestampMs <= nowMs + L2_OBSERVER_LIMITS.maxFutureSkewSeconds * 1000, "block_timestamp_in_future");
  return {
    number: number.toString(),
    number_hex: raw.number,
    hash: raw.hash.toLowerCase(),
    parent_hash: raw.parentHash.toLowerCase(),
    timestamp: new Date(timestampMs).toISOString()
  };
}

function validatePolicy(policy) {
  check(policy?.pnpk_profile === "runtime-policy" && policy.service === "SKYGRID Emergency Data On-Ramp", "pnpk_policy_invalid");
  check(policy.mode === "controlled_pilot" && policy.sentinel === "fail_closed", "pnpk_policy_invalid");
  for (const key of ["payment_execution", "device_activation", "production_failover", "private_data_movement"]) {
    check(policy.runtime_policy?.[key] === false, "pnpk_policy_invalid");
  }
  const allowed = policy.aura_core_ai_switch?.allowed_actions;
  const blocked = policy.aura_core_ai_switch?.blocked_actions;
  check(policy.aura_core_ai_switch?.enabled === true, "pnpk_read_scope_disabled");
  check(Array.isArray(allowed) && Array.isArray(blocked) && allowed.includes("check_ramp_health"), "pnpk_read_scope_missing");
  check(!blocked.includes("check_ramp_health"), "pnpk_policy_conflict");
  for (const action of BLOCKED_ACTIONS) {
    check(blocked.includes(action) && !allowed.includes(action), "pnpk_policy_conflict");
  }
}

async function optionalObservation(read, normalize, now) {
  try {
    const raw = await read();
    const observedAt = timeValue(now);
    if (raw === null) return { ...unknown("unavailable"), observed_at: new Date(observedAt).toISOString(), reason: "rpc_result_null" };
    return { status: "observed", observed_at: new Date(observedAt).toISOString(), value: normalize(raw, observedAt), reason: null };
  } catch (error) {
    return { ...unknown(error instanceof L2RpcError && error.code === "rpc_unsupported" ? "unsupported" : "error"), reason: safeFailure(error) };
  }
}

function normalizeSync(raw) {
  if (raw === false) return { syncing: false, starting_block: null, current_block: null, highest_block: null, lag_blocks: null };
  check(raw && typeof raw === "object" && !Array.isArray(raw), "sync_response_invalid");
  const start = quantity(raw.startingBlock);
  const current = quantity(raw.currentBlock);
  const highest = quantity(raw.highestBlock);
  check(start <= current && current <= highest, "sync_range_invalid");
  return { syncing: true, starting_block: start.toString(), current_block: current.toString(), highest_block: highest.toString(), lag_blocks: (highest - current).toString() };
}

function tagConsistency(finality, head) {
  const blocks = [finality.finalized, finality.safe, head].filter((item) => item.status === "observed").map((item) => item.value);
  if (blocks.length < 2) return "not_checked";
  for (let index = 1; index < blocks.length; index++) {
    const earlier = blocks[index - 1], later = blocks[index];
    if (BigInt(earlier.number) > BigInt(later.number)) return "inconsistent";
    if (earlier.number === later.number && earlier.hash !== later.hash) return "inconsistent";
    if (BigInt(later.number) === BigInt(earlier.number) + 1n && later.parent_hash !== earlier.hash) return "inconsistent";
    if (Date.parse(earlier.timestamp) > Date.parse(later.timestamp)) return "inconsistent";
  }
  return "consistent";
}

/** Observes a configured RPC endpoint. Never asserts ownership, validator operation, or income. */
export async function collectL2Observation({
  chain, endpoint, sourceId, enabled = false, runtimePolicy,
  fetchImpl = globalThis.fetch, now = Date.now,
  timeoutMs = L2_OBSERVER_LIMITS.timeoutMs
} = {}) {
  check(Object.hasOwn(L2_OBSERVER_PROFILES, chain ?? ""), "chain_profile_unknown");
  const profile = L2_OBSERVER_PROFILES[chain];
  const started = timeValue(now);
  const receipt = {
    schema: "skygrid.l2-observation.v1",
    service: "SKYGRID Emergency Data On-Ramp",
    mode: "controlled_pilot",
    started_at: new Date(started).toISOString(),
    observed_at: null,
    expires_at: null,
    collector: { source_hash: IMPLEMENTATION_HASH },
    chain: { key: chain, name: profile.name, expected_id: profile.chainId, caip2: profile.caip2 },
    source: { reference: typeof sourceId === "string" && SOURCE_ID.test(sourceId) ? sourceId : null, kind: "rpc_endpoint", role: "rpc_observer", ownership: "not_verified" },
    preflight: { status: "blocked", policy_hash: null, scope: "read_only_rpc_observation", execution_grant_issued: false },
    identity: { status: "not_observed", reported_id: null, rechecked: false },
    status: "blocked",
    head: unknown(),
    head_age_seconds: null,
    head_freshness: "unknown",
    head_consistency: "not_checked",
    sync: unknown(),
    finality: { model: profile.finalityModel, safe: unknown(), finalized: unknown(), consistency: "not_checked", consistency_scope: "reported_block_fields_only", assurance: "provider_reported_only" },
    settlement: { status: "not_verified", l1_transaction: null, proof: null },
    consensus_participation: { status: "not_verified" },
    rewards: { status: "not_observed", amount: null, asset: null, provenance: null },
    authority: { wallet_signing: false, transaction_broadcast: false, asset_movement: false, payment_execution: false, provisioning: false, production_switching: false },
    failures: [],
    limitations: [
      "A response is a single endpoint observation, not independent network verification or continuous uptime.",
      "The receipt hash is an integrity checksum, not a signature, PNPK execution grant, or proof of provider truth.",
      "Node ownership, validator participation, settlement, rewards, and service revenue require separate evidence.",
      profile.finalityNote
    ]
  };
  try {
    check(enabled === true, "observation_not_enabled");
    validatePolicy(runtimePolicy);
    check(receipt.source.reference !== null, "source_reference_required");
    check(typeof endpoint === "string" && endpoint.length > 0, "endpoint_required");
    const rpc = createL2ReadOnlyRpc({ url: endpoint, fetchImpl, timeoutMs });
    receipt.preflight = { ...receipt.preflight, status: "passed", policy_hash: observationDigest(runtimePolicy) };
    receipt.status = "unavailable";
    const reportedId = quantity(await rpc("eth_chainId", [])).toString();
    receipt.identity.reported_id = reportedId;
    receipt.identity.status = reportedId === profile.chainId ? "matched" : "mismatch";
    if (receipt.identity.status !== "matched") receipt.status = "blocked";
    check(receipt.identity.status === "matched", "chain_id_mismatch");

    // Read older tags first, then the moving head. Never substitute latest for missing tags.
    for (const tag of ["finalized", "safe"]) {
      receipt.finality[tag] = await optionalObservation(() => rpc("eth_getBlockByNumber", [tag, false]), normalizeBlock, now);
    }
    receipt.head = await optionalObservation(() => rpc("eth_getBlockByNumber", ["latest", false]), normalizeBlock, now);
    check(receipt.head.status === "observed", receipt.head.reason ?? "head_unavailable");
    receipt.sync = await optionalObservation(() => rpc("eth_syncing", []), normalizeSync, now);

    // Re-read the exact head, not a newer moving latest tag, to detect a changed snapshot.
    const anchor = await optionalObservation(() => rpc("eth_getBlockByNumber", [receipt.head.value.number_hex, false]), normalizeBlock, now);
    receipt.head_consistency = anchor.status === "observed" && observationDigest(anchor.value) === observationDigest(receipt.head.value) ? "unchanged" : "unconfirmed";
    const identityAgain = quantity(await rpc("eth_chainId", [])).toString();
    if (identityAgain !== profile.chainId) {
      receipt.identity.status = "changed";
      receipt.status = "blocked";
      throw new ObservationError("chain_id_changed");
    }
    receipt.identity.rechecked = true;
    receipt.finality.consistency = tagConsistency(receipt.finality, receipt.head);
    receipt.status = "observed";
    if (receipt.head_consistency !== "unchanged") receipt.failures.push("head_snapshot_unconfirmed");
    if (receipt.finality.consistency === "inconsistent") receipt.failures.push("finality_snapshot_inconsistent");
    if (receipt.sync.value?.syncing === true) receipt.failures.push("endpoint_reports_syncing");
    if ([receipt.finality.safe, receipt.finality.finalized, receipt.sync].some((item) => item.status === "error")) receipt.failures.push("optional_observation_error");
    if (receipt.failures.length) receipt.status = "degraded";
  } catch (error) {
    receipt.failures.push(safeFailure(error));
  }
  const completed = timeValue(now);
  check(completed >= started, "clock_moved_backwards");
  receipt.observed_at = new Date(completed).toISOString();
  receipt.expires_at = new Date(completed + L2_OBSERVER_LIMITS.receiptTtlSeconds * 1000).toISOString();
  if (receipt.head.status === "observed") {
    receipt.head_age_seconds = Math.max(0, Math.floor((completed - Date.parse(receipt.head.value.timestamp)) / 1000));
    receipt.head_freshness = receipt.head_age_seconds <= L2_OBSERVER_LIMITS.maxHeadAgeSeconds ? "fresh" : "stale";
    if (receipt.head_freshness === "stale") {
      receipt.failures.push("head_stale");
      if (receipt.status === "observed") receipt.status = "degraded";
    }
  }
  return { ...receipt, receipt_hash: observationDigest(receipt) };
}

/** Checks bytes and expiry only. A recomputed hash cannot authenticate a receipt's author. */
export function checkObservationIntegrity(receipt, nowMs = Date.now()) {
  try {
    const { receipt_hash: hash, ...body } = receipt;
    return body.schema === "skygrid.l2-observation.v1" && hash === observationDigest(body)
      && Number.isFinite(nowMs) && Date.parse(body.started_at) <= Date.parse(body.observed_at)
      && Date.parse(body.observed_at) <= nowMs && nowMs < Date.parse(body.expires_at)
      && Date.parse(body.expires_at) - Date.parse(body.observed_at) === L2_OBSERVER_LIMITS.receiptTtlSeconds * 1000;
  } catch { return false; }
}

export async function collectL2Status({ env = process.env, enabled = false, runtimePolicy, fetchImpl = globalThis.fetch, now = Date.now, timeoutMs } = {}) {
  const observations = await Promise.all(Object.values(L2_OBSERVER_PROFILES).map((profile) => collectL2Observation({
    chain: profile.key, endpoint: env[profile.rpcEnv], sourceId: env[profile.sourceEnv],
    enabled, runtimePolicy, fetchImpl, now, timeoutMs
  })));
  const counts = { observed: 0, degraded: 0, unavailable: 0, blocked: 0 };
  for (const receipt of observations) counts[receipt.status]++;
  const report = {
    schema: "skygrid.l2-status.v1",
    service: "SKYGRID Emergency Data On-Ramp",
    observed_at: new Date(timeValue(now)).toISOString(),
    status: counts.observed === observations.length ? "observed" : counts.observed + counts.degraded > 0 ? "partial" : "unavailable",
    counts,
    observations
  };
  return { ...report, report_hash: observationDigest(report) };
}
