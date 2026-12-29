import assert from "node:assert/strict";
import test from "node:test";
import { createL2ReadOnlyRpc, L2RpcError } from "../lib/skygrid-l2-rpc.mjs";

const URL = "https://rpc.example/private-key?token=secret";
const json = (payload, options = {}) => new Response(JSON.stringify(payload), {
  headers: { "Content-Type": "application/json" }, ...options,
});
const fromPayload = (payload, options = {}) => createL2ReadOnlyRpc({
  url: URL, fetchImpl: async () => json(payload), ...options,
});
const rejectsCode = (fn, code) => assert.rejects(fn, (error) => {
  assert.ok(error instanceof L2RpcError);
  assert.equal(error.code, code);
  assert.equal(error.message, code);
  return true;
});

test("sends only the three allowed reads with correlated IDs and redirect rejection", async () => {
  const calls = [];
  const rpc = createL2ReadOnlyRpc({ url: URL, fetchImpl: async (url, options) => {
    const request = JSON.parse(options.body);
    calls.push({ url, options, request });
    const result = request.method === "eth_syncing" ? false
      : request.method === "eth_chainId" ? "0xa4b1" : { number: "0x10" };
    return json({ jsonrpc: "2.0", id: request.id, result });
  } });
  assert.equal(await rpc("eth_chainId", []), "0xa4b1");
  assert.equal(await rpc("eth_syncing", []), false);
  for (const tag of ["latest", "safe", "finalized", "0x0", "0x10", "0xabcdef"]) {
    assert.deepEqual(await rpc("eth_getBlockByNumber", [tag, false]), { number: "0x10" });
  }
  assert.deepEqual(calls.map(({ request }) => request.id), [1, 2, 3, 4, 5, 6, 7, 8]);
  for (const call of calls) {
    assert.equal(call.url, URL);
    assert.equal(call.options.method, "POST");
    assert.equal(call.options.redirect, "error");
    assert.equal(call.options.headers["Content-Type"], "application/json");
    assert.equal(call.request.jsonrpc, "2.0");
    assert.ok(call.options.signal instanceof AbortSignal);
  }
});

test("signing, broadcasting, claiming, transfers and arbitrary calls never reach fetch", async () => {
  let calls = 0;
  const rpc = createL2ReadOnlyRpc({ url: URL, fetchImpl: async () => { calls++; } });
  for (const method of ["eth_sendTransaction", "eth_sendRawTransaction", "eth_sign", "personal_sign",
    "eth_signTypedData_v4", "eth_call", "eth_simulateV1", "eth_getLogs", "claim", "withdraw",
    "transfer", "swap", "bridge", "payment", "wallet_sendCalls", "admin_peers", "debug_traceBlockByHash"]) {
    await rejectsCode(() => rpc(method, []), "rpc_method_blocked");
  }
  assert.equal(calls, 0);
});

test("strict read parameters are rejected before network access", async () => {
  let calls = 0;
  const rpc = createL2ReadOnlyRpc({ url: URL, fetchImpl: async () => { calls++; } });
  for (const [method, params] of [
    ["eth_chainId", [1]], ["eth_syncing", [false]], ["eth_chainId", null],
    ["eth_getBlockByNumber", ["latest", true]], ["eth_getBlockByNumber", ["latest"]],
    ["eth_getBlockByNumber", ["pending", false]], ["eth_getBlockByNumber", ["earliest", false]],
    ["eth_getBlockByNumber", ["0x", false]], ["eth_getBlockByNumber", ["0x00", false]],
    ["eth_getBlockByNumber", ["0x01", false]], ["eth_getBlockByNumber", ["0xAB", false]],
    ["eth_getBlockByNumber", [16, false]], ["eth_getBlockByNumber", ["0x" + "f".repeat(65), false]],
    ["eth_getBlockByNumber", ["latest", false, "extra"]],
  ]) await rejectsCode(() => rpc(method, params), "rpc_params_invalid");
  assert.equal(calls, 0);
});

