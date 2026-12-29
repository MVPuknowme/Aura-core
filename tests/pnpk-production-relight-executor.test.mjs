import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { executeProductionRelight } from "../lib/pnpk-production-relight-executor.mjs";

const BLOCKER = "relight_executor_authority_integration_required";

function approvedPreflight() {
  return {
    schema: "pnpk.production-network-relight-preflight.v1",
    route_id: "skygrid:route:west-anchor",
    activation_grant_id: "grant-001",
    decision: "RELIGHT_APPROVED",
    receipt_hash: "sha256:preflight",
    authorization: {
      authenticated: true,
      route_id: "skygrid:route:west-anchor",
      grant_id: "grant-001",
      expires_at: "2026-10-01T15:40:00.000Z"
    }
  };
}

function checksum(receipt) {
  const { receipt_hash: _ignored, ...unsigned } = receipt;
  return "sha256:" + createHash("sha256").update(JSON.stringify(unsigned)).digest("hex");
}

const cases = [
  ["forged approval booleans", () => approvedPreflight()],
  ["precomputed receipt checksum", () => {
    const receipt = approvedPreflight();
    receipt.receipt_hash = checksum(receipt);
    return receipt;
  }],
  ["expired approval", () => {
    const receipt = approvedPreflight();
    receipt.authorization.expires_at = "2026-10-01T15:29:00.000Z";
    return receipt;
  }],
  ["tampered route", () => ({ ...approvedPreflight(), route_id: "route:other" })],
  ["tampered grant", () => ({ ...approvedPreflight(), activation_grant_id: "grant:other" })],
  ["tampered expiry", () => {
    const receipt = approvedPreflight();
    receipt.authorization.expires_at = "2099-01-01T00:00:00.000Z";
    return receipt;
  }],
  ["tampered receipt hash", () => ({ ...approvedPreflight(), receipt_hash: "sha256:tampered" })],
  ["missing preflight", () => undefined]
];

for (const [name, makeReceipt] of cases) {
  test("unsupported relight execution holds " + name + " without network effects", async () => {
    const calls = [];
    const fetchImpl = async (...args) => {
      calls.push(args);
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    };
    await assert.rejects(executeProductionRelight({
      routeId: "skygrid:route:west-anchor",
      preflight: makeReceipt(),
      executorUrl: "https://executor.example.invalid/relight",
      healthUrl: "https://health.example.invalid/health.json",
      now: new Date("2026-10-01T15:31:00.000Z"),
      fetchImpl
    }), { message: BLOCKER });
    assert.equal(calls.length, 0);
  });
}

test("repeated and concurrent approvals cannot consume or execute a route", async () => {
  let calls = 0;
  const input = {
    routeId: "skygrid:route:west-anchor",
    preflight: approvedPreflight(),
    executorUrl: "https://executor.example.invalid/relight",
    healthUrl: "https://health.example.invalid/health.json",
    now: new Date("2026-10-01T15:31:00.000Z"),
    fetchImpl: async () => { calls += 1; throw new Error("unexpected network effect"); }
  };
  const results = await Promise.allSettled(
    Array.from({ length: 4 }, () => executeProductionRelight(input))
  );
  for (const result of results) {
    assert.equal(result.status, "rejected");
    assert.equal(result.reason.message, BLOCKER);
  }
  await assert.rejects(executeProductionRelight(input), { message: BLOCKER });
  assert.equal(calls, 0);
});

test("missing execution arguments fail closed", async () => {
  await assert.rejects(executeProductionRelight(), { message: BLOCKER });
});
