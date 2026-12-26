# rec-rake recyclermatic money hole

**rec-rake recyclermatic money hole** is a component of **SKYGRID Emergency Data On-Ramp**. Its current Aura-Core implementation connects an existing public wallet address to a reader for Scroll and Base. It provides native ETH snapshots through a command-line reader, a protected HTTP endpoint, and Coinbase AgentKit.

The broader idea is a receipt and transaction evidence station that could use an old phone as its client, with solar power and Starlink considered as infrastructure options. That broader collector is a proposed next phase. This change implements the wallet-reading foundation only.

## Current scope

| Capability | Status |
| --- | --- |
| Read an existing public address on Scroll and Base mainnet | Implemented |
| Read native ETH balance at one reported block per network | Implemented |
| CLI, scoped HTTP read endpoint, and two AgentKit read actions | Implemented |
| Receipt capture, OCR, offline upload queue, or document storage | Proposed; not implemented here |
| Transaction history, token inventory, receipt matching, or fiat valuation | Not implemented by this reader |
| Candidate deduction and grant evidence review | Proposed; no eligibility decisions or submissions |
| Wallet creation, key import, custody, signing, approvals, swaps, or payouts | Not provided by this integration |
| Deployment to a code-server, phone, or other live service | A separate operational step; not established by this code |

Each snapshot is labeled `read_only_non_custodial`, `ownershipVerified: false`, and `finality: latest_observed`. The reader verifies the RPC chain ID, obtains a block number, and requests the balance at that block number. Block pinning makes the balance correspond to the reported block; it does not establish finality or wallet ownership. Scroll and Base observations are independent, rather than one atomic observation across both chains.

Only three JSON-RPC read methods are used: `eth_chainId`, `eth_blockNumber`, and `eth_getBalance`. A wrong-chain response or unavailable provider causes a read failure. Native ETH balances do not describe the wallet's complete holdings, transaction history, income, or receipts.

## Prerequisites and installation

Run the examples from the Aura-Core repository root using **Node.js 24.x** and **pnpm 10.23.0**, as pinned in [package.json](../package.json). The AgentKit version resolved in the lockfile is **0.10.4**.

With Corepack available:

```sh
node --version
corepack pnpm --version
corepack pnpm install --frozen-lockfile --ignore-scripts
corepack pnpm run wallet:watch-only:test
```

The focused tests use synthetic addresses and injected RPC responses. They include the actual installed AgentKit implementation and do not require a real wallet, token, or RPC request.

### Why the scoped dependency extension exists

AgentKit 0.10.4 loads the legacy `@coinbase/coinbase-sdk@0.20.0`. That SDK imports `@scure/bip39` and its extensionless `wordlists/english` subpath without declaring `@scure/bip39` as a direct dependency. An unrelated, hoisted version 2 of that package does not expose the same subpath and can prevent AgentKit from importing.

The repository's `pnpm.packageExtensions` supplies **`@scure/bip39: 1.6.0` only to `@coinbase/coinbase-sdk@0.20.0`**. The lockfile records this correction. This is a dependency resolution fix, not a global downgrade or an invocation of the SDK's wallet-generation code. Keep the manifest and lockfile together when installing on a code-server.

## Public wallet configuration

Replace every angle-bracket placeholder before running an example. Supply an existing **public EVM address**, never a private key, recovery phrase, or exported wallet file. Keep operator-specific values outside the repository.

| Environment variable | Use | Default |
| --- | --- | --- |
| `SKYGRID_WALLET_ADDRESS` | Required, nonzero `0x` address containing 40 hexadecimal digits | None |
| `SKYGRID_WALLET_NETWORK` | Default network for the AgentKit factory: `scroll` or `base` | `scroll` |
| `SKYGRID_SCROLL_RPC_URL` | Optional HTTPS endpoint for Scroll mainnet | `https://rpc.scroll.io` |
| `SKYGRID_BASE_RPC_URL` | Optional HTTPS endpoint for Base mainnet | `https://mainnet.base.org` |
| `SKYGRID_WALLET_RPC_TIMEOUT_MS` | Per-RPC deadline, an integer from 500 through 30000 milliseconds | `8000` |
| `SKYGRID_WALLET_READ_TOKEN` | Dedicated credential for the HTTP endpoint only | None; HTTP reads disabled until configured |

