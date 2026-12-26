# PNPK: evidence before action

**SKYGRID Emergency Data On-Ramp / Aura-Core** · Public evidence portfolio and proposed commercial pilot · December 18, 2026

**A refusal, a pass, or a hold should be explainable.** PNPK is an authorization and evidence-receipt layer intended to make consequential digital decisions auditable: what an authorized boundary actually observed, which policy was evaluated, what action was permitted or held, and what evidence is still missing.

## A pilot for network operations teams

**If a signal falls to 51%, who can authorize a reroute?** A monitor can flag the drop. A reviewer still needs the applicable rule, the responsible role and the evidence available at the time. The proposed PNPK pilot tests that decision in one isolated workflow.

[Request a 20-minute review](https://github.com/MVPuknowme/Aura-core/issues/274) · [Read the one-page partner brief](SKYGRID-PNPK-Partner-Brief.pdf) · [See the eight-sample chart](SKYGRID-PNPK-Signal-Chart.png)

### What the monitor demonstrated

In an eight-sample synthetic run, the Wi-Fi reading fell below a 70% warning level three times in a row and recovered on the eighth sample. The monitor verified a local unsigned receipt. An unauthenticated request returned HTTP 401. The exercise stayed on loopback in training mode. No live traffic moved.

| One-second sample | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Simulated signal | 91% | 87% | 83% | 75% | 64% | 51% | 60% | 72% |

[Reproduce the exercise](https://github.com/MVPuknowme/Aura-core/blob/f488b1bde3c8a8ced81f0030668c43a615d01b34/network-integrity/staging.mjs) · [Windows and Ubuntu checks](https://github.com/MVPuknowme/Aura-core/actions/runs/50426059676)

### What a partner would evaluate

Choose one decision, such as whether a delayed telemetry message can be retried. Agree on the approved source, the authority required and the conditions for a hold. The proposed 90-day engagement covers a test plan, one synthetic integration, redacted decision receipts, replay checks and a handoff report. The proposed fee is **US$25,000** subject to the written terms below.

To start, reply on [the pilot invitation](https://github.com/MVPuknowme/Aura-core/issues/274) with the workflow, responsible team and outcome you want to verify. Keep credentials, real incident data and private contact details out of public replies. No payment is requested here.

## Why the service is needed

A documented telecom account-recovery experience illustrates the problem: a sign-in redirect returned HTTP 403 while the user separately reported loss of SMS access and inability to complete identity verification. Different evidence sources did not explain the underlying restriction or supply an accessible recovery path. The public record deliberately omits the individual's identity, account details, screenshots, identifiers and financial information. It does not establish fault, an unlawful action, the origin of the restriction, or secret monitoring. Only the responsible service operators with the relevant logs can correlate the request and determine the cause.

The same accountability problem arises in cloud recovery, privacy gates, developer releases, and financial preflights: a green test is not a production rollout; a quote is not a trade; a missing record is not proof of absence. PNPK is designed to make these differences visible and preserve a reasoned next step.

## Evidence portfolio

The accompanying [public receipt index](public-receipts.pnpk) contains 13 distinct case families derived from 17 reviewed records (including one configuration). Duplicate or successive versions are consolidated. Each entry includes a decision, the recorded observation, uncertainty, business relevance and public references where appropriate. These are historical, redacted derivatives, not independent reproduction of the underlying tests and not all internal archives. No private raw receipts were uploaded.

| Case | Recorded outcome | Operational relevance |
| --- | --- | --- |
| 01 — Telecom recovery | Observed HTTP 403; hold pending provider confirmation | Accessible escalation and traceable refusal |
| 02 — Cloud recovery | Failover/cost evidence unavailable; hold | No unsubstantiated outage savings |
| 03 — Exchange quote | Historical quote comparison only; full preflight held | Never mistake a quote for safe execution |
| 04 — Synthetic lookalike | Held; HTTP 422, zero upstream calls | Prevent opening an unreviewed destination |
| 05 — Modeled financial workflow | Live action held | Distinguish simulation from funded settlement |
| 06 — App/cloud readiness | Application checks passed; AWS held | Separate CI from operational evidence |
| 07 — Privacy/release checks | 35/35 scoped local tests; later merge; production held | Preserve revision-specific checks, skips, failures |
| 08 — Regional selection | 79/79 distinct local synthetic tests | Validate evidence before choosing a region |
| 09 — Build freshness | Historical pass; fresh run not performed | No stale pass promoted as current evidence |
| 10 — Communication drill | Configuration only; no live drill verified | Explicit operator and permission boundaries |
| 11 — Wallet/event review | Attribution held | Transfer events alone do not prove permission |
| 12 — Reconciliation trial | Scoped duplicate/replay checks; missing evidence held | Keep audit records consistent |
| 13 — Expected funds | Unconfirmed distribution held | Distinguish forecasts from actual settlement |

**Public implementation reference:** [PNPK PowerShell skill](https://github.com/MVPuknowme/Aura-core/blob/f09cf5d72b875093b5b39d3ea0efb3a2cfee3548/Aura/Skills/Pnpk.ps1). At publication, the GitHub connector independently confirmed PR 269 was merged at the listed SHA, PR 33 was open, the referenced Phoenix historical validate job succeeded, and the pinned PNPK skill source was retrievable. These limited checks do not re-run the historical tests or establish current health. The receipt format and historical examples are not a claim of certification, third-party adoption, live carrier integration, or production readiness.

## Communication access transparency (proposed pilot)

For communication systems that the customer has authority to instrument, PNPK can be designed to record **observable** access, authentication, policy, or monitoring-notice events received from a trusted, authorized adapter. The design is metadata-only by default: no message contents, audio, keystrokes, credentials, private payloads, or unauthorized collection. Permission and retention controls precede instrumentation.

```mermaid
flowchart LR
  A[Authorized application or service event] --> B[Consent, scope and policy check]
  B --> C{Sufficient evidence?}
  C -->|Yes| D[Record observed event and decision]
  C -->|No| E[Hold or mark unknown]
  D --> F[Redacted receipt and authorized audit view]
  E --> F
```

An example of the proposed event model, using synthetic values:

```json
{
  "example": "synthetic_only_not_live_observation",
  "event": "monitoring_notice_observed",
  "source": "authorized_demo_adapter",
  "scope": "customer-approved test boundary",
  "content_captured": false,
  "decision": "RECORD_NOTICE",
  "monitoring_status": "NOTICE_REPORTED_BY_SOURCE_ONLY",
  "independent_monitoring_detection": "NOT_ESTABLISHED"
}
```

If a source reports no event, the correct state is **unknown** unless a valid coverage claim exists. An HTTP 403, a lost SIM, an error code, a notice, a network identifier or an unsigned receipt cannot establish covert surveillance, who is responsible, or whether an external party intercepted private messages. PNPK cannot detect hidden monitoring on uninstrumented systems or bypass SMS, provider identity checks, encryption or access controls. It is not a wiretap or spyware product. The planned capability must be tested under a signed, scoped customer agreement.

## Commercial proposal — $25,000 controlled pilot

**Target buyer:** telecommunications and identity/recovery teams, security and audit platforms, incident-response operators, cloud/edge reliability teams, wallet infrastructure providers and system integrators.

| Proposed milestone | Fee | Evidence to deliver |
| --- | ---: | --- |
| Kickoff, authority and data-boundary review | $10,000 | Scope, test plan, policy matrix and agreed data minimization |
| Controlled integration and synthetic demonstration | $10,000 | One authorized test workflow, receipt-producing allow/hold cases, replay and redaction checks |
| Acceptance, report and handoff | $5,000 | Audit sample, evidence/limits register, defects, next-step recommendation |
| **Total proposed fixed pilot** | **$25,000** | **90-day target evaluation window, subject to agreed scope** |

Acceptance criteria to agree at kickoff: demonstrate a permitted event, rejected/unverified authority, observable monitoring notice, missing coverage (unknown), and a denied-access receipt with no private communication contents; verify checksum consistency and replay/duplicate handling; demonstrate redaction, access and retention tests and reproducible run records. A pilot may correctly conclude that evidence is insufficient or further engineering is required. No automatic activation, deployment, transfer, provider account changes, production route switching, signing or payment execution is included.

The target $25,000 price is a proposal, not a committed sale. The suggested $10,000 kickoff billing is subject to approval, written scope, procurement and agreed terms; no invoice or payment is requested through this page. A proposed longer-term PNPK preflight price is $0.01 per preflight, subject to capacity, security and commercial validation. No guaranteed revenue, savings, signed customer, investment, or active monitoring capability is asserted. Separate routing or capacity-sharing terms are not included in the pilot; they require a separate agreement.

**Request a pilot review:** Contact the project owner through the [public GitHub profile](https://github.com/MVPuknowme) with a non-sensitive use case, responsible technical owner, target integration and desired outcome. Do not post passwords, account numbers, private keys, message content or personal incident logs in public GitHub comments.

## Evidence integrity and publication policy

The index is an unsigned SHA-256-bound derivative. The included digest covers only its sanitized `embedded_evidence` object. Recompute with standard Python:

```python
import hashlib, json
with open("public-receipts.pnpk", encoding="utf-8") as f:
    receipt = json.load(f)
payload = json.dumps(receipt["embedded_evidence"], sort_keys=True,
                     separators=(",", ":"), ensure_ascii=False).encode("utf-8")
assert hashlib.sha256(payload).hexdigest() == receipt["embedded_evidence_sha256"]
```

This verifies internal content consistency, not original evidence provenance, an operator signature, truth of a report, or monitoring status. Independently retained hashes, trusted source logs, signatures and custody controls are required for stronger assurance. The publication contains no raw private account records or precise incident correlation identifiers. Public-source references are provided only for reviewable project artifacts or public data; they do not prove the rest of the underlying case.

**Project licensing:** Public protocol/specification and interoperability materials follow the project's stated CC0 baseline; implementation and commercial rights are separately governed. Existing repository licensing and notices remain unchanged.

[Social campaign copy](social-launch.md)
