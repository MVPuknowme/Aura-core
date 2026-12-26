# SKYGRID validation node work queue — 2026-07-02

## Purpose

Give the redistributed SKYGRID validation nodes useful work while keeping the system safe, auditable, and non-destructive.

This work queue is operational validation only. It does not execute payouts, verify revenue, activate production failover, or move private data.

## Public checks on hold

No node or target is assigned to the public route sentinel. Jobs 001 and 002 stay blocked pending origin and domain authorization. Local fixture validation can continue independently. Keep deployment protection enabled.

## Node jobs

| Priority | Node | Role | Job | Status |
|---:|---|---|---|---|
| 1 | Unassigned | public route sentinel | Check `/health.json`, `/api/highway/status`, and `/api/pay/quote?amount=25` | Blocked pending origin authorization |
| 2 | Unassigned | domain binding probe | Confirm ownership of the approved domain and inspect the existing binding | Blocked by domain authorization |
| 3 | `klamath-falls-core` | west resilience anchor | Validate telemetry fixtures against schema, including invalid fixture failure | Ready for fixture validation |
| 4 | `spx-node-001` | Oregon edge probe primary | Heartbeat-only route proof after public protection is resolved | Pilot Active |
| 5 | `spx-node-002` | Oregon edge probe secondary | Route-score and threshold modeling from safe test data | Pending Threshold |
| 6 | `accounting-sentinel` | accounting guardrail | Confirm validation changes do not alter payout/revenue states | Ready |

## Validation output values

These values are validation/ledger visibility outputs only. They are not verified paid revenue, do not authorize payout, and do not promote payout status.

| Node | Record | Region | Status | Successful checks | Uptime hours | Relay events | Earned USD | Pending payout USD | Verified paid USD | Value boundary |
|---|---|---|---|---:|---:|---:|---:|---:|---:|---|
| `klamath-falls-core` | `rec454piNH86zxcy2` | Klamath Falls / Klamath County | Needs Review | 288 | 24 | 0 | 1463.00 | 1463.00 | 0.00 | Operational ledger value; source trace, contract authority, AWS mapping, and payment route still required. |
| `spx-node-001` | `recHgmSsTngwQ7XQF` | Lincoln City, Oregon | Pilot Active | 37 | 8 | 12 | 0.07 | 0.07 | 0.00 | Pilot ledger value; heartbeat-only proof must not include private payloads. |
| `spx-node-002` | `recI8B8jr5v6e6rVx` | Silverton Zone | Pending Threshold | 22 | 5 | 7 | 0.04 | 0.11 | 0.00 | Pilot threshold-model value; needs more successful checks before threshold promotion. |

### Rollup

| Metric | Value |
|---|---:|
| Nodes with ledger values | 3 |
| Total successful checks | 347 |
| Total earned USD, operational ledger | 1463.11 |
| Total pending payout USD, operational ledger | 1463.18 |
| Verified paid USD | 0.00 |
| Payout status changes allowed from validation work | 0 |

## Guardrails

- No unauthorized scanning.
- No traffic routing through third-party systems.
- No private payloads.
- No payout-state changes from validation topology.
- No production failover without operator approval and health quorum.
- Only owned SKYGRID endpoints and local fixtures may be tested.

## Validation order

1. Validate the Klamath telemetry fixtures against the schema and confirm the invalid fixture fails. Keep payout status unchanged.
2. Verify ownership and operator approval for the intended origin and domain before assigning public targets. Record the evidence without changing DNS or disabling access controls.
3. For approved public endpoints, record the timestamp, HTTP status and expected response. A sign-in redirect leaves public validation incomplete.
4. After the public checks pass, limit heartbeat payloads to timestamp, endpoint, status, latency and node ID.

## Source config

```text
configs/skygrid-validation-node-work-queue.v1.json
```
