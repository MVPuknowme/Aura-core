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

Context includes `emergencyActive` (must be exactly false), `policy` with
`schema: skygrid.non-emergency-capacity-policy.v1` and `allowed_lanes`, and
`parties.sender` / `parties.receiver`, each containing `id` and a pinned Ed25519
public PEM `publicKey`. The library also accepts an operator-supplied `clock`.
An upstream authoritative emergency-state reader must refresh the local context;
this offline selector does not probe emergency state or attest freshness of that reader.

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

Run with Node 24 and no dependency install:

```sh
node --test tests/autodrill-non-emergency-capacity.test.mjs tests/autodrill-regional-lease-fabric.test.mjs tests/pnpk-transaction-preflight.test.mjs
```

The TAP evidence is in `artifacts/pnpk/proofs/MVP-75-offline-tests.tap` and its
provenance is in `MVP-75-validation.json`. The run uses local fixtures only and
performs no provider calls, wallet signing, transaction broadcasting or device activation.
GitHub CI and production deployment are separate, unverified outcomes.
