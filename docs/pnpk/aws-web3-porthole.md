# AWS-to-Web3 Porthole — technical build walkthrough

**SKYGRID Emergency Data On-Ramp / Aura-Core**  
Build provenance and controlled-pilot architecture | December 18, 2026  
Project owner: Michael Vincent Patrick (MVPuknowme), as recorded in the [foundational architecture](https://github.com/MVPuknowme/Aura-core/blob/f09cf5d72b875093b5b39d3ea0efb3a2cfee3548/docs/architecture/early-build-concepts.md).

“Porthole” is a descriptive name for the integration pattern: **an authorized cloud-to-Web3 evidence and preflight gateway**, not a demonstrated live cross-chain tunnel or independently verified provider product. The project source search did not find a separately named `porthole` implementation.

## From design to tested contract

```mermaid
flowchart LR
  A[Authorized synthetic event or request] --> B[HTTPS SKYGRID intake]
  B --> C[Aura-Core classification and PNPK partition gates]
  C -->|Emergency / diagnostics| D[AWS advisory route candidate]
  C -->|Web3 quote| E[Arbitrum / Scroll / Base quote-only lane]
  C -->|Bridge preflight| F[Allbridge configuration and health candidate]
  C -->|Unknown or prohibited| G[Hold / deny]
  D --> H[Evidence and decision receipt]
  E --> H
  F --> H
  G --> H
  H --> I[Authorized review]
```

This diagram combines separately implemented or configured components and planned integration points. It is not a verified end-to-end deployment trace. AWS-side custody, production failover, cloud provisioning, wallet signing, transaction broadcast and payment execution are out of the evaluation scope.

### 1. Establish the data on-ramp

The [dedicated intake handler](https://github.com/MVPuknowme/Aura-core/blob/f09cf5d72b875093b5b39d3ea0efb3a2cfee3548/api/skygrid/intake.mjs) accepts a request and classifies its intent (urgent, bridge/failover advisory, compute, or proof/archive). It includes a blocked-URL quarantine path. Depending on operator-configured environment variables, the handler can forward to a Lambda router or AWS intake endpoint. Without complete configuration, it explicitly returns a non-proxied response; a 202 acceptance is not proof of posting to AWS.

**Important engineering gap:** the current handler includes the submitted payload in an event that can be returned or forwarded. It does not demonstrate the consent/authentication, field allowlist, redaction and retention enforcement required before processing real private communications. Restrict pilot inputs to synthetic or explicitly approved data; implement and test metadata-only validation and scoped access before any real integration.

### 2. Design AWS as a scoped edge

The [PNPK runtime policy](https://github.com/MVPuknowme/Aura-core/blob/f09cf5d72b875093b5b39d3ea0efb3a2cfee3548/bridge/skygrid-emergency-onramp.pnpk) declares Lambda for emergency validation in advisory controlled-pilot mode. The [Core Mirror Loop design](https://github.com/MVPuknowme/Aura-core/blob/f09cf5d72b875093b5b39d3ea0efb3a2cfee3548/docs/skygrid-core-mirror-loop.md) describes Lambda/S3/SNS and a proof/control ledger; its older provider references are historical, not a claim of current deployment. The inspected [AWS mirror status handler](https://github.com/MVPuknowme/Aura-core/blob/f09cf5d72b875093b5b39d3ea0efb3a2cfee3548/api/skygrid/aws.js) returns `enabled: false`, `connected: false` and operator-assist-only; it performs no cloud query.

The separate [Skygrid ECS workflow](https://github.com/MVPuknowme-aura-core/Skygrid/blob/29e0656907b0389a9ffa32ed24e364f5f352c5b4/.github/workflows/deploy-skygrid.yml) implements GitHub-to-AWS credential checks and ECR image build/push, with an explicit ECS deploy input and active-service/task-definition prerequisites. The ECR stage can itself write cloud resources; it must not be mistaken for a read-only check. We did not dispatch it. The [read-only provider drill design](https://github.com/MVPuknowme-aura-core/Skygrid/blob/29e0656907b0389a9ffa32ed24e364f5f352c5b4/docs/provider-failover-drill.md) separates AWS ECS management-plane observations from a potential Azure standby and does not fail over traffic.

### 3. Make Web3 a preflight lane, not a custody lane

The runtime policy offers a quote-only partition for Arbitrum, Scroll and Base. The Allbridge Core lane is configuration/optional-health preflight only and permits the specified transport and node groups. It disables signing, transaction broadcasting, payment and bridge execution. The [partition router](https://github.com/MVPuknowme/Aura-core/blob/f09cf5d72b875093b5b39d3ea0efb3a2cfee3548/scripts/skygrid-partition-router.mjs) rejects unknown routes, unapproved ramps/nodes/transports, and unsafe action flags. The [emergency gate](https://github.com/MVPuknowme/Aura-core/blob/f09cf5d72b875093b5b39d3ea0efb3a2cfee3548/scripts/skygrid-emergency-gate.mjs) tests state-appropriate on/off-ramp decisions. Its generated proof identifier is not a cryptographic signature.

The [Postman contract and runbook](https://github.com/MVPuknowme/Aura-core/blob/f09cf5d72b875093b5b39d3ea0efb3a2cfee3548/docs/postman-mock-server-runbook.md) use mock-first, credential-free examples for chain health, bridge quotes and intent status, node heartbeats, Kafka-style events, ISP route status, failover signals, usage metering and proof lookup. A mock bridge intent is not an executed transfer.

### 4. Fresh reproducible local checks

On December 18, 2026 six source blobs at Aura-Core revision `f09cf5d72b875093b5b39d3ea0efb3a2cfee3548` were fetched and matched against their Git blob object IDs before running the following independent local programs with Node.js v24.24.0. No network requests, real devices, cloud credentials, wallets, or production deployments were used.

| Check | Observed result | What it establishes |
| --- | --- | --- |
| [Postman contract validator](https://github.com/MVPuknowme/Aura-core/blob/f09cf5d72b875093b5b39d3ea0efb3a2cfee3548/scripts/test-postman-superhighway-contract.mjs) | PASS — 12 required paths, 12 saved mock requests | Mock schema, example JSON and selected credential-field exclusion checks |
| [Auto-Drill simulation](https://github.com/MVPuknowme/Aura-core/blob/f09cf5d72b875093b5b39d3ea0efb3a2cfee3548/scripts/skygrid-autodrill-sim.mjs) | PASS — 18/18, 0 failed | Synthetic route policy outcomes, including rejected signing, broadcast, payment, bridge and production-failover requests |
| Emergency gate simulation | PASS — 7/7, 0 failed | Synthetic state-based approval/denial outcomes |
| Six fetched Git blobs | Matched | Byte consistency with pinned upstream object IDs, not source authenticity certification |

Reproduce from the cited revision in an isolated test workspace after reviewing the scripts. These exact programs were inspected and are local file reads and deterministic checks:

```sh
node scripts/test-postman-superhighway-contract.mjs
node scripts/skygrid-autodrill-sim.mjs
node scripts/skygrid-emergency-gate.mjs
```

No actual AWS workload, uptime, savings, Web3 settlement, live bridge, or covert monitoring was established by these results. Tests do not prove the intake handler actually invokes the policy gate on every external call. Prior failover and receipt evidence, including holds, is summarized in the [public evidence portfolio](public-evidence-portfolio.md).

## 90-day controlled pilot: proposed $25,000

1. **Kickoff / $10,000** — identify one permitted use case, authorized source, data owner, policy, cloud sandbox, acceptance criteria and redaction boundaries.
2. **Integration / $10,000** — build and verify synthetic or approved test-only intake, authorized AWS diagnostic adapter, read-only Web3 observation/quote lane, fail-closed routing and minimized receipt. Demonstrate denial, missing telemetry, duplicate/replay and unknown states.
3. **Acceptance / $5,000** — deliver repeatable test evidence, receipt sample and limitations, security findings and a decision on whether further engineering is appropriate.

All milestones, billing and release decisions are proposed and subject to agreed scope, written authorization and procurement. No claim of an AWS, carrier, chain or vendor partnership is made. No funding or payment is confirmed.

For partner technical review, see the [redacted PNPK portfolio](public-evidence-portfolio.md) and [social campaign](social-launch.md). Do not submit sensitive records to public comments.
