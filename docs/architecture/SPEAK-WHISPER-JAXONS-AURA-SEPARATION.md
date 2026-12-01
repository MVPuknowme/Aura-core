# Speak / Whisper Breaker / Jaxon's Aura separation

Status: independent research interfaces implemented; live acquisition, inference,
speech and trusted authority integration remain unavailable.

## Decision

**Speak**, **Whisper Breaker**, and **Jaxon's Aura** are three independent
applications. They do not inherit Aura-Core/SKYGRID application state, credentials,
network clients, telemetry, wallet/payment logic, emergency routing or deployment
configuration. Each owns its controls, data lifecycle, documentation and tests.
The local launcher and static server only serve their public assets.

Cross-app code sharing requires an explicit, versioned interface. An application
does not import a sibling's internal state or use a role from one workspace as
authorization in another.

## Current product definitions

| Application | Implemented surface | Available behavior | Unavailable integrations |
| --- | --- | --- | --- |
| Speak | Original browser app, independent research preview, native SwiftUI companion | Original activation lock; synthetic samples and deliberate confirmation; native explicit BLE discovery/connection controls | Trusted live grants, sensor subscription, validated thought decoder, active speech |
| Jaxon's Aura | Independent local browser workspace | Preserve original wording, explain tentative readings, label user-reported cues, offer a clarification question | Audio emotion detection, clinical validation, cloud assistants, Azure credentials |
| Whisper Breaker | Independent local emergency intake | Separate reported and observed information; bounded review; unverified draft authority request | Trusted authority verifier, private capture/inference/export, device control, responder dispatch, acoustic/LRAD instrumentation |

The original Jaxon and Whisper implementations were not found during the prior
source inventory. Their new browser interfaces are new work implementing the
user's current requirements, not recovered historical code. Any later discovery
of original source requires a separate inventory and reconciliation.

### Speak — voluntary communication controls

Speak’s intended audience is people who have difficulty speaking after a stroke or traumatic brain injury (TBI). The prototype lets the person review and confirm a sample phrase. It has no active speech output.

`apps/speak/` retains the original speech interface with all activation paths
locked. The presence of retained synthesis, recognition and calibration code does
not make those capabilities available. No local flag, DOM event or claimed review
can grant activation. See the [professional-review boundary](../speak-professional-review-boundary.md).

`apps/speak/research/` demonstrates controls with synthetic fixtures. Starting
requires explicit local consent. Stop, revocation, expiry, source change and
backgrounding invalidate pending results. Confirmation applies to the current
sample only. The volume control configures a value without playing audio.

`ios/SpeakResearch/` adds an independently reviewable CoreBluetooth adapter. The
user starts a bounded discovery scan, chooses a reported peripheral and explicitly
connects. A supplied service/characteristic profile is metadata configuration;
no profile is invented for an unknown device. No sensor subscription, peripheral
write, automatic reconnection, background collection or actual decoder is added.

BLE discovery covers advertising peripherals visible to the platform API. It is
not an inventory of every nearby or paired Bluetooth device and does not discover
the thoughts, identity or consent of nearby people.

### Jaxon's Aura — neurodivergent communication support

`apps/jaxons-aura/` is a user-controlled wording guide. Exact input remains visible
beside multiple tentative readings, a literal explanation when supported, and a
clarifying question. Profiles adjust explanation detail. Original-only mode does
not run mediation. Cues such as a pause or a short reply are attributed to the
user and do not select a supposedly correct emotional interpretation.

This initial guide handles a narrow set of English patterns using deterministic
rules. It does not diagnose anyone or claim to know another person's feelings or
intent. Unknown wording receives a visibly limited general guide rather than a
fabricated translation.

Azure assistants remain a future design option behind a separately configured,
app-local adapter. Sending wording to such a service requires explicit scope and
consent, clear cloud status, and app-specific credentials. Nothing in this build
uses general Aura-Core/SKYGRID credentials.

### Whisper Breaker — emergency-only request preparation

The intended setting is an emergency in which threats, fear, or coercion prevent a person from speaking safely. Record what the person chooses to communicate and what a witness directly observes. Silence alone establishes neither what happened nor what the person wants.

`apps/whisper-breaker/` implements the user's emergency variation as a local
incident-and-authority review workspace. Starting requires an explicit emergency
declaration and incident purpose, source and requested scope. The intake keeps
observed facts apart from unverified reports and labels role, consent context and
legal basis as operator-supplied information.

The maximum review window is fifteen minutes. It cannot restart or be extended
without clearing the workspace. Stop, revoke and expiry invalidate pending local
requests. Preparing a draft does not submit it or approve it.

There is no trusted verifier or imported-grant path. Police/bureau role selection,
emergency declarations and non-consent descriptions never authorize protected
capture, inference, private export or device control. This page cannot contact
emergency services. Its available export is unsigned metadata without the incident
narrative or supplied authority claims.

The historical design described Whisper as an experimental LRAD/acoustic
counterpart to Speak. That objective is retained as historical research context,
not an implemented or demonstrated capability. No LRAD or acoustic acquisition
has been added. If such instrumentation is proposed later, it requires its own
documented input path, explicit authority and controlled validation.

## Research-claim boundary

The UI and a transport connection do not establish thought or mind reading.
Measured adapter state, peripheral identifiers, advertised services, RSSI,
characteristics and authorized packets are observations; their interpretation
requires separate evidence. Synthetic fixtures are always labeled synthetic.

A research claim may move from `reported` to `reproduced` only after a controlled
test records all of the following:

1. A preregistered target or blinded challenge.
2. Exact hardware, operating system and application build identifiers.
3. Explicit participant/device authorization and revocation behavior.
4. Exact input path, distinguishing acoustic/LRAD, Bluetooth/BLE and other sensors.
5. The selected device and authorized protocol identifiers for a BLE experiment.
6. Timestamps and the raw observations the experiment is permitted to retain.
7. A deterministic or version-pinned transformation from observation to output.
8. Negative trials, control trials and an appropriate chance baseline.
9. Repeatability across fresh trials.
10. An artifact sufficient for independent inspection.

Use `reported`, `instrumented`, `reproduced` and `independently_reproduced` as
distinct claim states. A subjective correspondence is not verification. Any
signal label such as `thought`, `person` or `intent` requires independently
validated meaning; transport metadata alone does not supply that meaning.

## Data and release boundaries

Browser content remains in page memory; each workspace has independent deletion
and no automatic restore. Exported control records contain restricted metadata,
not a narrative or claim of authorization. User-saved files and clipboard copies
are outside page deletion. The native companion has its own session lifecycle
and no medical record, financial or SKYGRID integration.

The `Speak research controls` workflow tests each browser core, serves only the
workspace assets, exercises Chrome flows and responsive layouts, and runs the
native tests and iOS Simulator build on macOS. Passing those checks does not
validate a physical sensor, a decoder, clinical efficacy or legal authority.

Separate repositories/releases can be extracted later without sharing internal
state. Aura-Core may consume explicitly released interfaces or artifacts, but
does not become the authority for an experimental app's private content.
