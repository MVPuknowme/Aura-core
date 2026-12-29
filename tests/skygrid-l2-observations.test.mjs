import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { L2_OBSERVER_PROFILES } from "../config/skygrid-l2-observers.mjs";
import { collectL2Observation, collectL2Status, checkObservationIntegrity, observationDigest } from "../lib/skygrid-l2-observations.mjs";

const NOW = Date.parse("2026-11-30T22:00:00Z");
const POLICY = JSON.parse(readFileSync(new URL("../bridge/skygrid-emergency-onramp.pnpk", import.meta.url), "utf8"));
const HASH = "0x" + "a".repeat(64), PARENT = "0x" + "b".repeat(64);
function block(number = "0x100", age = 2) {
  return { number, hash: HASH, parentHash: PARENT, timestamp: `0x${(BigInt(NOW / 1000) - BigInt(age)).toString(16)}` };
}
function fixture({ chain = "arbitrum", override = () => undefined } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const request = JSON.parse(options.body);
    calls.push(request);
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    let result;
    if (request.method === "eth_chainId") result = `0x${BigInt(L2_OBSERVER_PROFILES[chain].chainId).toString(16)}`;
    else if (request.method === "eth_syncing") result = false;
    else if (request.method === "eth_getBlockByNumber") result = block();
    else assert.fail("unexpected RPC method");
    const replacement = override(request, calls, url);
    if (replacement?.throw) throw replacement.throw;
    const payload = { jsonrpc: "2.0", id: request.id, ...(replacement ?? { result }) };
    return new Response(JSON.stringify(payload), { headers: { "content-type": "application/json" } });
  };
  return { calls, fetchImpl };
}
function collect(f, options = {}) {
  return collectL2Observation({ chain: "arbitrum", endpoint: "https://rpc.example/private-key?token=secret", sourceId: "operator-read-1", enabled: true, runtimePolicy: POLICY, fetchImpl: f.fetchImpl, now: () => NOW, ...options });
}

for (const chain of Object.keys(L2_OBSERVER_PROFILES)) {
  test(`${chain}: normalized identity, exact head, role, and unknown rewards`, async () => {
    const f = fixture({ chain });
    const receipt = await collect(f, { chain });
    assert.equal(receipt.status, "observed");
    assert.deepEqual(receipt.identity, { status: "matched", reported_id: L2_OBSERVER_PROFILES[chain].chainId, rechecked: true });
    assert.equal(receipt.head.value.number, "256");
    assert.equal(receipt.head.value.hash, HASH);
    assert.equal(receipt.head_consistency, "unchanged");
    assert.equal(receipt.head_freshness, "fresh");
    assert.equal(receipt.source.role, "rpc_observer");
    assert.equal(receipt.source.ownership, "not_verified");
    assert.equal(receipt.sync.value.lag_blocks, null);
    assert.equal(receipt.settlement.status, "not_verified");
    assert.equal(receipt.rewards.amount, null);
    assert.equal(receipt.preflight.execution_grant_issued, false);
    assert.equal(f.calls[0].method, "eth_chainId");
    assert.equal(f.calls.at(-1).method, "eth_chainId");
    assert.deepEqual(f.calls.at(-2).params, ["0x100", false]);
    assert.equal(checkObservationIntegrity(receipt, NOW), true);
  });
}

test("missing configuration and opt-in fail closed before any network request", async () => {
  for (const options of [{ enabled: false }, { endpoint: undefined }, { sourceId: undefined }, { sourceId: "https://secret.example" }, { runtimePolicy: null }]) {
    const f = fixture();
    const receipt = await collect(f, options);
    assert.equal(receipt.status, "blocked");
    assert.equal(f.calls.length, 0);
    assert.equal(receipt.head.value, null);
  }
});

