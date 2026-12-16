// Reference URLs document profiles; collection NEVER defaults to a public endpoint.
// Operators explicitly configure each endpoint and a non-secret source reference.
export const L2_OBSERVER_PROFILES = Object.freeze({
  arbitrum: Object.freeze({
    key: "arbitrum",
    name: "Arbitrum One",
    chainId: "42161",
    caip2: "eip155:42161",
    rpcEnv: "SKYGRID_ARBITRUM_RPC_URL",
    sourceEnv: "SKYGRID_ARBITRUM_SOURCE_ID",
    publicRpcUrl: "https://arb1.arbitrum.io/rpc",
    finalityModel: "arbitrum_batch_data_finality",
    finalityNote: "RPC batch-data finality does not establish rollup assertion confirmation or withdrawal eligibility.",
    docs: "https://docs.arbitrum.io/chain-info",
    finalityDocs: "https://docs.arbitrum.io/build-decentralized-apps/troubleshooting-building"
  }),
  scroll: Object.freeze({
    key: "scroll",
    name: "Scroll",
    chainId: "534352",
    caip2: "eip155:534352",
    rpcEnv: "SKYGRID_SCROLL_RPC_URL",
    sourceEnv: "SKYGRID_SCROLL_SOURCE_ID",
    publicRpcUrl: "https://rpc.scroll.io/",
    finalityModel: "scroll_validity_proof_settlement",
    finalityNote: "RPC tag observations alone do not independently establish L1 batch commitment or validity-proof verification.",
    docs: "https://docs.scroll.io/en/developers/",
    finalityDocs: "https://docs.scroll.io/en/technology/chain/transactions/"
  }),
  megaeth: Object.freeze({
    key: "megaeth",
    name: "MegaETH",
    chainId: "4326",
    caip2: "eip155:4326",
    rpcEnv: "SKYGRID_MEGAETH_RPC_URL",
    sourceEnv: "SKYGRID_MEGAETH_SOURCE_ID",
    publicRpcUrl: "https://mainnet.megaeth.com/rpc",
    finalityModel: "megaeth_evm_block_tags",
    finalityNote: "EVM block observations are distinct from mini-block preconfirmations and independently verified L1 settlement.",
    docs: "https://docs.megaeth.com/developer-docs/rpc/reference/eth_chainid",
    finalityDocs: "https://docs.megaeth.com/developer-docs/rpc/reference/eth_getblockbynumber"
  })
});

export const L2_OBSERVER_LIMITS = Object.freeze({
  timeoutMs: 8000,
  maxHeadAgeSeconds: 180,
  receiptTtlSeconds: 120,
  maxFutureSkewSeconds: 15
});
