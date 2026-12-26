import test from "node:test";
import assert from "node:assert/strict";
import {
  createWatchOnlyWallet,
  watchOnlyConfigFromEnv,
  WATCH_ONLY_PERMISSIONS
} from "../lib/skygrid-watch-only-wallet.mjs";

const ADDRESS = "0x1111111111111111111111111111111111111111";
const IDS = { scroll: "0x82750", base: "0x2105" };

function transport(network = "scroll", transform) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const request = JSON.parse(options.body);
    calls.push({ url, options, request });
    const result = {
      eth_chainId: IDS[network],
      eth_blockNumber: "0x1234",
      eth_getBalance: "0xde0b6b3a7640001"
    }[request.method];
    assert.notEqual(result, undefined, "Only the fixed public reads may reach the transport");
    const payload = { jsonrpc: "2.0", id: request.id, result };
    return { ok: true, async json() { return transform ? transform(payload, request) : payload; } };
  };
  return { calls, fetchImpl };
}

for (const network of ["scroll", "base"]) {
  test(`${network} snapshot verifies chain and pins the ETH read to one block`, async () => {
    const rpc = transport(network);
    const wallet = createWatchOnlyWallet({ address: ADDRESS, network, fetchImpl: rpc.fetchImpl });
    assert.equal(rpc.calls.length, 0);
    const result = await wallet.getSnapshot();
    assert.deepEqual(rpc.calls.map(({ request }) => request.method), ["eth_chainId", "eth_blockNumber", "eth_getBalance"]);
    assert.deepEqual(rpc.calls[2].request.params, [ADDRESS, "0x1234"]);
    assert.equal(result.nativeBalance.wei, "1000000000000000001");
    assert.equal(result.nativeBalance.formatted, "1.000000000000000001");
    assert.equal(result.network.chainId, network === "scroll" ? "534352" : "8453");
    assert.equal(result.block.number, "4660");
    assert.equal(result.finality, "latest_observed");
    assert.equal(result.ownershipVerified, false);
    assert.deepEqual(result.permissions, WATCH_ONLY_PERMISSIONS);
    assert.equal(rpc.calls.every(({ options }) => options.redirect === "error"), true);
    assert.equal(await wallet.getBalance(), 1000000000000000001n);
  });
}

test("public wallet initialization and prohibited transfers make no network request", async () => {
  const rpc = transport();
  const wallet = createWatchOnlyWallet({ address: ADDRESS, fetchImpl: rpc.fetchImpl });
  assert.equal(wallet.getAddress(), ADDRESS);
  assert.equal(wallet.getName(), "skygrid_watch_only");
  await assert.rejects(wallet.nativeTransfer(ADDRESS, "1"), { code: "read_only_wallet" });
  for (const method of ["signMessage", "signTransaction", "sendTransaction", "exportWallet", "getPrivateKey"]) {
    assert.equal(method in wallet, false);
  }
  assert.equal(rpc.calls.length, 0);
});

test("invalid address, network, and secret-bearing options fail before network access", () => {
  const rpc = transport();
  for (const address of [undefined, "", "0x1234", `0x${"0".repeat(40)}`, "not-a-public-address"]) {
    assert.throws(() => createWatchOnlyWallet({ address, fetchImpl: rpc.fetchImpl }), { code: "invalid_wallet_address" });
  }
  for (const network of ["ethereum", "production", "__proto__", 8453]) {
    assert.throws(() => createWatchOnlyWallet({ address: ADDRESS, network, fetchImpl: rpc.fetchImpl }), { code: "unsupported_network" });
  }
  for (const option of ["privateKey", "mnemonic", "walletClient", "signer"]) {
    assert.throws(() => createWatchOnlyWallet({ address: ADDRESS, [option]: "fixture-not-a-secret", fetchImpl: rpc.fetchImpl }), { code: "unsupported_wallet_option" });
  }
  assert.equal(rpc.calls.length, 0);
});

