import test from "node:test";
import assert from "node:assert/strict";
import handler from "../api/wallet/watch-only.mjs";
import router from "../scripts/skygrid-local-runtime-router.mjs";

const ADDRESS = "0x1111111111111111111111111111111111111111";
const TOKEN = "test-fixture-read-token-000000000000000000000000";
const ENV = {
  SKYGRID_WALLET_ADDRESS: ADDRESS,
  SKYGRID_WALLET_READ_TOKEN: TOKEN,
  SKYGRID_SCROLL_RPC_URL: "https://scroll.wallet.test",
  SKYGRID_BASE_RPC_URL: "https://base.wallet.test",
  SKYGRID_WALLET_RPC_TIMEOUT_MS: "8000"
};

function setup(t, wrongChain = false) {
  const previous = Object.fromEntries(Object.keys(ENV).map((key) => [key, process.env[key]]));
  Object.assign(process.env, ENV);
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    const request = JSON.parse(options.body);
    calls.push({ url, request });
    const network = new URL(url).hostname.split(".")[0];
    assert.ok(["base", "scroll"].includes(network));
    const result = {
      eth_chainId: wrongChain ? "0x1" : network === "scroll" ? "0x82750" : "0x2105",
      eth_blockNumber: "0x10",
      eth_getBalance: "0x0"
    }[request.method];
    assert.notEqual(result, undefined);
    return { ok: true, async json() { return { jsonrpc: "2.0", id: request.id, result }; } };
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  return calls;
}

async function invoke(url = "/api/wallet/watch-only", options = {}) {
  const headers = new Map();
  const res = {
    statusCode: 200,
    setHeader(key, value) { headers.set(key.toLowerCase(), value); },
    end(body) { this.body = body; }
  };
  await (options.router ?? handler)({
    method: options.method ?? "GET", url,
    headers: { host: "localhost", authorization: options.authorization ?? `Bearer ${TOKEN}` }
  }, res);
  return { status: res.statusCode, payload: JSON.parse(res.body), raw: res.body, headers };
}

test("authenticated API observes both configured networks with exact public reads", async (t) => {
  const calls = setup(t);
  const result = await invoke();
  assert.equal(result.status, 200);
  assert.equal(result.payload.ok, true);
  assert.equal(result.payload.component, "rec-rake recyclermatic money hole");
  assert.deepEqual(Object.keys(result.payload.observations), ["scroll", "base"]);
  assert.equal(calls.length, 6);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.equal(result.raw.includes(TOKEN), false);
  for (const name of ["scroll", "base"]) {
    assert.equal(result.payload.observations[name].snapshot.address, ADDRESS);
    assert.equal(result.payload.observations[name].snapshot.nativeBalance.wei, "0");
  }
});

test("route fails closed when the scoped HTTP credential is absent or invalid", async (t) => {
  const calls = setup(t);
  for (const authorization of ["", "Bearer invalid", `Bearer ${"x".repeat(48)}`]) {
    const result = await invoke(undefined, { authorization });
    assert.equal(result.status, 401);
    assert.equal(result.payload.error, "wallet_read_unauthorized");
    assert.equal(result.raw.includes(ADDRESS), false);
    assert.equal(result.raw.includes(TOKEN), false);
  }
  delete process.env.SKYGRID_WALLET_READ_TOKEN;
  const disabled = await invoke();
  assert.equal(disabled.status, 503);
  assert.equal(disabled.payload.error, "wallet_http_auth_not_configured");
  assert.equal(calls.length, 0);
});

test("HTTP method and unexpected query arguments are rejected without RPC or echoing data", async (t) => {
  const calls = setup(t);
  const post = await invoke(undefined, { method: "POST" });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET");
  for (const query of ["network=ethereum", "network=base&network=scroll", "privateKey=fixture-private-data", `address=${ADDRESS}`, "rpcUrl=https://untrusted.test"]) {
    const result = await invoke(`/api/wallet/watch-only?${query}`);
    assert.equal(result.status, 400);
    assert.equal(result.raw.includes("fixture-private-data"), false);
  }
  assert.equal(calls.length, 0);
});

test("missing configured public wallet returns a configuration error before RPC", async (t) => {
  const calls = setup(t);
  delete process.env.SKYGRID_WALLET_ADDRESS;
  const result = await invoke();
  assert.equal(result.status, 503);
  assert.equal(result.payload.error, "wallet_not_configured");
  assert.equal(calls.length, 0);
});

test("chain mismatch returns failure and never reports a successful connection", async (t) => {
  const calls = setup(t, true);
  const result = await invoke("/api/wallet/watch-only?network=scroll");
  assert.equal(result.status, 502);
  assert.equal(result.payload.ok, false);
  assert.equal(result.payload.failClosed, true);
  assert.equal(result.payload.observations.scroll.error, "wrong_rpc_chain");
  assert.deepEqual(calls.map(({ request }) => request.method), ["eth_chainId"]);
});

test("operator router delegates the new authenticated wallet route", async (t) => {
  const calls = setup(t);
  const result = await invoke("/api/wallet/watch-only?network=base", { router });
  assert.equal(result.status, 200);
  assert.equal(result.payload.observations.base.snapshot.network.chainId, "8453");
  assert.equal(calls.length, 3);
  const denied = await invoke("/api/wallet/watch-only", { router, authorization: "" });
  assert.equal(denied.status, 401);
  assert.equal(calls.length, 3);
});
