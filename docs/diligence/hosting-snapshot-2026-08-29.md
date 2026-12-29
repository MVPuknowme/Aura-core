# Hosting evidence from August 29, 2026

These observations document the state of the former hosting configuration on the snapshot date. The recovery procedure has been retired. The inventory below does not authorize routing, deployment, billing or domain changes.

## Recorded findings

Five Vercel projects are linked to the same GitHub repository. All report `live: false`, and none lists `aurcore.skygrid-protocol.net` among its project domains.

| Candidate | Project ID | Latest artifact state | Listed project domains |
|---|---|---|---|
| `aura-core` | `prj_z9Ker7gTAPdyFyO4n6y4aPJL4KZ8` | READY preview; not production | Two generated `vercel.app` aliases |
| `aura-core-t2t5` | `prj_iMZIpijJ1qrxOHRnqYE5e0fGwv2b` | READY preview; not production | Three generated `vercel.app` aliases |
| `aura-core-yvov` | `prj_1hRrQ6FpODiHBT1ROgj63jbt4fx3` | CANCELED preview | Two generated `vercel.app` aliases |
| `aura-core-pv66` | `prj_L3GH6JVtzP8qsh6l7VYCS3laVAHW` | READY preview; not production | None |
| `aura-core-xvbn` | `prj_JlNtzYiJztrw8WcO6j0cdkB9A1XQ` | READY preview; not production | None |

The latest READY artifact on `aura-core` was created on 2026-07-11 from commit `053eca629b321feccf60420e6c6e611254f4f781`. It is not evidence that the current default commit is deployed.

At 2026-08-29 10:26 UTC:

- the newest `aura-core` preview health URL returned HTTP 402 with `DEPLOYMENT_DISABLED`;
- `https://aurcore.skygrid-protocol.net/api/health` returned the same HTTP 402;
- default commit `5bf88b9a3f0d834201c4df48613e7f4890b5f9d5` had five failed Vercel status contexts, one per duplicate project.
