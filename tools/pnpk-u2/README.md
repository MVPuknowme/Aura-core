# PNPK XML u=2 · Offline lab

**SKYGRID Protocol (skygrid-protocol.net)**
SKYGRID Emergency Data On-Ramp · Aura-Core · controlled pilot

Two disposable Ed25519 keys acknowledge the same synthetic transaction preflight. The validator returns the exact original JSON once both signatures, local policies, timestamps and first use pass. All outcomes keep execution, wallet signing and broadcast disabled. This is a proposed XML profile for the lab.

## Run locally

Use a trusted local folder with Node 24, Python 3.12, SQLite support and the two Python packages listed in `requirements.txt` already available. The test report records the exact versions used. Runtimes and binary dependencies are separate from this repository. If you have an offline wheel directory containing these packages and their dependencies, you can install them with `python -m pip install --no-index --find-links ./wheels -r requirements.txt`. No install step is run by the tool.

From the repository root, run `npm run pnpk:u2:test` for the full suite. For the commands below, change to `tools/pnpk-u2` and use `python3` in place of `python` where needed.

```powershell
python -B run_tests.py
python -B pnpk.py demo trial
python -B pnpk.py verify trial/receipt.xml --context trial --ledger trial/seen.sqlite3 --extract trial/restored.json
python -B pnpk.py verify trial/receipt.xml --context trial --ledger trial/seen.sqlite3
```

Use a new directory for each demo. Verify within **120 seconds**. Expect `DEMO_READY`, then `VERIFIED_ONCE`, then `REJECTED` with reason `REPLAY` and exit 2. The last rejection is intentional. A late check reports `OUTSIDE_WINDOW`. The restored JSON matches the original receipt byte for byte. The command line uses the system clock and has no expiry override.

The demonstration launches two local Python processes. Each creates one disposable key in memory, provides only its public pin, independently checks the inputs and returns its own signed ACK over a pipe. The parent packages the two ACKs. Private keys are never written to disk. Test code also generates throwaway keys in one process to exercise invalid combinations.

## Use the adapter

Run these from the same folder to assemble the saved examples without using any keys.

```powershell
python -B pnpk.py pack samples/fixed rebuilt.xml
python -B pnpk.py init local.sqlite3
```

`pack` reads exchange.json, receipt.json, sender-ack.json and receiver-ack.json. It only packages and checks XML structure. Its output status is `PACKAGED_UNVERIFIED`. Use `verify` with an independent local context and an initialized ledger for acceptance. Use one persistent ledger for a verification domain. A different or restored ledger has different replay history.

The fixed positive sample has a historical test window on December 23, 2026 from 18:00:00 UTC through 18:01:59.999 UTC. Its companion negative samples omit the receiver or contain a bad receiver signature. Run the suite to verify all three under the fixture clock. Only the test harness supplies a fixed time. Generate a new demo for real-clock testing.

### Python API

- `prepare(raw, ctx, exchange_id)` validates a synthetic v1 preflight and returns its exchange fields. Use `secrets.token_hex(16)` for a fresh ID.
- Each signer calls `acknowledge(role, key, raw, ctx, exchange_id)` with its own disposable key. Roles are `sender` and `receiver`. Acknowledging requires the matching pinned key.
- `assemble(exchange, raw, sender_ack, receiver_ack)` creates XML. Treat its output and the result of `unpack(xml)` as untrusted.
- `verify(xml, context(trusted_directory), ledger)` returns the saved JSON bytes only after accepting and recording first use. A rejection raises `Reject`. Treat any exception as a block. Never expose test clocks to untrusted input.

`context` reads four files under operator control. The expected unsigned transaction is in transaction.json, the transaction policy in policy.json, the synthetic JSON runtime policy in runtime.pnpk, and the two expected IDs and public keys in trust.json. The demo generates its own trust file for convenience. Never accept replacement pins or policies from the party submitting XML. Separate keys establish possession of the pinned credentials. A single machine simulating both roles cannot establish independent human ownership or organizational authority.

CLI exit 0 means the requested operation finished. Only `VERIFIED_ONCE` means acceptance. Exit 2 means rejected. Exit 1 signals local failure. If extraction fails after commit, `VERIFIED_EXPORT_FAILED` leaves the receipt consumed. Output paths must be new. Use trusted local paths, a trustworthy clock and private filesystem permissions.

## What is signed

The XML contract is in [pnpk-u2.xsd](pnpk-u2.xsd). The default namespace is `urn:skygrid:pnpk:u2:1`. The exact root profile fixes u=2, version 1, synthetic=true, controlled_pilot, fail_closed and executionAllowed=false. The XSD enforces one ordered pair of ACK elements. Code enforces identity, key, digest, time, signature and replay rules.

