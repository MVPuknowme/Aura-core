# SKYGRID L2 observations

This controlled-pilot collector gives Arbitrum One, Scroll, and MegaETH a common
read-only evidence format. It observes explicitly configured RPC endpoints. Its
verified scope is `rpc_observer`; it does not establish that SKYGRID owns a node,
operates a consensus participant, generated a proof, or earned income.

## Profiles and finality

Official references checked **2026-11-30**:

| Profile | Chain ID / CAIP-2 | Public RPC reference | Finality interpretation |
| --- | --- | --- | --- |
| `arbitrum` | `42161` / `eip155:42161` | `https://arb1.arbitrum.io/rpc` | RPC tags describe batch-data finality; rollup assertion confirmation and withdrawal eligibility require separate evidence. |
| `scroll` | `534352` / `eip155:534352` | `https://rpc.scroll.io/` | Preserve endpoint tag observations. L1 batch commitment and validity-proof verification are separate checks. |
| `megaeth` | `4326` / `eip155:4326` | `https://mainnet.megaeth.com/rpc` | Standard EVM block tags are distinct from mini-block preconfirmations and independent L1 settlement verification. |

These URLs are documentation references, never automatic collection defaults.
Scroll's preference as a settlement network does not grant this observer
settlement authority or alter another chain's finality semantics.

Arbitrum distinguishes full nodes, watchtower validators, and bonded active
validators. Scroll separates execution/follower nodes, sequencing, rollup
submission, and proving. MegaETH distinguishes replicas that apply sequencer
results from full nodes that re-execute and provers that produce fault proofs.
An ordinary RPC response does not prove any of these operator roles.

Sources:

- [Arbitrum network parameters](https://docs.arbitrum.io/chain-info),
  [finality tags](https://docs.arbitrum.io/build-decentralized-apps/troubleshooting-building),
  and [role definitions](https://docs.arbitrum.io/glossary).
- [Scroll network parameters](https://docs.scroll.io/en/developers/),
  [architecture](https://docs.scroll.io/en/technology/), and
  [confirmed, committed, and finalized stages](https://docs.scroll.io/en/technology/chain/transactions/).
- [MegaETH chain ID](https://docs.megaeth.com/developer-docs/rpc/reference/eth_chainid),
  [block selectors](https://docs.megaeth.com/developer-docs/rpc/reference/eth_getblockbynumber),
  [streaming state](https://docs.megaeth.com/developer-docs/overview-2), and
  [architecture](https://docs.megaeth.com/architecture).

## Run locally

Use Node **24.x**. No additional package installation is needed for this collector.

```powershell
# Default: three blocked observations; no network requests.
node scripts/skygrid-l2-observations.mjs

# Configure each intended source explicitly. Source IDs are non-secret labels.
$env:SKYGRID_ARBITRUM_RPC_URL = 'https://arb1.arbitrum.io/rpc'
$env:SKYGRID_ARBITRUM_SOURCE_ID = 'arbitrum-public'
$env:SKYGRID_SCROLL_RPC_URL = 'https://rpc.scroll.io/'
$env:SKYGRID_SCROLL_SOURCE_ID = 'scroll-public'
$env:SKYGRID_MEGAETH_RPC_URL = 'https://mainnet.megaeth.com/rpc'
$env:SKYGRID_MEGAETH_SOURCE_ID = 'megaeth-public'

# Explicit opt-in: sample configured endpoints and write a local report.
node scripts/skygrid-l2-observations.mjs --live --out .skygrid/chain-observations/latest.json

# Equivalent package scripts:
npm run chains:observe -- --live
npm run chains:test
```

Source IDs must match `^[a-z][a-z0-9_-]{0,63}$`. The collector requires HTTPS,
rejects URL user credentials and fragments, and blocks redirects. Provider keys
may live in operator-configured URL paths or queries; do not place keys in source
IDs. Endpoint URLs and raw provider errors are excluded from receipts.

Each chain is independent: missing configuration blocks that observation while
other configured chains can still be sampled. `--out` is an explicit local write;
the ignored `.skygrid/chain-observations/` directory is the recommended destination.
An existing file is never overwritten; use a new filename for each sample.
Keep reports private unless their source labels and metadata have been reviewed
for sharing. This command does not automatically publish reports.
Exit codes are `0` for all three observations passing, `2` for partial/unavailable
results (including the default blocked report), and `1` for CLI/output errors.

## Collection boundary

The command reads `bridge/skygrid-emergency-onramp.pnpk` without editing it.
Before any RPC call, it checks the controlled-pilot, fail-closed policy fields,
an enabled policy switch, health-read scope, and required blocked actions. `preflight.status: passed`
means those local policy checks passed; it is not a signed activation grant.

Only `eth_chainId`, `eth_syncing`, and `eth_getBlockByNumber` are allowed. The
block method accepts fixed hexadecimal numbers or `latest`, `safe`, `finalized`,
always with full transaction objects disabled. Unknown methods are rejected
before transport. Signing, broadcasts, payments, asset movement, provisioning,
and production switching remain outside this module's authority.

The collector checks chain identity before accepting telemetry, reads older
finality tags before the moving head, rereads that head by its exact number,
and checks chain identity again. It records same-height hash disagreements,
inconsistent tag ordering, reported syncing, and stale heads. These checks
detect some inconsistent responses; they do not independently authenticate a
provider or verify the chain's consensus.

## Receipt and report fields

Individual receipts use `skygrid.l2-observation.v1`; the combined report uses
`skygrid.l2-status.v1`. The [receipt JSON Schema](../schemas/skygrid-l2-observation.schema.json)
defines fields and types; cross-field and live evidence checks occur in code.

| Field | Meaning |
| --- | --- |
| `chain`, `identity` | Configured chain, reported ID, and the second identity check. |
| `source` | Non-secret source label, `rpc_endpoint`, `rpc_observer`, ownership `not_verified`. |
| `collector.source_hash`, `preflight.policy_hash` | Hashes of local collector source and the checked runtime policy. |
| `head`, `sync`, `finality.safe`, `finality.finalized` | Separate observation status, time, normalized value, and failure code. |
| `head_age_seconds`, `head_freshness`, `head_consistency` | Age, freshness threshold result, and exact-head reread result. |
| `finality.consistency`, `finality.consistency_scope`, `finality.assurance` | Consistency of `reported_block_fields_only`; assurance remains `provider_reported_only`. |
| `settlement`, `consensus_participation` | Remain `not_verified` without a dedicated evidence adapter. |
| `rewards` | `not_observed`, with `amount`, `asset`, and `provenance` all `null`. |
| `started_at`, `observed_at`, `expires_at` | Collection window and receipt freshness boundary, in UTC. |
| `failures`, `limitations`, `authority` | Stable failure codes, interpretation limits, and disabled execution capabilities. |

Receipt status is `blocked`, `unavailable`, `observed`, or `degraded`. `observed`
means the mandatory endpoint checks succeeded; it does not mean every optional
tag was available. Each optional observation reports `not_observed`, `observed`,
`unavailable` (null result), `unsupported` (explicit unsupported-method code), or
`error`. Malformed or invalid-parameter optional results degrade the observation;
unsupported tags or null results remain explicitly missing. With no observed
finality tags, consistency remains `not_checked`. A missing tag is never
replaced by `latest`. Aggregation reports `observed`, `partial`, or `unavailable`
and includes counts of all four receipt statuses.

Block heights and sync quantities are decimal strings; `number_hex` preserves
the canonical RPC quantity. Do not convert them to JavaScript `Number`. Defaults
are an 8-second request timeout, a 1 MiB response bound, a 180-second head-age
threshold, 15-second future-clock tolerance, and a 120-second receipt lifetime.

`receipt_hash` and `report_hash` are SHA-256 over canonical JSON excluding the
hash field itself. They detect changed content against a trusted digest; they
are not signatures, proof of provider truth, proof of payment, or PNPK execution
grants. `checkObservationIntegrity` checks checksum and expiry, not ownership or
consensus. Missing reward evidence stays `null`, never inferred from wallet
balances, block production, uptime, service fees, or transfers.

## Verification

The dedicated workflow runs synthetic tests on Node 24 for matching pull
requests, default-branch pushes, or manual dispatch. It makes no live RPC calls
and has no collection schedule. An optional manual live sample is a separate,
ephemeral observation, not deployment. Independent L1 proof/settlement evidence
remains a separate milestone from synthetic tests and live RPC responses.

### Recorded implementation check

Node 24.22.3: **53 synthetic tests passed**. JSON Schema validation passed for
blocked, observed, and degraded fixtures, and all three real endpoint receipts.

The [public RPC sample](../artifacts/pnpk/proofs/skygrid-l2-observations-20261130T231036Z.json)
completed **2026-11-30 at 23:10:36 UTC (3:10:36 p.m. PST)**. These are historical
observations; their 120-second receipt freshness windows have expired.

| Network | Observed head | Optional observations |
| --- | ---: | --- |
| Arbitrum One | 528979178 | `safe` and `finalized` observed; `eth_syncing` explicitly unsupported. |
| Scroll | 36127061 | `finalized` observed; `safe` returned null; syncing reported false. |
| MegaETH | 33283225 | `safe` and `finalized` observed; syncing reported false. |

All three IDs matched and each sampled head remained unchanged on its exact-number
reread. Public source labels and on-chain block data were reviewed before saving
this sample. It establishes a successful collector run against those endpoints,
not SKYGRID node ownership, independent L1 verification, continuous operation,
production deployment, or revenue.