test("requires an HTTPS endpoint without URL credentials or fragments", () => {
  for (const url of [undefined, null, "", " ", 1, {}, "invalid", "http://rpc.example", "file:///tmp/rpc",
    "https://user:pass@rpc.example", "https://user@rpc.example", "https://rpc.example/#secret", "https://rpc.example/#"]) {
    assert.throws(() => createL2ReadOnlyRpc({ url }), { code: "rpc_url_invalid" });
  }
});

test("bounds timeout and response limits and validates the fetch implementation", () => {
  for (const timeoutMs of [0, -1, 30_001, 0.5, Infinity, NaN, "100"]) {
    assert.throws(() => createL2ReadOnlyRpc({ url: URL, timeoutMs }), { code: "rpc_timeout_invalid" });
  }
  for (const maxResponseBytes of [0, -1, 1_048_577, 0.5, Infinity, NaN, "100"]) {
    assert.throws(() => createL2ReadOnlyRpc({ url: URL, maxResponseBytes }), { code: "rpc_limit_invalid" });
  }
  assert.throws(() => createL2ReadOnlyRpc({ url: URL, fetchImpl: null }), { code: "rpc_fetch_invalid" });
});

for (const [label, payload] of [
  ["wrong numeric ID", { jsonrpc: "2.0", id: 2, result: "0x1" }],
  ["string ID", { jsonrpc: "2.0", id: "1", result: "0x1" }],
  ["wrong protocol", { jsonrpc: "1.0", id: 1, result: "0x1" }],
  ["missing result", { jsonrpc: "2.0", id: 1 }],
  ["result and error together", { jsonrpc: "2.0", id: 1, result: "0x1", error: null }],
  ["null error", { jsonrpc: "2.0", id: 1, error: null }],
  ["missing error message", { jsonrpc: "2.0", id: 1, error: { code: -32601 } }],
  ["string error code", { jsonrpc: "2.0", id: 1, error: { code: "-32601", message: "secret" } }],
  ["fractional error code", { jsonrpc: "2.0", id: 1, error: { code: -32601.5, message: "secret" } }],
  ["batch response", [{ jsonrpc: "2.0", id: 1, result: "0x1" }]],
  ["null payload", null],
]) test(`rejects malformed JSON-RPC envelope: ${label}`, async () => {
  await rejectsCode(() => fromPayload(payload)("eth_chainId", []), "rpc_response_invalid");
});

test("preserves null result for the caller to classify as unavailable", async () => {
  assert.equal(await fromPayload({ jsonrpc: "2.0", id: 1, result: null })("eth_getBlockByNumber", ["safe", false]), null);
});

for (const [rpcCode, code] of [[-32601, "rpc_unsupported"], [-32004, "rpc_unsupported"],
  [-32602, "rpc_invalid_params"], [-32005, "rpc_provider_error"], [-32603, "rpc_provider_error"]]) {
  test(`classifies RPC error ${rpcCode} without leaking provider secrets`, async () => {
    const rpc = fromPayload({ jsonrpc: "2.0", id: 1, error: {
      code: rpcCode, message: `secret endpoint ${URL}`, data: { secret: "credential" },
    } });
    await assert.rejects(() => rpc("eth_syncing", []), (error) => {
      assert.equal(error.code, code);
      assert.equal(error.rpcCode, rpcCode);
      assert.equal(error.message, code);
      assert.equal(JSON.stringify(error).includes("secret"), false);
      assert.equal(String(error).includes(URL), false);
      assert.equal(Object.hasOwn(error, "cause"), false);
      return true;
    });
  });
}

test("sanitizes network failures and any unexpected error code", async () => {
  const rpc = createL2ReadOnlyRpc({ url: URL, fetchImpl: async () => { throw new Error(`Failed ${URL}`); } });
  await rejectsCode(() => rpc("eth_chainId", []), "rpc_transport_error");
  assert.equal(new L2RpcError(`bad ${URL}`).message, "rpc_transport_error");
});

