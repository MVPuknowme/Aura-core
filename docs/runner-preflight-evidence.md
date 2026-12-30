# SKYGRID Protocol runner preflight evidence

SKYGRID Protocol (skygrid-protocol.net) uses the existing
`aura-core-runner-preflight.yml` workflow for Node 24, Windows MCP/route checks
and the local operator-container smoke test. It performs no deployment,
wallet signing, payment, device activation or production route switch.

The workflow supports `workflow_call`, its existing pull-request/push filters,
and manual dispatch. A same-repository caller can use:

```yaml
jobs:
  preflight:
    permissions:
      contents: read
    uses: ./.github/workflows/aura-core-runner-preflight.yml
```

No inherited secrets are required. Cross-repository callers need the expected
Aura-Core layout, dependency manifests, scripts and operator Dockerfile.
GitHub checks out the caller repository when a reusable workflow uses
`actions/checkout`; see the [official reuse documentation](https://docs.github.com/en/actions/concepts/workflows-and-actions/reusing-workflow-configurations).
The reporter measures the actual Git HEAD and origin repository and requires
them to match the caller's repository/event SHA. An event SHA can be a PR merge
snapshot; it is not labeled as the PR head or workflow-definition SHA.
Declaring `workflow_call` does not by itself prove that a caller invocation ran.
The small `preflight-reuse-proof.yml` caller exercises that path on the repair
branch when its own file is introduced or changed; its result is recorded
separately from the normal pull-request run. It contains no duplicate preflight
implementation and passes no secrets.

Each job initializes incomplete evidence after checkout, then always attempts
to finalize and upload it. The run, attempt and job determine a unique temporary
log path and artifact name. Invalid input, missing required outcomes, failed
gates and a non-24 Node runtime cannot produce reported preflight success.
The report contains only allowlisted metadata and step outcomes/conclusions;
raw console logs, environment dumps and step outputs are excluded. Follow its
run URL for the separate GitHub console log. Artifacts are retained for 14 days.

The synthetic failure-retention job intentionally fails one constant test gate,
records the failure, uploads the report and checks the expected evidence.
Its report is prominently labeled `synthetic_failure_fixture` and never claims
operational preflight success. Hosted upload evidence is checked separately:
the reporter cannot verify an upload that happens after it runs.

Checkout/reporter unavailability, catastrophic runner loss or cancellation can
prevent artifact creation; missing uploads fail visibly rather than implying
success. Logs remain CI observations, not complete source-byte, deployment or
runtime acceptance proof. Every report retains production HOLD, no execution
authority and zero independent PNPK u=2 release acknowledgments.

The historical `run.deploy.sh` and differently named workflow mentioned in
older issues are not restored by this change. MVP-18 remains separate.
