# Whisper Breaker — local incident workspace

This is a **newly implemented, independent incident intake and review workspace** based on the [communication-variation design](../../docs/superpowers/specs/2026-11-30-speak-bluetooth-controls-design.md). It lets an operator deliberately prepare an incident record, distinguish observed facts from unverified reports, describe a proposed request, and review it within a bounded window.

The original Whisper Breaker application was not found during the repository separation pass. The files here are new work; they are not a recovered or migrated original implementation.

This release does not implement or demonstrate thought decoding, mind reading, or LRAD capability. It has no microphone, acoustic input, Bluetooth integration, inference engine, remote authority service, responder dispatch, or device actuation.

## Use the workspace

From the repository root:

```sh
node scripts/speak-research-server.mjs
```

Open the server’s printed local URL at `/whisper-breaker/`. All assets use relative URLs and require no build step or external dependencies.

1. Enter an incident description. Record direct observations and unverified reports in their separate fields.
2. Describe the specific purpose, proposed source, requested actions, and limits.
3. Record the reported operator role, consent context, and any claimed authority or legal basis. These remain unverified assertions.
4. Explicitly report the emergency, choose a window of 1, 5, 10, or 15 minutes, and start local review. A false or missing emergency declaration cannot start this emergency-only workflow, and a declaration never grants access.
5. Prepare an **unverified draft authority request** for on-page review. It is not submitted or approved.
6. Stop or revoke at any time. Clear the workspace before beginning another incident.

An active window fixes the intake and cannot be extended or restarted. Expiry closes the local request even if the browser’s visual countdown has been delayed. Backgrounding the page stops active review; returning does not restart it. The Stop and Revoke controls remain available in the top bar.

## Authority boundary

No trusted authority verifier is configured. **Private capture, inference, case-content export, and device control always return a denial.** An operator’s police or agency role, emergency assessment, non-consent selection, reported consent, or claimed legal basis cannot grant access.

There is no client approval switch, grant-import interface, verifier bypass, or automatic consent override. Preparing a draft does not turn it into an authorization. The model’s session token only rejects stale local requests; it is not an authority credential or a security boundary against the person controlling the browser.

Any future integration would require independently verified, specific, current authority and separately validated sensing or inference capability. The historical acoustic/LRAD research proposal is not evidence of either. Acoustic and Bluetooth observations would also need separate source labels, rather than an unlabeled combined input stream. See [application separation](../../docs/architecture/SPEAK-WHISPER-JAXONS-AURA-SEPARATION.md).

## Privacy and local activity

Incident content exists only in the page’s memory. The application does not use browser storage, cookies, network requests, sibling-workspace sessions, or Aura-Core/SKYGRID/payment/wallet credentials. Clearing deletes the model, entered form text, displayed draft, and local activity without requiring authority or a working clock. Page navigation and restoration also clear the workspace; nothing resumes automatically.

The user-initiated activity download contains only app-owned activity labels, timestamps, local session numbers, status, and fixed denial reasons. It excludes descriptions, observations, reports, role and consent selections, requested actions, sources, and asserted legal bases. Activity is bounded to the latest 200 events; `omittedEventCount` identifies discarded older events.

The JSON is an **unsigned local activity record**, not a verified receipt, evidence that an incident occurred, or proof of authorization. Downloads already saved by the operator are separate from clearing the page.

The application renders supplied text as text, never as HTML or executable instructions. The content security policy disallows remote connections and external scripts. These application controls do not prevent the operator or their browser from inspecting information they entered.

## Files and model interface

| File | Responsibility |
| --- | --- |
| `index.html` | Accessible incident form, persistent Stop/Revoke controls, review and activity sections |
| `styles.css` | Responsive light/dark presentation and reduced-motion support |
| `app.mjs` | Local form interaction, countdown display, safe text rendering, metadata download, lifecycle clearing |
| `emergency-case.mjs` | Dependency-free state model, input validation, expiry, revocation, stale-token rejection, unconditional protected-action denial |
| `emergency-case.test.mjs` | Deterministic behavioral checks with an injected clock |

`createEmergencyCase({ now })` accepts a millisecond clock (default `Date.now`) and returns:

| Method | Behavior |
| --- | --- |
| `start(input)` | Validates intake; starts only from idle; returns `{ ok: true, token }` or a fixed failure reason |
| `snapshot()` | Checks expiry and returns detached state; never exposes an authorization grant |
| `draftAuthorityRequest(token)` | Prepares a detached, explicitly unverified local request only for the current active window |
| `checkProtectedAction(action, token)` | Always returns `{ allowed: false, reason }`; unknown action text is excluded from activity |
| `stop()` | Closes local review and invalidates pending work |
| `revoke()` | Revokes the local request, including after Stop or expiry |
| `clear()` | Deletes local content and activity independently of the clock or state |
| `exportMetadata()` | Returns a detached content-free, unsigned activity record |

Every action checks the deadline itself. Invalid, unavailable, or backward-moving time stops active work. Terminal states remain latched until an explicit clear. Tokens from previous windows, or forged copies of the current token, cannot prepare a request.

Input text is bounded and preserved exactly. Required fields are incident description, purpose, proposed source, and requested actions. Incident description and most request fields allow up to 2,000 characters; observed facts and unverified reports allow up to 4,000 each; source and consent context allow up to 1,000 each. The model accepts only whole-minute durations from 1 through 15.

## Verification

```sh
node --test apps/whisper-breaker/*.test.mjs
node --check apps/whisper-breaker/app.mjs
```

The behavioral suite covers self-declared authority and non-consent rejection, exact deadline expiry, clock failures, Stop/revoke, revocation after expiry, stale and forged tokens, no accidental restart, input bounds, hostile text as data, detached state, independent deletion, and content-free metadata. These tests establish local application behavior; they do not establish legal authority, device performance, or scientific inference capability.
