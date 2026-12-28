# SKYGRID Protocol (skygrid-protocol.net) digital ATM settlement review

The SKYGRID Emergency Data On-Ramp runs in controlled pilot mode. The operator
can assess a redacted observation or rehearse one Stripe USD payout to a test
bank. The command never requests credentials, contacts a provider, changes
payout settings, or signs. All results are HOLD (exit 2), including a complete
test. The existing ATM balance probes and Allbridge restrictions are unchanged.

## Check readiness

Run with Node 24 from the repository root. A redacted example follows.

```sh
echo '{"payoutsEnabled":true,"availableUsdMinor":0,"schedule":"monthly","standardDestination":true,"depositoryObserved":false}' | node scripts/atm-settlement.mjs assess
npm run atm:test
node scripts/validate-pnpk.mjs
```

Use one observation per bank. The optional requestedUsdMinor is a positive
integer in cents. Treat all observations as untrusted summaries. A pending
balance, a bank label, an account suffix or a brokerage link cannot establish
eligibility. The operator must check for duplicate automatic payouts. This
pilot holds automatic schedules to avoid racing a second payment. It never
changes an existing schedule. Provider-managed payouts run independently of
these local checks.

## Rehearse a single settlement offline

The executable examples in tests/atm-settlement.test.mjs generate disposable
test keys for each role in memory. They exercise both bank choices, verify the
exact encoded request digest, and match a simulated posting. To use private
test fixtures on a trusted host, configure absolute paths outside the checkout.

```sh
export SKYGRID_ATM_TEST_CONTROL=/private/atm/test-control.json
export SKYGRID_ATM_TEST_JOURNAL=/private/atm/test-journal.sqlite
node scripts/atm-settlement.mjs review < /private/atm/draft.json
node scripts/atm-settlement.mjs rehearse < /private/atm/approved-test.json
```

Use an operator-owned directory, a read-only control file and one pre-created,
private, persistent SQLite file. Never commit these files. Keep raw provider
responses, account numbers, routing numbers and private keys out of the input.
Receive the active registry and binding from the operator, outside stdin.
The test control consists of the following fields.

- `registry` has exactly sender, receiver and owner entries with an id and an
  Ed25519 SPKI publicKey PEM. Remove revoked keys before use. Enrollment and
  independent identity checks happen outside this program. Different keys
  alone cannot prove independent custody.
- `binding` has mode test, account, destination, bank, accountHash,
  ownershipProof, validUntil and limit. Use an exact Stripe account ID and
  bank token, a bank name of chime or sofi, a private account commitment,
  a separate ownership-evidence digest, a Unix expiry and a per-request cap
  in USD cents. Keep secrets in the operator's secrets manager.

The top-level draft fields match fixture() in the settlement tests.

| Field | Input contract |
| --- | --- |
| account | Minimized US test account with payouts enabled, manual schedule and an exact external USD bank supporting standard payouts. External status new requires the independent binding. |
| balance, balanceSource | Test balance with a single USD available row and sufficient card funds. Record the account ID used for that read in balanceSource. |
| bank | Bank name, institution ID, accountHash, depository type, checking or savings subtype, usd currency, consent and observedAt. Use a protected opaque reference for the commitment. |
| ledger | Source account, posted invoice and receipt hashes, usd currency, gross, holds, withdrawn, capacityOwner (founder or partner) and observedAt. Holds include reserves and other obligations. |
| amount, nonce | Positive integer cents and a fresh 16-byte random nonce in lowercase hex. |
| observedAt, issuedAt, expiresAt | Unix seconds. All observations must precede or equal issuance and remain less than 120 seconds old. Exchange validity is at most 120 seconds. |
| approvals | Ordered array of test acknowledgments, initially empty. |

Use sha256: followed by 64 lowercase hex digits for each digest. Test ledger
inputs are assertions covered by both signatures. The program does not
authenticate a bank statement, an invoice, or a provider response by itself.
For a partner-owned lease, the attributable amount is floor(gross × 350 / 10000).
For founder-owned capacity, count gross once. Subtract holds and prior withdrawals.
This pilot consumes one invoice and receipt per rehearsal and has no partial
payout ledger or aggregate balance reservation.

## PNPK u=2 and Gate 9

Review the exact fields returned by review. The hash covers those fields in
the order emitted by challenge(), including the local runtime policy. An
external test signer uses approvalBytes() with routeHash, issuedAt, expiresAt,
role, id, at and prior. Append each {role,id,at,signature} to approvals,
with an integer Unix time and padded base64 signature. The receiver must
acknowledge the exact sender signature. Gate 9 verifies the separate owner's
signature over both earlier acknowledgments. Re-run review after each step.
No production owner challenge is issued. Missing or expired evidence stops
the rehearsal.

After all test signatures pass, rehearse atomically claims the nonce, invoice,
receipt and source snapshot in SQLite, then hashes an inert Stripe request.
The journal prevents replay within that one protected file. An interrupted
claim stays consumed. Investigate it before issuing another draft. The
reconcileRehearsal function requires the journal claim, matching test payout
and independent posted bank fixture. Recheck failures and reversals even
after a synthetic match.

## Production boundary

The runtime policy forbids payment execution and live Stripe access in this
application. No environment flag in this module lifts either restriction.
Production requires an authorized policy and reviewed execution service,
bank-specific payout grant, a funded balance, independent verification of
destination and posted revenue, protected signer enrollment, aggregate
reservation, duplicate checks against automatic payouts and durable
reconciliation. The Allbridge grant cannot authorize a bank payout.

Stripe references for [payout creation](https://docs.stripe.com/api/payouts/create),
[external accounts](https://docs.stripe.com/api/external_account_bank_accounts/object),
[payout status](https://docs.stripe.com/api/payouts/object) and
[scheduling](https://docs.stripe.com/payouts).
