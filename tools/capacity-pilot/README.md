# SKYGRID capacity and analytics pilot

This local operator console brings together two decisions. Which approved device or server could cover an outage or compute request? Which buyer has the highest eligible bid for a licensed aggregate report? All built-in equipment, licenses, prices, buyers and funds are fictional. The software cannot move traffic, sign a wallet transaction or execute a sale.

## Start locally

Use Node.js 24.x. From the extracted package root or `tools/capacity-pilot` in Aura-Core, run one of these commands.

```powershell
.\scripts\start-capacity.ps1
```

```sh
node server.mjs
```

Open [device and server planning](http://127.0.0.1:3010/) or [analytics credits](http://127.0.0.1:3010/markets.html) on the same computer. Stop with Ctrl+C. The service binds only to loopback and uses no cloud account. Do not forward its port. The Wi-Fi demo can remain on 3000.

1. Start with the first device and four hours. Choose a primary outage and inspect the proposed backup and second standby. Unknown primary health or total loss puts the request on hold.
2. Try extra CPU, RAM, storage or a GPU. The planner requires one eligible machine to satisfy the entire request. It uses separate regions and failure domains for standby placement. Simulated observations must be at most five minutes old. Health must be at least 95 and latency at most 250 ms.
3. Open the analytics page and compare bids for a regional weather report. The simulation picks the highest eligible gross bid. It grants a single report entitlement in the local session, then refuses repeats. Try an expired report, missing rights, no buyer or a price below the seller's floor.
4. Download the unsigned PNPK receipt. Check it with `node scripts/verify.mjs path-to-receipt.pnpk`. The verifier checks the envelope and SHA-256 integrity. It also replays capacity decisions from the same code version. A checksum cannot verify a license, permission, a buyer's funds or delivery.

## Owner equipment and shared capacity

The local console uses simulated inventory. On equipment you control, the optional command below records a private snapshot for review. Change `device` to `server` for a server. Run from the filesystem being assessed. Use a new filename.

```powershell
node scripts/owner-draft.mjs --owner-review device "$HOME/skygrid-owner-review.pnpk"
```

The estimate uses at most half the available CPU threads, half of free RAM and one quarter of total RAM. For the current disk, it keeps at least 100 GB free and caps shared storage at half of free space. It assumes zero available GPUs until independently measured. Operating system measurements may overstate container limits. There is no hardware ID, enrollment, background job, disk allocation or offer publication. Verify idle time, hardware ownership, opt-in, stop controls, capacity, expiration, metering, operator approval and a separate activation grant before relying on an offer.

Time tiers are 1, 4, 12 and 24 hours. Baseline demand is two threads, 2 GiB RAM and 25 GB of storage. The preview uses the existing Aura-Core shared-capacity planner with zero upfront rent. For hypothetical gross receipts, the SKYGRID share is 350 basis points rounded down to cents. The capacity owner gets the remaining cents. Actual recognition requires verified service delivery, an approved invoice and a bound revenue-event receipt. All pilot billing is zero.

## Review your own reports

Any category can be described with a short code and aggregate metadata. Keep source data and private identifiers outside this tool. A document digest does not establish a commercial license. A price on an exchange does not establish demand for data. The only source of a report price is a matching bid.

Create a fictional input, view it and review it within 45 seconds before its bids expire.

```powershell
node scripts/sample-report.mjs sample.json
node scripts/translate.mjs sample.json sample-review.pnpk
```

The report describes a product code, category, SHA-256 of the published report, SHA-256 of the license, aggregation flag, consent and commercial-use flags, quality from 0 to 100, gross reserve in USD cents and observation and expiry times in Unix milliseconds. A bid must reference the identical category, report digest and license digest. Supply a distinct pseudonymous buyer code per bid, price in cents, minimum quality, funding flag and observation and expiry times. A bid must be at most one minute old and the report at most 24 hours old. There are at most 64 bids per request. These inputs are declarations. **Every external input remains on settlement hold**, even when the best proposed price can be calculated.

For automatic local review, create two private folders outside the checkout. Put completed JSON files directly in the first folder. The following command reads them every 15 seconds and writes a checksum-named receipt to the second. Stop with Ctrl+C. Omit `--watch` for one batch. Use an operator-controlled directory with at most 256 files up to 64 KiB each. Incomplete or malformed inputs are rejected. Retries do not overwrite earlier reports. Different bid inputs produce different reviews of the same report.

```powershell
$inbox = Join-Path $HOME '.skygrid/analytics-in'
$outbox = Join-Path $HOME '.skygrid/analytics-review'
New-Item -ItemType Directory -Force -Path $inbox,$outbox | Out-Null
node scripts/inbox.mjs $inbox $outbox --watch
```

Add `--live-eth` to either review command to request a public Coinbase ETH-USD ticker. This transmits no report or account details. The tool converts the indicative owner share using an ask rounded up to cents and truncates to whole wei. It ignores trading fees, slippage, gas and taxes. If a fresh quote cannot be validated the ETH estimate is unavailable. With no flag, the local file reviewer makes no exchange request. The web page always uses a clearly labeled synthetic rate.

## Reproduce the checks

```sh
node --test "tests/*.test.mjs"
node ops/check-ops.mjs
node scripts/drill.mjs --out evidence
node scripts/market-drill.mjs --out market-evidence
node scripts/verify.mjs market-evidence/mock-weather.pnpk
```

Both drill paths must be new. The market batch simulates one entitlement per qualified sample automatically. An entitlement is access to one aggregate report. It cannot be redeemed for ETH or OpenAI usage. A separate [local EVM test](credits/README.md) compiles the Vyper example and checks one-time grants in volatile state. It has no RPC, account connection or transferable asset. Use only synthetic proofs with that test.

The [OpenAPI contract](openapi.json) covers four local operations. The standalone release includes a TypeScript Fetch SDK in `sdk/`. Rebuild with Java 21 and the [OpenAPI Generator](https://openapi-generator.tech/docs/installation/) CLI JAR from the pinned 7.28.0 Python distribution. The helper checks its hash before running the generator.

```sh
node scripts/generate-sdk.mjs /path/to/openapi-generator-cli.jar new-sdk
```

The [operations guide](ops/README.md) describes an optional local editor and an unconfigured validation-only AWS template. No secrets, private tracker data or live infrastructure are required. Keep real equipment data, customer reports, keys, account credentials and generated receipts outside source control.
