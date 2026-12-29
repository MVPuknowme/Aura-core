# SKYGRID V2Ray Production Ingest

Status: pinned-snapshot read-only ingest, receipt-first, fail-closed.

## Recovery from upstream feed corruption

The default source is the immutable upstream revision
`8a01d90f48a5432b174c714efbc3181903ecf578` (committed September 20, 2026,
15:30:12 UTC), containing 7,617 scheme-accepted entries. Its required SHA-256 is
`abea0ee15ae8e6c7f94ecf6cbc98a02ec7f143a1b0be157ae215d169bcf60936`.
The retrieved tracking feed contained binary-like data after its five metadata
headers. Changing routes cannot repair those bytes. No malformed records are
skipped or converted into accepted entries.

Each scheduled run revalidates this same snapshot; a passing run does **not**
prove the latest upstream feed is healthy or that these proxy nodes still work.
Receipts label the source `pinned_snapshot` and include its revision and original
commit time, separately from the receipt creation time. A digest mismatch fails
before any success receipt is written. There is no automatic fallback.

To promote a newer snapshot, validate the complete candidate feed, review its
origin and counts, and update the revision, digest, commit time, and this document
together in a PR. Only the reviewed revision is allowlisted, not arbitrary SHAs.
The existing `main`/`master` source options remain available explicitly for
diagnosis; their receipts are labeled `tracking_branch` and malformed input
still fails closed:

```powershell
node scripts/skygrid-v2ray-ingest.mjs --source=https://raw.githubusercontent.com/barry-far/V2ray-Config/main/All_Configs_Sub.txt
```

This integration consumes the public `barry-far/V2ray-Config` subscription feed as **untrusted network data**. It validates structure and protocol schemes, computes a SHA-256 digest, and emits a PNPK-style receipt. It does not connect to any listed proxy node.

## HTTP rate limits and bounded retries

The December 1, 2026 scheduled run failed with HTTP 429 after its syntax and
contract tests passed. The preceding scheduled run succeeded at the same code
revision. HTTP 429 is an upstream rate-limit response; it does not show that the
downloaded feed failed validation, because that response supplies no accepted
feed to validate.

The remote reader retries HTTP 429 and temporary HTTP 500, 502, 503, and 504
responses at the same allowlisted URL, with these limits:

| Control | Behavior |
|---|---|
| Attempts | At most four requests in one invocation. |
| Request timeout | At most 15 seconds per request, shortened when the remaining overall budget is smaller. |
| Overall remote-read budget | 120 seconds. The workflow also caps the live ingest step at three minutes. |
| Backoff | 5, 10, then 20 seconds, with up to one additional second of positive jitter. |
| `Retry-After` | Accept integer delay seconds or an HTTP date; wait at least the valid server-requested delay. |
| Excessive server wait | Fail without sending an early retry when the requested wait cannot fit the remaining budget. |
| Other failures | Non-retryable HTTP errors, network/redirect errors, source-policy failures, and content/digest failures remain terminal. |

Every failed response is released before another attempt. Retry messages report
only status, attempt number, and planned delay; they do not print response bodies
or proxy endpoint contents. Exhausting the retry budget exits nonzero and does
not write a new success receipt. A subsequent successful response still has to
pass the existing whole-feed validation, `--min-configs=1`, and pinned digest
check. Retries never select an alternate source or an older cached receipt.

The `Retry-After` formats and semantics are defined by
[HTTP Semantics, section 10.2.3](https://www.rfc-editor.org/rfc/rfc9110.html#section-10.2.3);
the rate-limit response is defined by
[RFC 6585, section 4](https://www.rfc-editor.org/rfc/rfc6585.html#section-4).

## Production boundary

The scheduled workflow runs every 15 minutes with `contents: read` only. No repository write permission, deployment credential, wallet capability, or cloud secret is required. Pull requests run syntax checks and synthetic contract tests only; they skip the live fetch and receipt upload. Scheduled runs, manual dispatches, and matching pushes to the `MVPuknowme` branch retain the live ingest. Pull-request concurrency groups are separate from the shared live-ingest group so test runs cannot displace queued upstream checks.

The ingest explicitly blocks authority for:

- proxy activation
- OS route or DNS changes
- device discovery, Wi-Fi probing, or Bluetooth probing
- wallet signing or transaction broadcasting
- private-data movement

A feed containing an unsupported or malformed URI scheme fails closed. Receipts contain aggregate counts and hashes, not proxy credentials or raw endpoint URIs.

## Commands

Validate a checked-out feed locally:

```powershell
node scripts/skygrid-v2ray-ingest.mjs --file=All_Configs_Sub.txt
```

Run the production allowlisted fetch:

```powershell
node scripts/skygrid-v2ray-ingest.mjs
```

Receipt path:

```text
artifacts/pnpk/v2ray/skygrid-v2ray-ingest-receipt.json
```

## Promotion rule

Passing this ingest gate means the public feed was syntactically accepted at the recorded digest. It does **not** mean the listed nodes are trustworthy, reachable, authorized for sensitive traffic, or approved as SKYGRID transport. Any future node activation requires a separate authorization and network-safety gate.
