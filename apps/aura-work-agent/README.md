# Aura Work Agent

Aura Work Agent connects Discord to an OpenAI Agents SDK runtime with narrowly scoped GitHub tools for **SKYGRID Emergency Data On-Ramp** and Aura-Core.

The Discord server invite is for people. Bots cannot accept normal server invitations; the bot must be installed through the Discord Developer Portal using its application install link.

## Accuracy configuration and comparison

Set `OPENAI_MODEL` to an exact model ID available to the API project that owns
the existing key. The previous example used `gpt-6.0-astra`, the saved shell
selected `gpt-6.3-astra`, and the app silently selected `gpt-5.4-mini` when the
variable was absent. These source values do not verify a deployed model or
establish API availability for either Astra ID.

The app now requires an explicit model, requests `high` reasoning by default,
and disables automatic context truncation. `OPENAI_REASONING_EFFORT` accepts
`high`, `xhigh`, or `max`; the provider must support the selected effort. Missing
configuration and provider errors stop the request rather than selecting a
smaller model or reducing reasoning. Configuration is read for each invocation.
High reasoning can increase latency and cost; correctness still needs testing.
The Kotlin MCP SDK's `speedPriority` and `intelligencePriority` fields are not
used by this app's direct OpenAI Agents SDK request path.

### Offline checks

Use Node 24 with the app dependencies installed. Run `pnpm test:accuracy-config`
to check SDK requests and the benchmark without API credentials. The fixed
child fixture accepts only named scenarios. It labels its reports
`offline_fixture` and never calls a provider.

### Live comparison and recovery

Live requests can incur charges. The GitHub workflow requires manual dispatch,
an exact model ID, and an existing project secret. A push never starts this
workflow. Each dispatch starts a fresh comparison. Download its
`astra-accuracy-results` artifact to resume locally from a trusted checkpoint.
Use the same project, model, effort and repeat count.

The CLI reads the existing key and explicit model from the environment. For
an authorized run with a private, ignored environment file, the following
PowerShell example limits each invocation to four inference attempts. Run the
second command only when intentionally continuing the first.

```powershell
node --env-file=.env.local --experimental-strip-types scripts/benchmark-accuracy.mjs --output accuracy-results.json --max-calls 4
node --env-file=.env.local --experimental-strip-types scripts/benchmark-accuracy.mjs --output accuracy-results.json --max-calls 4 --resume
```

- `--repeats` accepts 1–10 and defaults to 3. Five tasks, two settings and
  three repeats require 30 answers. Each repeat reverses the order of the
  two settings. Both use identical prompts, model, JSON format and 8,192-token
  output ceiling. Only the changed setting specifies reasoning and disables
  truncation. A model mismatch during lookup or inference blocks the comparison.
- `--max-calls` accepts 1–100. The CLI ceiling defaults to 100, the workflow
  to 30. Each POST attempt counts, including retries. The model lookup is
  separate. `attemptedCalls` and `retriesUsed` cover this invocation, while
  `completedCalls` includes restored answers. A request cap is not a dollar cap.
- `--max-retries` defaults to 0 and permits up to 2 retries shared across
  lookup and inference. Only a recognized `rate_limit` can retry. Backoff
  starts at one second, doubles, and honors a longer valid `Retry-After`.
  Invalid advice or waits above 30 seconds stop automatic retries. A saved
  wait must elapse before resume. Check project limits for
  `insufficient_quota`. An `unknown_429` needs investigation. Neither retries.
- `--output` writes a new private checkpoint before the first call and updates
  it atomically around each submission. Without it, only stdout is available.
  `--resume` requires the same file. It validates the checksum, task set,
  request settings and ordered result prefix before making requests. Completed
  runs need no more calls. A checksum detects accidental edits. It cannot
  authenticate a file. Use only your own trusted reports from this version.
- If a request may have reached the provider, a non-null `pending` slot blocks
  replay. Check provider records before considering a new run. After a crash,
  remove a stale `.lock` only after confirming the process has stopped.
  Do not edit a checkpoint to clear an unresolved submission.

Only a complete comparison produces scores and exits 0. Partial, invalid or
blocked runs exit 2. Incorrect or incomplete answers score as failures.
Reports contain task identifiers, exact-match outcomes, latency and numeric
token counts. They omit raw answers, provider error text, headers, response
IDs and credentials. This small comparison uses a source-reconstructed
baseline. It cannot verify deployment or general accuracy improvements.

## Capabilities

