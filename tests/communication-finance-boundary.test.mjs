import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import test from "node:test";
import chatbot from "../api/chatbot/call-circle.mjs";
import publicIntake from "../api/intake.js";
import pacificHeart from "../api/pacific-heart/ingest.js";
import core from "../api/runtime-core.mjs";
import runtime from "../api/runtime.mjs";
import dedicatedIntake from "../api/skygrid/intake.mjs";
import { createTransactionPreflightHandler } from "../api/skygrid/transaction-preflight.mjs";
import { findFinancialRequest } from "../lib/communication-boundary.mjs";

const financialReason = "financial_transaction_requires_separate_route";
const message = {
  type: "system-health", source: "test-sender",
  route_type: "diagnostic", requested_ramp: "postman", requested_node: "home",
  receiptReference: "synthetic-service-notice",
  message: "The payment terminal is offline. The screen shows $25."
};
const transaction = {
  chainId: "0x1", from: "0x" + "1".repeat(40), to: "0x" + "2".repeat(40),
  value: "0x5", data: "0x", gas: "0x5208"
};

function signedHeaders(body, secret) {
  const timestamp = String(Date.now());
  const nonce = randomUUID();
  const signature = createHmac("sha256", secret)
    .update(`${timestamp}.${nonce}.${JSON.stringify(body)}`).digest("hex");
  return { "x-skygrid-timestamp": timestamp, "x-skygrid-nonce": nonce, "x-skygrid-signature": signature };
}

async function post(handler, path, body, headers = {}) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  Object.assign(req, {
    method: "POST", url: path, body,
    headers: { host: "localhost", "content-type": "application/json", ...headers }
  });
  const responseHeaders = new Headers();
  const res = {
    statusCode: 200,
    setHeader(name, value) { responseHeaders.set(name, String(value)); },
    getHeader(name) { return responseHeaders.get(name); },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; },
    end(chunk) { this.body = JSON.parse(String(chunk)); }
  };
  await handler(req, res);
  return { status: res.statusCode, body: res.body };
}

function assertBlocked({ status, body }) {
  assert.equal(status, 403);
  assert.equal(body.reason ?? body.error ?? body.event?.decision?.reason, financialReason);
  assert.equal(JSON.stringify(body).includes(transaction.from), false, "denial must omit transaction details");
}

test("classifies structured transactions and explicit requests while preserving ordinary messages", () => {
  assert.equal(findFinancialRequest(message), null);
  assert.equal(findFinancialRequest({ ...message, amount: 25, currency: "USD" }), null);
  assert.equal(findFinancialRequest({ from: "dispatch", to: "operations", data: { text: "Update" } }), null);
  assert.equal(findFinancialRequest({ transactionId: "test-reference", status: "pending" }), null);
  assert.equal(findFinancialRequest(transaction), financialReason);
  assert.equal(findFinancialRequest({ transaction }), financialReason);
  assert.equal(findFinancialRequest({ event: { attachments: [{ transaction }] } }), financialReason);
  assert.equal(findFinancialRequest({ amount: 25, currency: "USD", payee: "synthetic" }), financialReason);
  assert.equal(findFinancialRequest({ type: "payment", amount: 25, currency: "USD" }), financialReason);
  assert.equal(findFinancialRequest({ paymentIntent: { amount: 25 } }), financialReason);
  assert.equal(findFinancialRequest({ operation: "mintToken" }), financialReason);
  assert.equal(findFinancialRequest({ method: "eth_sendTransaction" }), financialReason);
  for (const [flag, reason] of [
    ["wallet_signing_requested", "wallet_signing_prohibited"],
    ["transaction_broadcast_requested", "transaction_broadcast_prohibited"],
    ["payment_execution_requested", "payment_execution_prohibited"]
  ]) {
    assert.equal(findFinancialRequest({ [flag]: false, payload: [{ [flag]: true }] }), reason);
    assert.equal(findFinancialRequest({ [flag]: false }), null);
  }
});

