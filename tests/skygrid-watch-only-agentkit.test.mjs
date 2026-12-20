import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

const ADDRESS = "0x1111111111111111111111111111111111111111";
const EXPECTED_ACTION_NAMES = [
  "skygrid_watch_only_native_balance",
  "skygrid_watch_only_wallet_info"
];

async function withNoExternalFetch(run) {
  const originalFetch = globalThis.fetch;
  const unexpectedRequests = [];
  globalThis.fetch = async (...args) => {
    unexpectedRequests.push(String(args[0]));
    return new Response(JSON.stringify({
      error: { code: -1, message: "Unexpected external request" }
    }), { status: 200 });
  };

  try {
    await run();
    // AgentKit's base WalletProvider schedules initialization on a microtask.
    await setImmediate();
    assert.deepEqual(unexpectedRequests, [], "unexpected network or SDK telemetry");
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function loadFactory() {
  return import("../src/agentkit/create-skygrid-watch-only-agentkit.mjs");
}

function optionsFor(network, fetchImpl) {
  return {
    address: ADDRESS,
    network,
    rpcUrl: `https://${network}.example.test/rpc`,
    timeoutMs: 1_000,
    fetchImpl
  };
}

function fakeRpc(network, calls, { wrongChain = false } = {}) {
  const chainId = network === "scroll" ? 534352 : 8453;
  return async (url, request) => {
    assert.equal(String(url), `https://${network}.example.test/rpc`);
    assert.equal(request.method, "POST");
    const body = JSON.parse(request.body);
    calls.push(body);
    let result;
    switch (body.method) {
      case "eth_chainId":
        result = `0x${(wrongChain ? 1 : chainId).toString(16)}`;
        break;
      case "eth_blockNumber":
        result = "0x2a";
        break;
      case "eth_getBalance":
        assert.deepEqual(body.params, [ADDRESS, "0x2a"]);
        result = "0xde0b6b3a7640000";
        break;
      default:
        assert.fail(`unexpected RPC method: ${body.method}`);
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  };
}

test("watch-only factory uses real AgentKit without provisioning, default actions or telemetry", async () => {
  await withNoExternalFetch(async () => {
    const { createSkygridWatchOnlyAgentKit } = await loadFactory();
    const { AgentKit } = await import("@coinbase/agentkit");
    const calls = [];
    const kit = await createSkygridWatchOnlyAgentKit(optionsFor("scroll", fakeRpc("scroll", calls)));

    assert.ok(kit instanceof AgentKit);
    const actions = kit.getActions();
    assert.deepEqual(actions.map(action => action.name).sort(), EXPECTED_ACTION_NAMES);
    assert.deepEqual(calls, []);

    const infoAction = actions.find(action => action.name === "skygrid_watch_only_wallet_info");
    const info = JSON.parse(await infoAction.invoke({}));
    assert.equal(info.address, ADDRESS);
    assert.equal(info.network.chainId, "534352");
    assert.equal(info.mode, "read_only_non_custodial");
    assert.equal(info.networkVerified, false);
    assert.equal(info.ownershipVerified, false);
    assert.deepEqual(info.permissions, {
      readOnly: true,
      storesPrivateKeys: false,
      signsTransactions: false,
      broadcastsTransactions: false,
      grantsTokenApprovals: false,
      executesSwaps: false
    });
    assert.deepEqual(calls, []);
  });
});

for (const network of ["scroll", "base"]) {
  test(`AgentKit reads a pinned native ETH balance on ${network}`, async () => {
    await withNoExternalFetch(async () => {
      const { createSkygridWatchOnlyAgentKit } = await loadFactory();
      const calls = [];
      const kit = await createSkygridWatchOnlyAgentKit(optionsFor(network, fakeRpc(network, calls)));
      const balanceAction = kit.getActions().find(action => action.name === "skygrid_watch_only_native_balance");
      const snapshot = JSON.parse(await balanceAction.invoke({}));

      assert.equal(snapshot.address, ADDRESS);
      assert.equal(snapshot.network.chainId, network === "scroll" ? "534352" : "8453");
      assert.equal(snapshot.block.number, "42");
      assert.equal(snapshot.block.tag, "0x2a");
      assert.equal(snapshot.nativeBalance.symbol, "ETH");
      assert.equal(snapshot.nativeBalance.wei, "1000000000000000000");
      assert.equal(snapshot.mode, "read_only_non_custodial");
      assert.equal(snapshot.ownershipVerified, false);
      assert.equal(snapshot.permissions.signsTransactions, false);
      assert.equal(snapshot.permissions.broadcastsTransactions, false);
      assert.ok(calls.some(call => call.method === "eth_getBalance"));
      assert.ok(calls.every(call => ["eth_chainId", "eth_blockNumber", "eth_getBalance"].includes(call.method)));
    });
  });
}

test("every exposed action rejects secret and transaction arguments before network access", async () => {
  await withNoExternalFetch(async () => {
    const { createSkygridWatchOnlyAgentKit } = await loadFactory();
    const calls = [];
    const kit = await createSkygridWatchOnlyAgentKit(optionsFor("base", fakeRpc("base", calls)));
    const rejectedArgs = [
      { privateKey: "synthetic-secret-must-not-appear-in-error" },
      { mnemonic: "synthetic-recovery-data" },
      { to: ADDRESS, value: "1" },
      { network: "scroll" },
      { rpcUrl: "https://other.example.test" },
      null,
      [],
      "synthetic-secret"
    ];

    for (const action of kit.getActions()) {
      assert.equal(action.schema.safeParse({}).success, true);
      for (const args of rejectedArgs) {
        assert.equal(action.schema.safeParse(args).success, false);
        await assert.rejects(action.invoke(args), error => {
          assert.equal(error.message, "watch_only_action_arguments_not_allowed");
          assert.doesNotMatch(error.message, /synthetic|privateKey|mnemonic/);
          return true;
        });
      }
    }
    assert.deepEqual(calls, []);
  });
});

test("AgentKit propagates wrong-network failures instead of returning a wallet balance", async () => {
  await withNoExternalFetch(async () => {
    const { createSkygridWatchOnlyAgentKit } = await loadFactory();
    const calls = [];
    const kit = await createSkygridWatchOnlyAgentKit(
      optionsFor("scroll", fakeRpc("scroll", calls, { wrongChain: true }))
    );
    const balanceAction = kit.getActions().find(action => action.name === "skygrid_watch_only_native_balance");
    await assert.rejects(balanceAction.invoke({}), { code: "wrong_rpc_chain" });
    assert.deepEqual(calls.map(call => call.method), ["eth_chainId"]);
  });
});