test("configuration is public-only, defaults to Scroll, and supports explicit Base", () => {
  const env = { SKYGRID_WALLET_ADDRESS: ADDRESS };
  assert.equal(watchOnlyConfigFromEnv(env).network, "scroll");
  assert.equal(watchOnlyConfigFromEnv(env).rpcUrl, "https://rpc.scroll.io/");
  assert.equal(watchOnlyConfigFromEnv(env, "base").rpcUrl, "https://mainnet.base.org/");
  assert.throws(() => watchOnlyConfigFromEnv({}), { code: "wallet_not_configured" });
  assert.throws(() => watchOnlyConfigFromEnv({ ...env, SKYGRID_WALLET_RPC_TIMEOUT_MS: "0" }), { code: "invalid_rpc_timeout" });
  for (const rpcUrl of ["http://rpc.test", "https://user:password@rpc.test", "https://rpc.test/#fragment", "invalid"]) {
    assert.throws(() => createWatchOnlyWallet({ address: ADDRESS, rpcUrl }), { code: "invalid_rpc_url" });
  }
});

test("wrong chain stops before a wallet address is sent to the provider", async () => {
  const rpc = transport("base");
  const wallet = createWatchOnlyWallet({ address: ADDRESS, network: "scroll", fetchImpl: rpc.fetchImpl });
  await assert.rejects(wallet.getSnapshot(), { code: "wrong_rpc_chain" });
  assert.deepEqual(rpc.calls.map(({ request }) => request.method), ["eth_chainId"]);
  assert.equal(JSON.stringify(rpc.calls).includes(ADDRESS), false);
});

test("RPC envelopes and quantities fail closed", async (t) => {
  for (const [name, transform, code] of [
    ["mismatched ID", (p) => ({ ...p, id: "another-request" }), "invalid_rpc_response"],
    ["wrong protocol", (p) => ({ ...p, jsonrpc: "1.0" }), "invalid_rpc_response"],
    ["missing result", (p) => ({ jsonrpc: p.jsonrpc, id: p.id }), "invalid_rpc_response"],
    ["padded zero", (p) => ({ ...p, result: "0x00" }), "invalid_rpc_response"],
    ["numeric result", (p) => ({ ...p, result: 534352 }), "invalid_rpc_response"],
    ["overwide quantity", (p) => ({ ...p, result: `0x1${"0".repeat(64)}` }), "invalid_rpc_response"],
    ["provider error", (p) => ({ ...p, error: { message: "private-provider-diagnostic" } }), "rpc_error"]
  ]) {
    await t.test(name, async () => {
      const rpc = transport("scroll", transform);
      await assert.rejects(createWatchOnlyWallet({ address: ADDRESS, fetchImpl: rpc.fetchImpl }).getSnapshot(), { code });
      assert.equal(rpc.calls.length, 1);
    });
  }
});

test("transport and JSON errors do not disclose RPC URLs or credentials", async () => {
  const sensitive = "fixture-provider-key-do-not-echo";
  for (const fetchImpl of [
    async () => { throw new Error(sensitive); },
    async () => ({ ok: false, status: 403 }),
    async () => ({ ok: true, json: async () => { throw new Error(sensitive); } })
  ]) {
    const wallet = createWatchOnlyWallet({ address: ADDRESS, rpcUrl: `https://rpc.test/${sensitive}`, fetchImpl });
    await assert.rejects(wallet.getSnapshot(), (error) => {
      assert.doesNotMatch(String(error), /fixture-provider-key|rpc\.test/);
      return true;
    });
  }
});

test("deadline also bounds an unresponsive transport that ignores abort", async () => {
  let signal;
  const wallet = createWatchOnlyWallet({
    address: ADDRESS,
    timeoutMs: 500,
    fetchImpl: async (_, options) => { signal = options.signal; return new Promise(() => {}); }
  });
  await assert.rejects(wallet.getSnapshot(), { code: "rpc_timeout" });
  assert.equal(signal.aborted, true);
});

test("balance formatting keeps full 256-bit precision", async () => {
  const maximum = (1n << 256n) - 1n;
  const rpc = transport("scroll", (p, request) => request.method === "eth_getBalance" ? { ...p, result: `0x${maximum.toString(16)}` } : p);
  const result = await createWatchOnlyWallet({ address: ADDRESS, fetchImpl: rpc.fetchImpl }).getSnapshot();
  assert.equal(result.nativeBalance.wei, maximum.toString());
  const [whole, fraction] = result.nativeBalance.formatted.split(".");
  assert.equal(BigInt(whole) * 10n ** 18n + BigInt(fraction.padEnd(18, "0")), maximum);
});