The selected mainnet chain IDs are **534352 for Scroll** and **8453 for Base**; both use ETH as the native currency. These values and the default endpoints match the [Scroll developer network configuration](https://docs.scroll.io/en/developers/) and [Base connection documentation](https://docs.base.org/get-started/connect-to-base), checked on December 20, 2026. Base documents its public RPC as rate limited and best effort. Configure an appropriate dedicated endpoint if your workload requires more capacity.

RPC URLs may contain provider credentials in their path or query, so treat custom endpoint configuration as private. The wallet reader does not return the RPC URL in a snapshot or relay raw provider errors.

## Read from a shell

```sh
export SKYGRID_WALLET_ADDRESS='<existing-public-EVM-address>'

node scripts/skygrid-wallet-read.mjs both
node scripts/skygrid-wallet-read.mjs scroll
node scripts/skygrid-wallet-read.mjs base
```

The equivalent package command is `corepack pnpm run wallet:watch-only:read both`.

## Read from PowerShell

```powershell
$env:SKYGRID_WALLET_ADDRESS = '<existing-public-EVM-address>'

node scripts/skygrid-wallet-read.mjs both
node scripts/skygrid-wallet-read.mjs scroll
node scripts/skygrid-wallet-read.mjs base
```

The CLI defaults to `both` when its argument is omitted; it uses that argument independently of `SKYGRID_WALLET_NETWORK`. It prints an `observations` object keyed by network. Successful entries contain a snapshot; failed entries contain a bounded error code. Exit code `0` means all requested reads succeeded, `1` means at least one read failed, and `2` means the command arguments were invalid.

An observed balance of zero is a successful result. A failed read is not a zero balance. Review the per-network `ok` fields when requesting both networks.

## Use the real AgentKit factory

Set the public address as above. For the factory's default network, use either:

```sh
export SKYGRID_WALLET_NETWORK='scroll'
```

or PowerShell:

```powershell
$env:SKYGRID_WALLET_NETWORK = 'scroll'
```

From a Node.js ESM script in the repository root, invoke the exported factory:

```js
import { createSkygridWatchOnlyAgentKit } from './src/agentkit/create-skygrid-watch-only-agentkit.mjs';

const agentKit = await createSkygridWatchOnlyAgentKit();
const actions = agentKit.getActions();

const walletInfo = actions.find(
  action => action.name === 'skygrid_watch_only_wallet_info'
);
const nativeBalance = actions.find(
  action => action.name === 'skygrid_watch_only_native_balance'
);

console.log(JSON.parse(await walletInfo.invoke({})));
console.log(JSON.parse(await nativeBalance.invoke({})));
```

The factory returns an actual `AgentKit` instance. It supplies an explicit public wallet provider and explicit action provider rather than selecting SDK defaults. Its two actions are:

| Action | Result |
| --- | --- |
| `skygrid_watch_only_wallet_info` | Local configuration, address, selected network, and permission flags. Makes no RPC request and reports `networkVerified: false`. |
| `skygrid_watch_only_native_balance` | Shared native ETH snapshot after chain verification and block-pinned reading. |

Both actions take exactly `{}` and return JSON text. Additional arguments, including address overrides, keys, transaction parameters, and RPC URLs, are rejected before reading. Choose a different network in trusted configuration when creating a new instance; actions cannot change it. No HTTP read token is needed for this direct local factory.

The structural provider does not instantiate AgentKit's base `WalletProvider`, and the actions do not use its `CreateAction` decorator. This avoids those SDK paths' wallet initialization and invocation telemetry. No SDK internals are patched. The public provider exposes no signing interface, and its required `nativeTransfer` method always rejects.

## Use the protected HTTP endpoint

The local runtime router serves **`GET /api/wallet/watch-only`**. It requires its own `SKYGRID_WALLET_READ_TOKEN`; an unrelated runtime token is not a substitute. The configured token must contain **32–128 characters from `A–Z`, `a–z`, `0–9`, `_`, and `-`**. Supply a unique random credential through your environment or secret manager. It is an HTTP read credential, not a wallet key.

For a loopback-only local server, after setting the public wallet address:

```sh
export SKYGRID_WALLET_READ_TOKEN='<replace-with-32-to-128-url-safe-characters>'
export SKYGRID_RUNTIME_MODE='local'
export HOST='127.0.0.1'
export PORT='3000'
node scripts/skygrid-local-runtime-server.mjs
```

The placeholders intentionally are not usable credentials. In another shell, with the same read token configured, request the selected network:

```sh
curl --fail-with-body \
  -H "Authorization: Bearer ${SKYGRID_WALLET_READ_TOKEN}" \
  'http://127.0.0.1:3000/api/wallet/watch-only?network=scroll'
```

PowerShell client example, with the existing read token supplied to that shell:

```powershell
$env:SKYGRID_WALLET_READ_TOKEN = '<replace-with-32-to-128-url-safe-characters>'
$headers = @{ Authorization = "Bearer $env:SKYGRID_WALLET_READ_TOKEN" }
Invoke-RestMethod -Method Get -Headers $headers `
  -Uri 'http://127.0.0.1:3000/api/wallet/watch-only?network=base'
```

Use HTTPS for any connection beyond the loopback example. The only permitted query parameter is one `network` value: `scroll`, `base`, or `both`. Omitting it selects `both`, independently of the AgentKit default network. Wallet addresses and RPC endpoints come from server configuration, not the request.

| HTTP status | Meaning |
| --- | --- |
| `200` | All requested reads succeeded; inspect `observations` for snapshots. |
| `400` | Unsupported network, query parameter, or repeated network parameter. |
| `401` | Missing, malformed, or incorrect bearer credential when server auth is configured. |
| `405` | Method other than `GET`. |
| `502` | At least one requested RPC read failed; inspect per-network errors and any successful observations. |
| `503` | Server token absent or invalid, or required public wallet configuration invalid or missing. |

An unconfigured or invalid server token fails with `wallet_http_auth_not_configured` before revealing the configured address or contacting RPC. An unauthorized request fails with `wallet_read_unauthorized`. Responses use `Cache-Control: no-store`. The token protects the association between this operator and its configured address; the underlying blockchain remains public.

## Proposed receipt and transaction evidence station

The next phase would build a separate evidence workflow around this foundation. The following is a design plan, not an implemented collector or a claim of operating revenue:

1. **Define the station and client.** Identify the old phone's supported software and storage, intended collection workflow, and connectivity requirements. Evaluate solar power and Starlink against the actual equipment and site before choosing infrastructure. This repository change does not provision that equipment or establish its operating cost.
2. **Capture authorized evidence.** Design receipt/photo upload, original-file retention, timestamps, source identifiers, access controls, and an offline queue. Keep private financial documents outside a public repository. OCR and extraction would need a separate implementation with human correction.
3. **Add transaction records deliberately.** Introduce explicit history sources and provenance before matching transactions to receipts. Current ETH balance snapshots are observations, not transaction histories or proof of a payment's purpose.
4. **Prepare review candidates.** Organize documented expenses and potential deduction questions for appropriate review. Separately collect official grant program requirements, deadlines, and supporting evidence for a reviewer. A candidate label would not establish deductibility, grant eligibility, an award, or payment.
5. **Keep execution separate.** Require explicit authorization and deployment review for any later submission, payout, account connection, or production rollout. The current reader creates none of those permissions.

## Implementation references

- [Shared wallet reader and configuration](../lib/skygrid-watch-only-wallet.mjs)
- [Command-line reader](../scripts/skygrid-wallet-read.mjs)
- [HTTP handler](../api/wallet/watch-only.mjs)
- [Local runtime router](../scripts/skygrid-local-runtime-router.mjs)
- [AgentKit factory](../src/agentkit/create-skygrid-watch-only-agentkit.mjs)
- [Wallet tests](../tests/skygrid-watch-only-wallet.test.mjs), [HTTP tests](../tests/skygrid-watch-only-api.test.mjs), and [AgentKit tests](../tests/skygrid-watch-only-agentkit.test.mjs)
- [Repository security boundaries](../SECURITY.md)