for (const [path, handler, success] of [
  ["/api/intake", publicIntake, 202],
  ["/api/agent/signals", core, 202],
  ["/api/skygrid/intake", runtime, 202],
  ["/api/chatbot/call-circle", chatbot, 200]
]) {
  test(`${path} accepts a service notice and rejects the same notice containing a transaction`, async (t) => {
    const secret = randomBytes(32).toString("hex");
    t.mock.property(process, "env", { ...process.env, SKYGRID_INGEST_SECRET: secret });
    const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected outbound request"));
    const mixed = { ...message, event: { transaction }, training: true };
    assert.equal((await post(handler, path, message, signedHeaders(message, secret))).status, success);
    const rejection = await post(handler, path, mixed, signedHeaders(mixed, secret));
    assertBlocked(rejection);
    if (handler === core || handler === runtime) {
      assert.equal(rejection.body.event.skygrid.training, true);
      assert.equal(rejection.body.event.skygrid.sentinel, "fail_closed");
      assert.ok(rejection.body.event.eventId);
    }
    assert.equal(fetch.mock.callCount(), 0);
  });
}

for (const [surface, handler] of [["direct", pacificHeart], ["authenticated runtime", runtime]]) {
  test(`Pacific Heart ${surface} acknowledges a synthetic incident and rejects a mixed handoff`, async (t) => {
    const secret = randomBytes(32).toString("hex");
    t.mock.property(process, "env", { ...process.env, SKYGRID_INGEST_SECRET: secret });
    const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected outbound request"));
    const path = "/api/pacific-heart/ingest";
    const incident = {
      eventId: "exercise-001", source: "local-exercise", patientRef: "fictional",
      incidentType: "exercise", severity: "normal"
    };
    const acknowledgment = await post(handler, path, incident, signedHeaders(incident, secret));
    assert.equal(acknowledgment.status, 202);
    assert.equal(acknowledgment.body.noDispatch, true);
    const mixed = { ...incident, transaction };
    assertBlocked(await post(handler, path, mixed, signedHeaders(mixed, secret)));
    assert.equal(fetch.mock.callCount(), 0);
  });
}

for (const [severity, expectedUrl] of [
  ["normal", "https://intake.example.invalid/"],
  ["critical", "https://lambda.example.invalid/"]
]) {
  test(`dedicated intake filters mixed ${severity} messages before AWS forwarding`, async (t) => {
    t.mock.property(process, "env", {
      ...process.env,
      SKYGRID_AWS_INTAKE_URL: "https://intake.example.invalid/",
      SKYGRID_LAMBDA_ROUTER_URL: "https://lambda.example.invalid/",
      SKYGRID_EMERGENCY_CALL_ID: "test-only-call",
      SKYGRID_PARTNERSHIP_CODE: "test-only-partner"
    });
    const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true }));
    const path = "/api/skygrid/intake";
    const notice = { ...message, severity };
    assertBlocked(await post(dedicatedIntake, path, { ...notice, transaction }));
    assert.equal(fetch.mock.callCount(), 0);
    assert.equal((await post(dedicatedIntake, path, notice)).status, 202);
    assert.equal(fetch.mock.callCount(), 1);
    assert.equal(fetch.mock.calls[0].arguments[0], expectedUrl);
  });
}

test("authenticated finance preflight rejects a message or mixed envelope before RPC", async (t) => {
  const token = randomBytes(32).toString("hex");
  const rpc = t.mock.fn(() => assert.fail("unexpected RPC request"));
  const preflight = createTransactionPreflightHandler({ env: { PNPK_PREFLIGHT_API_TOKEN: token }, fetchImpl: rpc });
  for (const body of [message, { ...message, transaction }]) {
    const result = await post(preflight, "/api/skygrid/transaction-preflight", body, { authorization: `Bearer ${token}` });
    assert.equal(result.status, 400);
    assert.equal(result.body.reason, "transaction_only_required");
    assert.equal(result.body.execution_allowed, false);
  }
  assert.equal(rpc.mock.callCount(), 0);
});

test("invalid JSON cannot be acknowledged or forwarded as a communication", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected outbound request"));
  t.mock.property(process, "env", { ...process.env, SKYGRID_LAMBDA_ROUTER_URL: "https://test.invalid/" });
  for (const handler of [publicIntake, dedicatedIntake]) {
    for (const body of ['{"transaction":', null, []]) {
      const result = await post(handler, "/api/skygrid/intake", body);
      assert.equal(result.status, 400);
      assert.equal(result.body.accepted, false);
    }
  }
  assert.equal(fetch.mock.callCount(), 0);
});
