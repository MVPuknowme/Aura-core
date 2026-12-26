/** Public Scroll/Base wallet reads. This module never creates or imports keys. */
const NETWORKS = Object.freeze({
  scroll: Object.freeze({
    protocolFamily: "evm", networkId: "scroll-mainnet", chainId: "534352", name: "Scroll",
    rpcEnvironmentVariable: "SKYGRID_SCROLL_RPC_URL", defaultRpcUrl: "https://rpc.scroll.io"
  }),
  base: Object.freeze({
    protocolFamily: "evm", networkId: "base-mainnet", chainId: "8453", name: "Base",
    rpcEnvironmentVariable: "SKYGRID_BASE_RPC_URL", defaultRpcUrl: "https://mainnet.base.org"
  })
});

export const WATCH_ONLY_PERMISSIONS = Object.freeze({
  readOnly: true,
  storesPrivateKeys: false,
  signsTransactions: false,
  broadcastsTransactions: false,
  grantsTokenApprovals: false,
  executesSwaps: false
});

export class WatchOnlyWalletError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "WatchOnlyWalletError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new WatchOnlyWalletError(code, message);
}

function selectNetwork(value) {
  if (typeof value !== "string" || !Object.hasOwn(NETWORKS, value)) {
    fail("unsupported_network", "Select scroll or base.");
  }
  return NETWORKS[value];
}

function publicAddress(value) {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value) || /^0x0{40}$/i.test(value)) {
    fail("invalid_wallet_address", "Configure a nonzero public EVM address. Wallet credentials are not accepted.");
  }
  return value.toLowerCase();
}

function publicRpcUrl(value) {
  let url;
  try { url = new URL(value); } catch {
    fail("invalid_rpc_url", "Configure an absolute HTTPS RPC URL.");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    fail("invalid_rpc_url", "RPC URLs must use HTTPS without embedded user credentials or fragments.");
  }
  return url.href;
}

function timeout(value) {
  if (!Number.isInteger(value) || value < 500 || value > 30_000) {
    fail("invalid_rpc_timeout", "RPC timeout must be an integer from 500 to 30000 milliseconds.");
  }
  return value;
}

function quantity(value) {
  if (typeof value !== "string" || !/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,63})$/.test(value)) {
    fail("invalid_rpc_response", "RPC returned an invalid hexadecimal quantity.");
  }
  return BigInt(value);
}

function ether(wei) {
  const unit = 10n ** 18n;
  const fraction = (wei % unit).toString().padStart(18, "0").replace(/0+$/, "");
  return `${wei / unit}${fraction ? `.${fraction}` : ""}`;
}

/** Read only the explicitly named public configuration; never inspect key variables. */
export function watchOnlyConfigFromEnv(env = process.env, networkOverride) {
  const network = networkOverride ?? env.SKYGRID_WALLET_NETWORK ?? "scroll";
  const selected = selectNetwork(network);
  if (!env.SKYGRID_WALLET_ADDRESS) {
    fail("wallet_not_configured", "Set SKYGRID_WALLET_ADDRESS to the existing public wallet address.");
  }
  return {
    address: publicAddress(env.SKYGRID_WALLET_ADDRESS),
    network,
    rpcUrl: publicRpcUrl(env[selected.rpcEnvironmentVariable] || selected.defaultRpcUrl),
    timeoutMs: timeout(Number(env.SKYGRID_WALLET_RPC_TIMEOUT_MS || 8000))
  };
}

/**
 * A structural AgentKit WalletProvider with a public address only.
 * All methods that perform I/O use three fixed JSON-RPC read methods.
 * There is no generic RPC, signer, private key, mnemonic, or wallet export API.
 */
export function createWatchOnlyWallet(options) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    fail("invalid_wallet_config", "A public wallet configuration is required.");
  }
  const allowed = new Set(["address", "network", "rpcUrl", "timeoutMs", "fetchImpl"]);
  if (Object.keys(options).some((key) => !allowed.has(key))) {
    fail("unsupported_wallet_option", "Only public address, network, RPC, timeout, and transport options are accepted.");
  }
  const address = publicAddress(options.address);
  const selected = selectNetwork(options.network ?? "scroll");
  const rpcUrl = publicRpcUrl(options.rpcUrl ?? selected.defaultRpcUrl);
  const timeoutMs = timeout(options.timeoutMs ?? 8000);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") fail("invalid_transport", "An HTTP transport is required.");
  const network = Object.freeze({
    protocolFamily: selected.protocolFamily,
    networkId: selected.networkId,
    chainId: selected.chainId,
    name: selected.name
  });
  let requestNumber = 0;

  async function rpc(method, params) {
    const id = `skygrid-watch-${++requestNumber}`;
    const controller = new AbortController();
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new WatchOnlyWalletError("rpc_timeout", "The public RPC read timed out."));
      }, timeoutMs);
    });
    const operation = async () => {
      const response = await fetchImpl(rpcUrl, {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
        signal: controller.signal
      });
      if (!response.ok) fail("rpc_http_error", "The public RPC endpoint returned an unsuccessful HTTP response.");
      const payload = await response.json();
      if (!payload || typeof payload !== "object" || Array.isArray(payload)
          || payload.jsonrpc !== "2.0" || payload.id !== id) {
        fail("invalid_rpc_response", "The RPC response did not match the request.");
      }
      if (Object.hasOwn(payload, "error")) fail("rpc_error", "The public RPC endpoint rejected the read.");
      quantity(payload.result);
      return payload.result;
    };
    try {
      return await Promise.race([operation(), deadline]);
    } catch (error) {
      if (error instanceof WatchOnlyWalletError) throw error;
      // Provider errors can include URLs, API keys, or raw response data. Do not propagate them.
      fail("rpc_unavailable", "The public RPC read could not be completed.");
    } finally {
      clearTimeout(timer);
    }
  }

  async function getSnapshot() {
    const chainId = quantity(await rpc("eth_chainId", []));
    if (chainId !== BigInt(network.chainId)) {
      fail("wrong_rpc_chain", "The RPC network does not match the selected wallet network.");
    }
    const blockTag = await rpc("eth_blockNumber", []);
    const balance = quantity(await rpc("eth_getBalance", [address, blockTag]));
    return Object.freeze({
      mode: "read_only_non_custodial",
      address,
      network,
      block: Object.freeze({ number: quantity(blockTag).toString(), tag: blockTag }),
      nativeBalance: Object.freeze({ symbol: "ETH", wei: balance.toString(), formatted: ether(balance) }),
      observedAt: new Date().toISOString(),
      finality: "latest_observed",
      ownershipVerified: false,
      permissions: WATCH_ONLY_PERMISSIONS
    });
  }

  return Object.freeze({
    getAddress: () => address,
    getNetwork: () => network,
    getName: () => "skygrid_watch_only",
    getSnapshot,
    getBalance: async () => BigInt((await getSnapshot()).nativeBalance.wei),
    nativeTransfer: async () => fail("read_only_wallet", "This wallet connection cannot transfer funds.")
  });
}
