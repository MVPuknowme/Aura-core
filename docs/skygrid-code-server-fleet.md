# SKYGRID Code-Server fleet audit (read-only)

Verified Railway project on 2026-12-19: `pacific-heart`, production (`2578d9c9-8a35-492a-bd44-365b61440714`).

| Slot | Registered Railway name | Observation |
| --- | --- | --- |
| 01 | not identified | unverified; do not invent a hostname |
| 02 | `skygrid-code-server-02` | online; `/healthz` returned 200 in a separate Railway verifier |
| 03 | `skygrid-code-server-03` | sleeping intentionally; do not wake during routine audit |
| 04 | not identified | unverified |
| 05 | not identified | unverified |
| legacy | `code-server` | offline; failed `BUILD_IMAGE` with `coder/deploy-code-server` source pinned to an older commit |

`node scripts/skygrid-code-server-fleet-audit.mjs` samples only server 02. `--probe-standby` also probes server 03, which may wake it. `node --test tests/skygrid-code-server-fleet-audit.test.mjs` runs mock-only tests.

Safety: strict HTTPS hostname allowlist, GET `/healthz` only, no redirects, no credential forwarding, no changes to Railway. The receipt contains a SHA-256 integrity digest, **not** a signed PNPK authorization receipt. `FLEET_PARTIAL_UNVERIFIED` is never a production-success assertion.

## Follow-on remediation (not automatically performed)

1. Confirm which environment/owner corresponds to slots 01, 04, 05 before provisioning.
2. Attach durable volumes or another retained source-of-truth workspace before relying on editor state; existing services have no Railway volumes.
3. Replace startup `git pull --ff-only || true` with a fail-closed clone/sync routine *after validating rollback and persistence*. Suppressed errors risk silently stale code.
4. Do not upgrade or redeploy the legacy `code-server` until reviewing the pinned build failure and intended role.
5. Measure waking and response latency of 03 only when deliberately testing standby; distinct geographic regions require separate placement planning.
6. Keep xFormers 007 in its separate private workspace; use `tmpfs-mode=0700`, verify actual tmpfs ownership/UID and GPU compatibility there before any xFormers source build. Do not install on the production code-server image.