test("PNPK contradictions, missing read scope, and enabled mutation flags block all I/O", async () => {
  const mutations = [
    (p) => { p.mode = "production"; },
    (p) => { p.aura_core_ai_switch.enabled = false; },
    (p) => { p.runtime_policy.payment_execution = true; },
    (p) => { p.aura_core_ai_switch.allowed_actions.push("wallet_signing"); },
    (p) => { p.aura_core_ai_switch.blocked_actions.push("check_ramp_health"); },
    (p) => { p.aura_core_ai_switch.blocked_actions = []; },
    (p) => { p.aura_core_ai_switch.allowed_actions = []; }
  ];
  for (const mutate of mutations) {
    const policy = structuredClone(POLICY); mutate(policy);
    const f = fixture();
    assert.equal((await collect(f, { runtimePolicy: policy })).status, "blocked");
    assert.equal(f.calls.length, 0);
  }
});

test("wrong chain stops after identity request", async () => {
  const f = fixture({ override: () => ({ result: "0x1" }) });
  const receipt = await collect(f);
  assert.equal(receipt.status, "blocked");
  assert.equal(receipt.identity.status, "mismatch");
  assert.deepEqual(receipt.failures, ["chain_id_mismatch"]);
  assert.equal(f.calls.length, 1);
});

test("chain switching during sampling cannot produce an accepted observation", async () => {
  const f = fixture({ override: (request, calls) => request.method === "eth_chainId" && calls.length > 1 ? { result: "0x1" } : undefined });
  const receipt = await collect(f);
  assert.equal(receipt.status, "blocked");
  assert.equal(receipt.identity.status, "changed");
  assert.equal(receipt.identity.rechecked, false);
});

test("unsupported finality, null tags, and invalid parameters stay distinct", async () => {
  for (const [reply, status] of [[{ error: { code: -32601, message: "no method" } }, "unsupported"], [{ result: null }, "unavailable"], [{ error: { code: -32602, message: "bad params" } }, "error"]]) {
    const f = fixture({ override: (r) => r.params[0] === "safe" ? reply : undefined });
    const receipt = await collect(f);
    assert.equal(receipt.status, status === "error" ? "degraded" : "observed");
    assert.equal(receipt.finality.safe.status, status);
    assert.equal(receipt.finality.safe.value, null);
    assert.equal(receipt.finality.finalized.status, "observed");
    assert.equal(receipt.settlement.status, "not_verified");
  }
});

test("malformed, null, or future heads cannot be promoted to observations", async () => {
  for (const value of [null, {}, { ...block(), number: "0x00" }, { ...block(), hash: "0x1" }, block("0x100", -60)]) {
    const f = fixture({ override: (r) => r.params[0] === "latest" ? { result: value } : undefined });
    const receipt = await collect(f);
    assert.equal(receipt.status, "unavailable");
    assert.notEqual(receipt.head.status, "observed");
  }
});

test("arbitrary-precision block numbers survive normalization and anchor re-read", async () => {
  const number = "0x20000000000001";
  const f = fixture({ override: (r) => r.method === "eth_getBlockByNumber" ? { result: block(number) } : undefined });
  const receipt = await collect(f);
  assert.equal(receipt.status, "observed");
  assert.equal(receipt.head.value.number, "9007199254740993");
  assert.deepEqual(f.calls.at(-2).params, [number, false]);
});

test("stale head and positive syncing state degrade head status", async () => {
  const stale = fixture({ override: (r) => r.method === "eth_getBlockByNumber" ? { result: block("0x100", 600) } : undefined });
  const staleReceipt = await collect(stale);
  assert.equal(staleReceipt.status, "degraded");
  assert.equal(staleReceipt.head_freshness, "stale");
  const syncing = fixture({ override: (r) => r.method === "eth_syncing" ? { result: { startingBlock: "0x1", currentBlock: "0x10", highestBlock: "0x20" } } : undefined });
  const syncReceipt = await collect(syncing);
  assert.equal(syncReceipt.status, "degraded");
  assert.equal(syncReceipt.sync.value.lag_blocks, "16");
});