test("reports HTTP status without reading a private error body", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode(`private ${URL}`)); },
    cancel() { cancelled = true; },
  });
  const rpc = createL2ReadOnlyRpc({ url: URL, fetchImpl: async () => new Response(body, { status: 429 }) });
  await assert.rejects(() => rpc("eth_chainId", []), (error) => {
    assert.equal(error.code, "rpc_http_failed");
    assert.equal(error.status, 429);
    assert.equal(String(error).includes("private"), false);
    return true;
  });
  assert.equal(cancelled, true);
});

test("rejects an already redirected response even if an injected fetch follows it", async () => {
  const response = json({ jsonrpc: "2.0", id: 1, result: "0x1" });
  Object.defineProperty(response, "redirected", { value: true });
  const rpc = createL2ReadOnlyRpc({ url: URL, fetchImpl: async () => response });
  await rejectsCode(() => rpc("eth_chainId", []), "rpc_redirect_blocked");
});

test("accepts JSON media types, including missing header, but rejects HTML", async () => {
  for (const type of ["application/json; charset=utf-8", "Application/JSON", "application/json-rpc", "application/problem+json", null]) {
    const response = json({ jsonrpc: "2.0", id: 1, result: "0x1" });
    if (type) response.headers.set("Content-Type", type);
    else response.headers.delete("Content-Type");
    const rpc = createL2ReadOnlyRpc({ url: URL, fetchImpl: async () => response });
    assert.equal(await rpc("eth_chainId", []), "0x1");
  }
  const rpc = createL2ReadOnlyRpc({ url: URL, fetchImpl: async () => new Response("<html>private</html>", { headers: { "Content-Type": "text/html" } }) });
  await rejectsCode(() => rpc("eth_chainId", []), "rpc_content_type_invalid");
});

test("rejects malformed JSON and malformed UTF-8", async () => {
  for (const body of ["{", new Uint8Array([123, 34, 120, 34, 58, 34, 255, 34, 125])]) {
    const rpc = createL2ReadOnlyRpc({ url: URL, fetchImpl: async () => new Response(body, { headers: { "Content-Type": "application/json" } }) });
    await rejectsCode(() => rpc("eth_chainId", []), "rpc_response_invalid");
  }
});

test("enforces actual streamed byte limit and cancels excessive data", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(33)); },
    cancel() { cancelled = true; },
  });
  const rpc = createL2ReadOnlyRpc({ url: URL, maxResponseBytes: 32,
    fetchImpl: async () => new Response(body, { headers: { "Content-Type": "application/json" } }),
  });
  await rejectsCode(() => rpc("eth_chainId", []), "rpc_response_too_large");
  assert.equal(cancelled, true);
});

test("rejects an oversized Content-Length without reading its body", async () => {
  let cancelled = false;
  const body = new ReadableStream({ cancel() { cancelled = true; } });
  const rpc = createL2ReadOnlyRpc({ url: URL, maxResponseBytes: 32,
    fetchImpl: async () => new Response(body, { headers: { "Content-Type": "application/json", "Content-Length": "33" } }),
  });
  await rejectsCode(() => rpc("eth_chainId", []), "rpc_response_too_large");
  assert.equal(cancelled, true);
});

test("bounds fetch time even if the provider ignores AbortSignal", async () => {
  let signal;
  const rpc = createL2ReadOnlyRpc({ url: URL, timeoutMs: 10, fetchImpl: (_, options) => {
    signal = options.signal;
    return new Promise(() => {});
  } });
  await rejectsCode(() => rpc("eth_chainId", []), "rpc_timeout");
  assert.equal(signal.aborted, true);
});

test("bounds stalled body reads and does not await a hanging cancellation", async () => {
  let cancelled = false;
  const body = new ReadableStream({ cancel() { cancelled = true; return new Promise(() => {}); } });
  const rpc = createL2ReadOnlyRpc({ url: URL, timeoutMs: 10,
    fetchImpl: async () => new Response(body, { headers: { "Content-Type": "application/json" } }),
  });
  await rejectsCode(() => rpc("eth_chainId", []), "rpc_timeout");
  assert.equal(cancelled, true);
});
