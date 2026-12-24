# SKYGRID Protocol digital wallet ATM — controlled pilot

This companion preserves the Windows firewall log summary (original commit
`da62a50102cee4e851451a39379a1ea6bb7af27a`). A firewall log, dropped packet,
validation result, or projected income is **not** cash, available balance, or
evidence of settlement. The ATM runs as a separate local operator CLI, not a
public HTTP service. No provider mutations, transaction creation, cash
dispensing, private-key access, signing, broadcast, or production deployment.

## Setup and automatic diagnostics

Node 24, existing Aura-Core dependencies. No new packages. Use a private,
operator-controlled environment or secret manager; never commit credentials
or copy them into public logs. Do not reuse ChatGPT's financial-data links
as application credentials. All variables are optional for offline diagnosis;
missing variables leave the corresponding provider on HOLD.

| Setting | Purpose |
|---|---|
| SKYGRID_ATM_STRIPE_MODE | test (default), or live for explicit live reads |
| SKYGRID_ATM_STRIPE_READ_KEY | restricted Stripe key with balance-read permission only |
| SKYGRID_ATM_PLAID_ENV | sandbox (default) or production |
| SKYGRID_ATM_PLAID_CLIENT_ID / SKYGRID_ATM_PLAID_SECRET | private application credentials |
| SKYGRID_ATM_CHIME_PLAID_ACCESS_TOKEN / SKYGRID_ATM_CHIME_PLAID_ACCOUNT_ID | Chime item token and one account ID granted to this app |
| SKYGRID_ATM_SOFI_PLAID_ACCESS_TOKEN / SKYGRID_ATM_SOFI_PLAID_ACCOUNT_ID | SoFi item token and one account ID granted to this app |
| SKYGRID_ATM_CHIME_SANDBOX_INSTITUTION_ID / SKYGRID_ATM_SOFI_SANDBOX_INSTITUTION_ID | expected test institution, sandbox only |
| SKYGRID_ATM_BRIDGE_SOURCE_CHAIN / SKYGRID_ATM_BRIDGE_SOURCE_TOKEN | exact Allbridge chain symbol and token address |
| SKYGRID_ATM_BRIDGE_DESTINATION_CHAIN / SKYGRID_ATM_BRIDGE_DESTINATION_TOKEN | different chain symbol and exact token address |

First run (offline; no credentials, requests, payments, or charges):
```powershell
node --test tests/skygrid-atm.test.mjs
node scripts/skygrid-atm.mjs diagnose
# Windows firewall companion, diagnostic-only option:
.\scripts\skygrid-firewall-source-summary.ps1 -AtmDiagnostics
```

Configured does not mean verified. Use Stripe restricted keys and a distinct
Plaid Link consent flow for the application (not implemented here); select one
depository account per bank. The production institution identifiers are pinned
to the operator-reviewed Plaid institutions (Chime ins_35, SoFi ins_126339);
if they change, the read will fail closed and require review. Investment and
credit accounts are rejected as bank payout candidates. No bank payment
permissions are inferred from a balance or a link.

## Optional private provider reads

Only run after authorizing the provider request and checking product pricing.
Plaid's fresh balance endpoint may incur fees. Allbridge's SDK uses its
default public mainnet catalog for a read; its installed version and provider
availability must be verified outside this isolated workspace. Do not configure
arbitrary endpoints or route to third-party domains claiming validation
affiliation. The CLI only prints balance figures when explicitly requested.
Do not save them in public files or CI logs.

```powershell
node scripts/skygrid-atm.mjs probe stripe --allow-provider-read --show-balances
node scripts/skygrid-atm.mjs probe chime --allow-provider-read --show-balances
node scripts/skygrid-atm.mjs probe sofi --allow-provider-read --show-balances
# Mainnet catalog read only; no wallet needed or signing performed.
node scripts/skygrid-atm.mjs probe allbridge_core --allow-provider-read --allow-live-read
```

When using live Stripe or production Plaid, add `--allow-live-read` to the
specific provider command. Test/sandbox reads are not real account evidence.
A catalog match only identifies tokens; it does not prove a bridge route,
quote, liquidity, wallet ownership or asset value.

## Transaction preparation — no execution

```powershell
# Examples only: amounts in USD cents, never floating point dollars.
node scripts/skygrid-atm.mjs plan deposit chime stripe 2500
node scripts/skygrid-atm.mjs plan withdrawal stripe sofi 2500
node scripts/skygrid-atm.mjs plan cashout stripe chime 2500
# Exact source token atomic units (not USD).
node scripts/skygrid-atm.mjs bridge-plan 1000000
```

Every plan remains HOLD and carries no execution grant. A local intent hash
is only an integrity aid; it is not a signed PNPK authorization or settlement
receipt. No digital assets are automatically converted to dollars. A supported
regulated off-ramp, verified wallet and exact bank destination, provider
onboarding/permissions, real route quote, limits, human approval, consent,
idempotency, and reconciliation evidence remain prerequisites for a separate
future execution design. The existing PNPK runtime-policy restrictions
(`bridge/skygrid-emergency-onramp.pnpk`) remain authoritative. In particular
Allbridge Core stays preflight-only and is not a bank off-ramp.

Exit 2 indicates HOLD; 1 is invalid usage; 0 indicates a configuration
check with no missing fields or a successful read/catalog match, not fund
availability, authorization, or payout completion.

Provider references:
- https://docs.stripe.com/api/balance
- https://docs.stripe.com/api/payouts/create
- https://plaid.com/docs/api/products/signal/
- https://plaid.com/docs/transfer/application/
- https://docs-core.allbridge.io/sdk/guides/general/token-info

Tests use synthetic responses and offline environment variables only.
The live Stripe/Plaid CLI probes, installed Allbridge SDK conformance,
Windows PowerShell invocation, full monorepo build, and deployment have
not been tested in this workspace. No real account secrets are included.
