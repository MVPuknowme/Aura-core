# SKYGRID Protocol (skygrid-protocol.net) production gate 9

The SKYGRID Emergency Data On-Ramp Worker requires the eight operator checks and one release approval **after** two independent PNPK attestations. The preflight only verifies evidence. It cannot deploy, sign, provision resources, or change routing. Ordinary operator checks remain available without production authorization.

Both Worker workflows must run `node scripts/skygrid-operator-preflight.mjs --production` before using deployment credentials. Missing trust or evidence, failed checks and retries all block the release. A green PR workflow uses synthetic fixtures and conveys no production authority.

## Evidence format

Configure three independently controlled identities using the trusted repository variable `SKYGRID_RELEASE_TRUST`. It is a JSON object with exactly `sender`, `receiver` and `production`. Each role contains only `id` and `publicKey` (Ed25519 SPKI PEM). Provision public keys through an authorized trust administrator. Never put private keys in the repository or runner.

The separately supplied `SKYGRID_RELEASE_EVIDENCE` secret is a JSON object with `u` equal to 2, `expiresAt` and the same three roles. Each contains only `id`, `at` and `signature` (standard padded base64). Use integer Unix milliseconds. Expiry is exclusive, no more than 15 minutes after the earliest attestation. Check the release target independently before approval.

The exact signed bytes are defined by `signingBytes` in `lib/skygrid-production-gate.mjs`. They bind the Worker, repository, stable ref, exact commit, workflow filename, workflow run number, attempt 1, quorum, expiry, role, identity and timestamp. The production approver signs strictly after both parties and covers their exact proof tuples. A different run, retry or commit requires fresh evidence. Only the two named Worker workflows on MVPuknowme or master qualify. Remove stale evidence after use.

Use `node --test tests/skygrid-production-gate.test.mjs` for offline examples with temporary test keys. No trust anchors or real approvals are distributed with these changes.
