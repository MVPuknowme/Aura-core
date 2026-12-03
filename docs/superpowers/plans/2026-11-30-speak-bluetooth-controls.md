# Speak Bluetooth Controls Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Build and verify controlled Speak research interfaces and two independent communication variations.

**Architecture:** Independent app-local state models and browser workspaces, plus a native SwiftUI/Core Bluetooth Speak adapter. Existing Speak containment remains enforced; absent live authority/decoder integrations are represented explicitly.

**Tech Stack:** Node 24, dependency-free browser modules, Swift 5.10/SwiftUI/Core Bluetooth, XcodeGen, macOS CI.

**Spec:** `docs/superpowers/specs/2026-11-30-speak-bluetooth-controls-design.md`

## Global Constraints

- OFF on startup; no automatic acquisition, restoration, or speech.
- Stop, revoke, and local deletion always work; revoke/stop invalidates late callbacks and candidate confirmation.
- No health, commercial, payment, or SKYGRID network data is read or modified.
- Exports are user initiated and omit transcript/case content by default.
- Role labels and client flags do not establish authority. Synthetic evidence never becomes live evidence.

## Review Focus

- Late Bluetooth and replay callbacks following Stop, revocation, source changes, and reconnect attempts.
- Replay candidates falsely presented as real neural inference or accepted as live output.
- Emergency role/basis assertions treated as authority without verification, or activity surviving expiry.
- Jaxon interpretation turning ambiguous wording or user-reported cues into certain psychological claims.
- Cross-workspace state, content export, local-server path traversal, and accidental network processing.

### Task 1: Native Speak controller

**Files:** Create `ios/SpeakResearch/Package.swift`, `Sources/`, `Tests/`, `App/`, `project.yml`, README; root integrates CI.

**Interfaces:** Self-contained `SpeakResearchCore` state model and native adapters; no browser or other-app credentials. UI consumes state from the core; Core Bluetooth events carry connection/session identity. No live grant provider configured in release.

- [x] Write state and stale-callback/expiry tests before implementation.
- [x] Establish RED on macOS CI if local Swift is unavailable.
- [x] Implement core, native UI, and bounded read-only BLE discovery/selection.
- [x] Run `swift test --package-path ios/SpeakResearch`; generate/build iOS project on CI.

### Task 2: Jaxon's Aura

**Files:** Create app-local `index.html`, `styles.css`, `app.mjs`, interpretation module and Node tests in `apps/jaxons-aura/`; update README accurately.

**Interfaces:** Pure interpretation function accepts explicit text and optional user-reported cues; returns preserved original, tentative possibilities, limits, and clarification prompts. No audio/cloud input in this release.

- [x] Write ambiguity, missing-input, bounded-input, preservation, and cue-handling tests and run RED.
- [x] Implement local explanation workspace and model.
- [x] Run `node --test apps/jaxons-aura/*.test.mjs` and browser interaction checks.

### Task 3: Whisper Breaker emergency workspace

**Files:** Create app-local page, styles, model, Node tests in `apps/whisper-breaker/`; update README.

**Interfaces:** Incident model takes an injected clock, records a time-limited local incident and draft authority request; production grants are unavailable. Protected-action checks reject self-asserted role/basis and stale/expired/revoked state. No sensor or audio integration.

- [x] Write emergency-checkbox/role-bypass, expiry, Stop, revocation, and metadata-export tests and run RED.
- [x] Implement deliberate incident intake, reason/scope review, timer and audit.
- [x] Run `node --test apps/whisper-breaker/*.test.mjs` and browser interaction checks.

### Task 4: Speak browser preview and integration

**Files:** Create `apps/speak/research/`, `scripts/speak-research-server.mjs`, related tests and suite entry page; update Speak/architecture documentation and CI.

**Interfaces:** Browser preview models OFF/preview/awaiting-confirmation/confirmed/stopped state. Live operations stay unavailable without a trusted adapter; replay uses a fixed synthetic phrase set. Server maps only explicit workspace paths and binds loopback by default.

- [x] Write behavioral session/revocation/candidate tests and server boundary tests, observe RED.
- [x] Implement preview, allowlisted server and app links.
- [x] Run existing Speak and new suites, then browser checks at desktop/mobile widths.
- [x] Perform a fresh independent review, fix material issues with regression tests, push the isolated branch and open a draft PR.

## Decisions

The user has explicitly authorized building; no further planning approval is needed. Isolation and task-level delegation are routine implementation choices. Live measurement accuracy cannot be manufactured from UI tests; unresolved device/decoder and authorization dependencies will be identified in the deliverable.

## Execution record

- Published the implementation in draft PR #265 on `codex/speak-three-workspaces`.
  Another task advanced the earlier `codex/speak-bluetooth-controls` branch; that
  work is preserved and this draft does not overwrite it.
- The original 25 native tests and iOS Simulator build passed in run 46539493482.
- All 88 Node tests and seven real Chrome flows passed in run 46539964970.
  Desktop and mobile screenshots were inspected; the mobile emergency workspace
  typography was enlarged and screenshot capture was corrected for sticky controls.
- Independent browser and native reviews were completed. The synthetic candidate
  label was corrected. Three added native expiry regressions exercise clock
  rollback and stale monotonic expiry. The expanded 28-test suite and app build
  passed in run 46540854288. Three additional tests cover the production
  confirmation-time deadline guard, bringing the native suite to 31; final
  simulator UI verification is tracked in the PR's latest checks.

The completed task checkboxes describe the implementation and baseline verification.
The PR's latest workflow remains the source for final regression results. Physical
BLE discovery, sensor/decoder validity, installation and live authority remain
explicitly outside the verified capability of this build.
