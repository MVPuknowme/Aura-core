# Emergency lease failover — PNPK mock integration

Skygrid communications preference comes from [Skygrid PR #16](https://github.com/MVPuknowme-aura-core/Skygrid/pull/16), pinned for CI at `f24a6a31dec4f58e9b1214dc0888a1c9698352c4`. Aura-Core imports the reviewed Skygrid evaluator itself, rather than duplicating its reliability thresholds.

The default communications order is cellular → Wi-Fi mesh → ISP → LoRaWAN → satellite → Bluetooth mesh. MQTT is an optional messaging overlay. Low-bandwidth routes are limited to emergency telemetry; no bulk/private workload is used for this mock.

## Mock execution path

1. Generate synthetic collector observations; the Skygrid evaluator authenticates and evaluates them. No radio transmission or hardware discovery.
2. Issue a five-minute, HMAC-bound, mock-only handoff containing the run ID, selected link and exact evaluator report hash. The fixture collector and handoff keys are disposable and independent of production keys.
3. Query independent AWS and Azure HTTP mocks (separate loopback servers by default). In remote mode, only configured private Postman mock origins are allowed.
4. Verify mock-only provider identity, freshness, consent and synthetic offer terms. Prefer AWS if healthy and eligible; use Azure if AWS is down/degraded or its mock capacity is unavailable and Azure is healthy and eligible. An unknown AWS state is held, not called an outage.
5. Build a hash-bound `MOCK_ROUTE_APPROVED` PNPK planning receipt covering the exact edge attestation, provider observation, capacity offer, region, route, time bound and terms. Exercise the existing Aura regional lease planner with internal synthetic fixtures; its internal route authorization is NEVER exposed as a production approval.
6. Return an advisory mock reservation envelope and evidence, not an executed lease or provider failover.

No capacity commitment, device activation, provisioning, network switching, wallet signing, invoice, payout, or actual emergency traffic is performed. Mock runs are non-billable. The production policy remains fail closed and any real activation is separately grant-gated. The real commercial model remains no upfront capacity rent, 3.5% SKYGRID / 96.5% capacity owner on verified operating revenue with invoice and operating receipt. Mock receipt hashes are not signatures from an actual owner or operator.

## Remote mock setup (operator-controlled)

Import `postman/skygrid-emergency-lease-failover.mock.postman_collection.json` into an authorized Postman workspace and configure **private mock** servers from the saved examples. This change provides the collection and read-only caller; it does not provision servers. It is compatible with the existing Postman mock-first practice.

Configure GitHub Actions secrets `SKYGRID_AWS_MOCK_ORIGIN`, `SKYGRID_AZURE_MOCK_ORIGIN` (HTTPS origins ending in `.mock.pstmn.io`, no path/credentials/query), and `SKYGRID_POSTMAN_MOCK_API_KEY`. Prefer two independent mock origins. Do not use production URLs, cloud credentials, or actual capacity-owner data. Each mock request uses a named scenario example and verifies the complete returned synthetic contract; missing or incorrect mocks fail closed.

After review and merge, run **Auto-Drill lease-use reconciliation** on the Aura-Core default branch with `remote_postman=true`. The optional step runs only on the canonical repository's default branch and uses GET only, no redirects. The always-on CI portion exercises independent local HTTP mocks with no secrets.

For local PowerShell testing:
```powershell
$env:SKYGRID_EDGE_EVALUATOR = "C:\path\to\Skygrid\scripts\edge-link-drill.py"
node scripts/run-autodrill-emergency-mock.mjs
```

The command writes only synthetic JSON evidence under `artifacts/pnpk/proofs`. Successful cases demonstrate planning, not provider uptime. Expected HOLD cases include missing/expired edge evidence, unknown primary status, no healthy links, and absent synthetic consent.

For evolution, version the cross-repo mock handoff contract and review any change to the pinned Skygrid source. The production operator must separately verify actual field collector receipts, independent providers, actual capacity owner consent, route scope, activation grant, rollback and authorization before any real handoff.