- `/aura` — general operational assistance
- `/github` — repository overview, open-issue review, approved issue creation, and approved issue/PR comments
- `/skygrid` — probes the configured SKYGRID status endpoint
- Direct messages and `@Aura` mentions through the Discord Gateway
- Explicit human approval for all GitHub writes
- Repository allowlist enforced by `GITHUB_ALLOWED_REPOS`
- Discord operator allowlist enforced by `DISCORD_OPERATOR_USER_IDS`

The first release intentionally does **not** merge pull requests, alter repository settings, change workflow permissions, delete content, or write repository files.

## Approval contract

Read operations may be requested normally:

```text
/github task: Summarize open issues in MVPuknowme/Aura-core
```

A write runs only when both conditions are true:

1. The invoking Discord user ID appears in `DISCORD_OPERATOR_USER_IDS`.
2. The request begins exactly with `APPROVE WRITE:`.

Example:

```text
/github task: APPROVE WRITE: Create an issue in MVPuknowme/Aura-core titled "Validate Discord agent deployment" with a verification checklist.
```

The OpenAI Agents SDK pauses sensitive tool calls and the runtime approves them only when those two conditions have already been satisfied.

## 1. Create the Discord application

1. Open the Discord Developer Portal and create an application named **Aura Work Agent**.
2. On **General Information**, copy the Application ID and Public Key.
3. On **Bot**, reset/copy the bot token. Treat it as a password.
4. Enable **Message Content Intent** only when you want normal mentions and direct-message text. Slash commands do not require the Gateway.
5. Under **Installation**, enable Guild Install with `applications.commands` and `bot` scopes.
6. Grant only the needed bot permissions: View Channels, Send Messages, Send Messages in Threads, Read Message History, Embed Links, Attach Files, and Add Reactions.
7. Use Discord's generated installation link to add the application to the work server.

Do not grant Administrator unless a future feature has a documented requirement for it.

## 2. Configure locally

PowerShell:

```powershell
Set-Location .\apps\aura-work-agent
Copy-Item .env.example .env.local
pnpm install
```

Fill `.env.local` with the existing server-side `OPENAI_API_KEY` and the Discord/GitHub credentials. Never commit `.env.local`.

Recommended GitHub fine-grained token scope:

- Repository access: only `MVPuknowme/Aura-core` and any deliberately added repositories
- Metadata: read
- Issues: read and write
- Pull requests: read and write only if PR comments are required
- Contents: read-only is sufficient for this release

Add your Discord numeric user ID to `DISCORD_OPERATOR_USER_IDS`. Enable Discord Developer Mode, right-click your user, and choose **Copy User ID**.

## 3. Register slash commands

For immediate testing, set `DISCORD_GUILD_ID` to the numeric server ID. Guild commands update immediately. Leaving it blank registers global commands, which may take longer to propagate.

```powershell
node --env-file=.env.local .\scripts\register-commands.mjs
```

## 4. Run locally

```powershell
pnpm dev
```

Check:

```powershell
Invoke-RestMethod http://localhost:3000/api/health
```

Discord must reach a public HTTPS webhook. For deployed testing, configure the Discord **Interactions Endpoint URL** as:

```text
https://YOUR-DEPLOYMENT/api/webhooks/discord
```

## 5. Host the work agent

Use a Node.js 24 host with this working directory:

```text
apps/aura-work-agent
```

Add all production environment variables from `.env.example`. Reuse the existing OpenAI key through the `OPENAI_API_KEY` environment variable; do not copy the key into code or Discord.

Set `REDIS_URL` for durable production state. Without Redis, the app intentionally falls back to in-memory state suitable only for local testing and one-shot interactions.

No Gateway cron is provisioned. For mentions and regular messages, use an approved scheduler and protect the Gateway endpoint with the configured cron secret. Slash commands continue to work through HTTP Interactions even when the Gateway cron is disabled.

After deployment:

1. Set Discord's Interactions Endpoint URL to the production webhook.
2. Register commands using the production application credentials.
3. Open `/api/health` and confirm `ok: true`.
4. Run `/skygrid` and a read-only `/github` request.
5. Test a write with a harmless issue only after verifying the operator allowlist.

## Security boundaries

- Secrets are environment variables only.
- Discord requests are signature-verified by the Discord Chat SDK adapter.
- GitHub repository access is deny-by-default outside `GITHUB_ALLOWED_REPOS`.
- GitHub writes require the SDK approval interruption plus the local operator gate.
- The health endpoint reports missing variable names, never values.
- Responses are truncated for Discord's message limits.