1. Preserve UTF-8 receipt bytes as canonical padded Base64. Aura-Core checks its canonical receipt hash and the supplied transaction and policy hashes. The XML also binds SHA-256 of the exact JSON bytes and the exact runtime policy bytes. A change in JSON spacing alone invalidates this wrapper.
2. For each role, pin the lowercase ASCII ID and SHA-256 fingerprint of its 32 raw Ed25519 public key bytes. Require distinct IDs and distinct keys. The party IDs represent receipt signers and do not establish wallet ownership.
3. Hash the compact JSON object `{"domain":NS,"profile":PROFILE,"exchange":EXCHANGE}`. PROFILE and EXCHANGE are the XML attribute maps with string values, excluding namespace declarations. The fields include the 128-bit exchange ID, both parties and fingerprints, creation, expiry and five digests. SHA-256 values use the prefix `sha256:` followed by 64 lowercase hexadecimal digits.
4. Each role signs the compact JSON object `{"domain":NS+"/ack","role":ROLE,"acknowledgement":ATTRS}`. ATTRS comprises party, exchangeHash, at, decision and algorithm as strings. The signature is the element's text in canonical Base64. For these two signing objects, use recursively sorted ASCII field names, ASCII string values, no spaces or newlines, and JSON separators comma and colon. See `compact`, `exchange_hash` and `message` in pnpk.py. This is an application-specific detached signature format. It does not implement XMLDSig.
5. Enforce creation ≤ each ACK ≤ verification time < expiry. Enforce a positive lifetime at most the policy TTL and 120 seconds. The two ACKs need no relative ordering. Recheck freshness under the SQLite write lock. Store only exchange ID, receipt hash, exchange hash and acceptance time. Unique constraints cover both ID and canonical receipt hash. An invalid attempt does not reserve a receipt.

## Input and trust boundaries

- The XML reader accepts a bounded ASCII subset of UTF-8, optionally with the exact UTF-8 declaration used in the schema. It rejects markup declarations, entities and character references, processing instructions, comments, CDATA, non-default namespaces and extra attributes. DTD loading, entity expansion, network resolution, decompression, recovery and huge trees are disabled. A resolver refuses external resources. No XInclude, stylesheet or remote schema is processed. Only the local XSD is loaded.
- Limits are 100,000 bytes for XML and 65,536 bytes per JSON input. Use ordinary UTF-8 JSON objects with unique keys and safe integer numbers. Base-unit amounts remain strings. There is no automatic fallback from missing XML signatures to plain JSON.
- The runtime-policy JSON validator remains separate from the v1 transaction receipt verifier. An existing unsigned v1 receipt remains usable by its original JSON consumer. The XML profile requires a passing decision and all execution flags false. It never upgrades a blocked decision.
- The trusted domain includes the local code, XSD, Node and Python installations, operator inputs, clock and ledger. The ledger protects first use only where verifiers share that database. Protect against deletion, rollback and replacement. This exercise makes no provider, payment, deployment, settlement, wallet or live identity claims. It does not redo a real simulation, attest real-world events or provide a production key registry.

## Reproduce the results

On Linux with libseccomp.so.2, run the stricter launcher to compare with the portable runner.

```bash
python3 -B run_tests.py > /tmp/u2-portable.txt
python3 -B offline_linux.py > /tmp/u2-isolated.txt
tail -n +2 /tmp/u2-isolated.txt | diff -u /tmp/u2-portable.txt -
```

The Linux launcher applies inherited syscall restrictions to the test process and children. It fails if the restrictions cannot be installed. The portable runner uses the same local fixtures and tests without that OS-specific restriction. Version lines, line endings and the launcher header can differ across machines. Fresh keys and IDs vary. The report contains test names and outcomes so it can be compared across runs.

## Aura-Core integration

The [runtime validator](../../scripts/validate-pnpk.mjs) checks the supplied synthetic runtime fixture, including the network integrity and emergency mock policies. The [Node adapter](bridge.mjs) uses the existing [transaction library](../../lib/pnpk-transaction-preflight.mjs) to verify the original receipt against local inputs. No provider is configured. The fixture generator supplies an in-memory test double.

The suite includes the [existing transaction tests](../../tests/pnpk-transaction-preflight.test.mjs) and u=2 tests. It does not invoke post-build, deployment or a live service. This tool is opt-in. For the JSON-only path, see [transaction preflight](../../docs/pnpk-transaction-preflight.md).

## Offline evidence v4: 1auth / PNPK=2

The `pnpk.evidence.v4` configuration separates **1auth** (SKYGRID Protocol's application-level authentication label) from **PNPK=2** (the evidence validation layer). Coinbase's provider-side OAuth2 and scoped permissions remain required; 1auth does not replace, disable, or bypass them.

This separate opt-in evidence profile is not the signed `urn:skygrid:pnpk:u2:1` exchange schema above. It never accepts an XML `RECEIVED` label or a bare return value as verification, and it cannot grant read-write wallet access. The exact configuration requires `u="2"`, `expected_return=2`, read-only, and fail-closed HOLD. No live provider transport, trust registry or credential handler is installed.

From the repository root:

```bash
npm run pnpk:v4:test
python -B tools/pnpk-u2/evidence_v4.py tools/pnpk-u2/evidence-v4.xml
# Optional: inspect a private local binary Safari archive; never commit the archive.
python -B tools/pnpk-u2/evidence_v4.py tools/pnpk-u2/evidence-v4.xml --archive /path/to/private.webarchive
```

A successful local inspection returns exit 0 with `authorization_gate: HOLD`, `provider_return: null` and `return_match: NOT_VERIFIED`. Exit 2 means rejected input. The optional archive check reports a SHA-256 and static client error observation, not authenticated provider evidence. OAuth query values and other archived content are not emitted. No wallet signing, transaction broadcasting, provider account changes, or financial authorization is supported. A future live flow requires an independently authenticated response bound to the request, verified scopes and policy, and operation-specific authority.

The isolated standard-library tests use only synthetic archives. Current signed U2 and transaction validators are unchanged.
