# SKYGRID code-server fleet audit

The registered inventory comes from Railway project `pacific-heart`
(`2578d9c9-8a35-492a-bd44-365b61440714`), environment `production`
(`0bf26b3a-63fd-4e2d-bf16-c1b3c329ff98`), observed on 2026-12-19.
Recheck current deployment state before maintenance.

| Slot | Registered Railway name | Observation |
| --- | --- | --- |
| 01 | not identified | unverified; no hostname is inferred |
| 02 | `skygrid-code-server-02` | woke for the authorized check; `/healthz` returned 200 publicly in 1263 ms and privately in 220 ms |
| 03 | `skygrid-code-server-03` | woke for the authorized check; `/healthz` returned 200 publicly in 2066 ms and privately in 247 ms; no user-designated standby role established |
| 04 | not identified | unverified |
| 05 | not identified | unverified |
| legacy | `code-server` | repaired; deployment `a2de8f17-4bef-4df7-954c-bbbb117605a5` reached `SUCCESS`; public/private `/healthz` returned 200 in 561/715 ms; not mapped to slot 01 |

These are individual Railway verifier observations, not performance percentiles.
Both numbered services retain their existing deployment and sleep configuration.
The legacy repair switched the failing template build to the same
`codercom/code-server:4.139.1` image, set the public Aura-core clone URL, routed
the existing domain to 8080, and enabled a 120-second `/healthz` deployment
check. Guarded startup requires a password and a valid repository checkout;
it bounds cloning to 90 seconds and does not pull over an existing checkout.
Its unauthenticated `/.pnpk` request returned 401, demonstrating an access gate,
not a PNPK API response. The original October build logs had expired, so the
original build cause is unknown. The first recovery attempt exposed a clone
failure; correcting `GIT_REPO` to `https://github.com/MVPuknowme/Aura-core.git`
was followed by successful initialization and the verified deployment.

Evidence: [Railway project](https://railway.com/project/2578d9c9-8a35-492a-bd44-365b61440714)
verifiers `5a148c7f-496b-4d16-aeb0-552484c4e0a1`,
`46d31a69-4ad8-499f-a925-9c47a1bf5e1a`,
`eba146ae-ce63-4935-b5e6-0e973c35e92c`,
`2d25ce07-c2fb-4d64-a8b2-f02cbbe114fd`,
`ae9ac6d8-854f-4415-b3b0-be101b1d2cf9`,
`b4fd2434-2380-40b9-93de-5eac8dfb7f97`, and
`4b652a17-056b-456b-8d5a-9c95e408293d`.

## Run a bounded check

For Aura-Core Helm release planning, start with the offline inventory. This
validates the local registry without contacting any server. Registered slots
show `NOT_PROBED`. The command deliberately exits 1 because health remains
unknown. Use this flag alone. It cannot establish a release route, available
build space, a signed capacity offer or permission to start a service.

```powershell
node scripts/skygrid-code-server-fleet-audit.mjs --inventory-only
```

Live checks can wake sleeping editors, including slot 02. A slot's configured
mode describes which checks select it. Check current service state and the
product's start notice before running a live probe.

```powershell
# The default makes live requests to registered slot 02.
node scripts/skygrid-code-server-fleet-audit.mjs

# Include every registered numbered host, including sleeping 03.
# Requesting its endpoint can wake the Railway service.
node scripts/skygrid-code-server-fleet-audit.mjs --probe-standby

# Offline regression checks; no requests leave this process.
node --test tests/skygrid-code-server-fleet-audit.test.mjs
```

The historical configuration value `standby` is a probe-selection setting:
skip that entry unless `--probe-standby` is supplied. It is not evidence of a
failover assignment, an intentional operational role, or current sleeping state.
The audit does not scan addresses or guess missing hosts.

Each selected endpoint receives three sequential unauthenticated HTTPS GET
requests to `/healthz`. Redirects are rejected. Each complete response has an
8-second deadline and a 4 KiB body limit. HTTP 200 must also have JSON content
type and the expected code-server health fields. Only the heartbeat status is
retained; response bodies, cookies, credentials and editor content are not
written to the receipt.

The code-server health response can say `alive` or `expired`. Both demonstrate
a reachable endpoint when the response structure is valid. `expired` describes
an idle activity heartbeat, so it does not by itself mean the server is down.
Source: [code-server v4.139.1 health route](https://github.com/coder/code-server/blob/v4.139.1/src/node/routes/health.ts)
and [activity heartbeat](https://github.com/coder/code-server/blob/v4.139.1/src/node/heart.ts).

## Interpret the result

| Decision | Meaning | Default process exit |
| --- | --- | --- |
| `INVENTORY_ONLY` | Local configuration validated with zero probes and no health approval | 1 |
| `FLEET_PASS` | Every one of the five registered slots returned valid health responses within the latency threshold | 0 |
| `FLEET_PARTIAL_UNVERIFIED` | Tested hosts passed, but one or more slots are unknown or skipped | 1 |
| `FLEET_DEGRADED` | At least one valid response exceeded the configured latency threshold | 1 |
| `FAIL_CLOSED` | At least one probe failed, timed out or returned an unexpected response | 1 |
| Invalid configuration or arguments | The invocation cannot produce a usable fleet assessment | 2 |

`--allow-partial` is an explicit diagnostic exception: it permits exit 0 only
for `FLEET_PARTIAL_UNVERIFIED`, while keeping that decision in the output.
It cannot override a failed or degraded result and must not be used as a
five-server readiness gate.

Latency is the maximum observed complete-response duration across the small
sample. It is not a workload benchmark, steady-state percentile, geographic
failover test, Wi-Fi measurement, Bluetooth scan, or proof of PNPK readiness.
A valid code-server health response establishes editor endpoint reachability;
it does not validate the repository checkout or authenticated editor functions.

The receipt includes coverage, a digest of the input configuration and a
SHA-256 integrity digest of the assessment. It is an unsigned diagnostic record,
not a signed PNPK authorization.

## Maintenance follow-up

1. Identify the owners, environments and endpoints for slots 01, 04 and 05 before adding them to the inventory.
2. Preserve editor changes before restarting or redeploying: the observed services had no Railway volumes.
3. Repair the startup `git pull --ff-only || true` behavior after preserving the workspace and validating the intended checkout. Suppressed errors can leave stale source in use.
4. Preserve the repaired legacy workspace before further deployment. Its new checkout is verified; historical build-cause diagnosis remains unavailable after log expiry.
5. Treat a reset as a specific maintenance operation on a known service. This probe performs no restarts, disk operations, cache purges, config deployment or network switching.
6. Keep xFormers 007 in its separate private workspace with `tmpfs-mode=0700`. Verify its actual mount ownership and GPU/toolchain compatibility before a source build.

