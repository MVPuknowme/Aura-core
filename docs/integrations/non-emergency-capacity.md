# Non-emergency capacity selector

SKYGRID Protocol (skygrid-protocol.net), Aura-Core; owner Michael Vincent Patrick.

MVP-75 was auto-canceled for inactivity. The existing collection draft used manifest
flags as scores without an emergency or PNPK gate. It now calls
`selectNonEmergencyCapacity` from `lib/autodrill-non-emergency-capacity.mjs`.
The existing `eth:collection:draft` command remains the entry point. No API route,
production routing, wallet integration or resource executor is added.

A request has `id`, `mode: non_emergency_capacity`,
`intent: help_ethereum_non_emergency`, `action: recommend|draft`, integer epoch-ms
`at` and `until` (at most 120 seconds), `locations`, and `pnpk`.
Each location has an ID, lane, `authorized: true`, and `status: observe_only`.
The old `device_compute_proof_only` lane aliases `device_compute`.

## Operator context

The CLI reads an optional local JSON context from `SKYGRID_ETH_CAPACITY_CONTEXT`.
Keep this file under operator control, separate from the submitting manifest.
Without context, the sample manifest produces HOLD. No approvals are fabricated.

The operator must provide both `emergencyActive: false` and one
`emergencyEvidence` observation. A legacy flag alone yields HOLD. The local
`policy` must include `schema: skygrid.non-emergency-capacity-policy.v1`,
`allowed_lanes` and a pinned `emergency_source`. The source is part of the
policy hash, so old ACKs without that pin cannot be reused. Each of
`parties.sender` and `parties.receiver` supplies an `id` and pinned Ed25519
public PEM `publicKey`.

For example, this **synthetic fragment** omits pins for the two parties and
cannot authorize a review by itself.

```json
{
  "emergencyActive": false,
  "emergencyEvidence": {
    "source": "dispatch-test",
    "verified": true,
    "active": false,
    "at": 1790000000000,
    "until": 1790000030000
  },
  "policy": {
    "schema": "skygrid.non-emergency-capacity-policy.v1",
    "allowed_lanes": ["base"],
    "emergency_source": "dispatch-test"
  }
}
```

Use exactly those five observation fields. The source ID must match the pin
and contain 1–80 ASCII letters, digits, dots, underscores or hyphens.
`verified` must be true and both activity indicators must be false. Either
active signal takes priority. Missing, malformed, contradictory, unverified,
future or expired evidence yields HOLD with no recommendations or drafts.
The observation and expiry are nonnegative safe integer Unix milliseconds.
Require `at <= now < until` and `0 < until - at <= 120000`. The maximum
matches the request and equipment-proof limits. Shorter windows are valid.
Only the library's trusted clock or system time determines freshness.

The selector checks before reading the request and again before returning
rankings. A changed observation, clock rollback, expired request or expired
equipment proof during review discards partial results. The selector checksum
covers the observation digest, observation time, expiry and final check time.
For REVIEW_ONLY plans, `review_valid_until` is the earliest expiry of the
observation, request and any included equipment proofs. Discard the plan at
that instant or whenever an emergency arises. Re-evaluate for every review.

The trusted upstream reader must authenticate the source, reconcile any
conflicts and supply the original observation time. Never refresh timestamps
on cached state. The CLI reads one operator-controlled file snapshot per run.
It cannot authenticate a feed, observe later file changes or prevent an
operator from falsifying the file. The ACKs bind the request and source
policy. They do not attest the live observation.

The `pnpk` object requires numeric `u: 2` and exactly two `acks` with `payload`
and Base64 `signature`. Each payload includes `schema: skygrid.capacity-ack.v1`,
`role`, `party`, `request_hash`, `policy_hash`, `decision: REVIEW_ONLY`, `at`, `until`.
The request hash covers the whole request except `pnpk`; the policy hash covers the
local policy. `capacityDigest` prefixes SHA-256 with `sha256:` and recursively
sorts object keys. `capacityAckMessage` encodes recursively sorted JSON as UTF-8.
The public keys and IDs must both differ. This new capacity ACK profile is separate
from the unchanged transaction-only PNPK XML lab; it cannot consume those XML receipts.
Repeated review within the short window is allowed; this is no execution grant.
No signing helper is exposed by the CLI. Tests generate disposable synthetic keys only.

## Recommendations and drafts

Base and Scroll score 90; observational/status/quote lanes score 70; equipment
resource drafts score 60, with ID as a deterministic tie-breaker. These are review
preferences, not live measurements, economic value or earnings. Value remains
`UNVERIFIED`. Ethereum mainnet is always observe-only and USDC quote-only.
Cloudflare and AWS status lanes are supported. Vercel is deliberately excluded
under the owner's existing removal directive; unknown lanes fail closed.

Equipment requires operator-verified local proof in `ownerProofs[location.id]`:
`verified: true`, `location_hash` equal to `capacityDigest(location)`,
`local_opt_in: true`, `off_switch_available: true`, and fresh `at` / `until`.
The trusted proof producer is external to this change; a path or notes string is
not proof. No local worker is started. `draft` produces inert resource records;
`recommend` never creates resource drafts. Execution remains false even with all
review gates passed. Unknown or active emergency state yields HOLD before ranking.

Results are JSON suitable for a proof packet. `receipt_hash` checksums the selector
plan only, excluding the CLI's compatibility `collection_draft` view. It is not a
signed PNPK attestation. No Airtable, Linear or Postman upload occurs at runtime.

## Offline validation

The no-signing subset runs on Node 24 without a dependency install.

```sh
node --test --test-name-pattern='^freshness ' tests/autodrill-non-emergency-capacity.test.mjs
node --test tests/autodrill-regional-lease-fabric.test.mjs tests/pnpk-transaction-preflight.test.mjs
```

The full selector suite also generates disposable Ed25519 test credentials
and signs synthetic ACKs. It covers successful review and mid-review changes.

```sh
node --test tests/autodrill-non-emergency-capacity.test.mjs
```

The original MVP-75 TAP and validation JSON predate the freshness gate.
They only document the earlier run.