test("malformed sync degrades the report while preserving the usable head", async () => {
  const f = fixture({ override: (r) => r.method === "eth_syncing" ? { result: true } : undefined });
  const receipt = await collect(f);
  assert.equal(receipt.status, "degraded");
  assert.equal(receipt.head.status, "observed");
  assert.equal(receipt.sync.status, "error");
  assert.equal(receipt.sync.value, null);
});

test("changed or unavailable pinned block degrades snapshot consistency", async () => {
  for (const value of [null, { ...block(), hash: PARENT }, { ...block(), number: "0x101" }]) {
    const f = fixture({ override: (r) => r.params[0] === "0x100" ? { result: value } : undefined });
    const receipt = await collect(f);
    assert.equal(receipt.status, "degraded");
    assert.equal(receipt.head_consistency, "unconfirmed");
  }
});

test("contradictory finality heights and same-height hashes degrade the report", async () => {
  for (const value of [block("0x101"), { ...block(), hash: PARENT }]) {
    const f = fixture({ override: (r) => r.params[0] === "finalized" ? { result: value } : undefined });
    const receipt = await collect(f);
    assert.equal(receipt.status, "degraded");
    assert.equal(receipt.finality.consistency, "inconsistent");
  }
});

test("unavailable finality cannot claim a consistency comparison occurred", async () => {
  const f = fixture({ override: (r) => ["safe", "finalized"].includes(r.params[0]) ? { result: null } : undefined });
  const receipt = await collect(f);
  assert.equal(receipt.status, "observed");
  assert.equal(receipt.finality.consistency, "not_checked");
});

test("adjacent finality blocks with inconsistent parent hashes are detected", async () => {
  const f = fixture({ override: (r) => r.params[0] === "finalized" ? { result: block("0xff") } : undefined });
  const receipt = await collect(f);
  assert.equal(receipt.status, "degraded");
  assert.equal(receipt.finality.consistency, "inconsistent");
});

test("provider messages, URL tokens, and transport exceptions are never copied into receipts", async () => {
  for (const replacement of [{ error: { code: -32000, message: "private-key secret token" } }, { throw: new Error("https://rpc.example/private-key?token=secret") }]) {
    const f = fixture({ override: () => replacement });
    const receipt = await collect(f);
    assert.equal(receipt.status, "unavailable");
    assert.doesNotMatch(JSON.stringify(receipt), /private-key|token=secret|rpc\.example/);
  }
});

test("receipt integrity detects edits and expiry but does not assert authorization", async () => {
  const receipt = await collect(fixture());
  assert.equal(checkObservationIntegrity(receipt, NOW), true);
  assert.equal(checkObservationIntegrity(receipt, NOW - 1), false);
  assert.equal(checkObservationIntegrity(receipt, NOW + 120000), false);
  const changed = structuredClone(receipt); changed.head.value.number = "1";
  assert.equal(checkObservationIntegrity(changed, NOW), false);
  assert.equal(observationDigest({ a: 1, b: { y: 2, x: 3 } }), observationDigest({ b: { x: 3, y: 2 }, a: 1 }));
});

test("combined status preserves successful chains when one is missing or incorrect", async () => {
  const env = {};
  for (const profile of Object.values(L2_OBSERVER_PROFILES)) {
    env[profile.rpcEnv] = `https://${profile.key}.example`;
    env[profile.sourceEnv] = `${profile.key}-public`;
  }
  delete env.SKYGRID_SCROLL_RPC_URL;
  const providers = Object.fromEntries(Object.keys(L2_OBSERVER_PROFILES).map((chain) => [chain, fixture({ chain })]));
  const report = await collectL2Status({ env, enabled: true, runtimePolicy: POLICY, now: () => NOW, fetchImpl: (url, options) => providers[new URL(url).hostname.split(".")[0]].fetchImpl(url, options) });
  assert.equal(report.status, "partial");
  assert.deepEqual(report.counts, { observed: 2, degraded: 0, unavailable: 0, blocked: 1 });
  assert.deepEqual(report.observations.map((r) => r.chain.key), ["arbitrum", "scroll", "megaeth"]);
  assert.equal(report.observations[1].failures[0], "endpoint_required");
});
