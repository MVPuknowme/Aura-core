# Speak Bluetooth controls and communication variations

## Authorization and intent

MVP authorized implementation after the November 30 research/code review, then requested both Jaxon's Aura (neurodivergent communication assistance) and Whisper Breaker (emergency use). This is permission to build and verify reviewable software, not evidence that clinical reviewers, an authority service, a sensor vendor, or a trained neural decoder approved live operation.

## Existing work

Base: `b8c474970df9b5436f5ece265c999d9d8d0ebbec`. Reuse Speak's explicit controls, independent Stop/OFF, source labeling, and documented product boundaries. The original browser app remains contained. The Jaxon and Whisper directories have boundary documents, not recovered application implementations; new code must say so accurately.

## Chosen implementation

1. A native iPhone/iPad research app in `ios/SpeakResearch`, with a portable Swift state model, SwiftUI controls, Core Bluetooth discovery/explicit device selection, bounded scans, and a read-only sensor adapter contract. No guessing a vendor GATT protocol. No device writes, pairing bypass, background scan, or automatic reconnection. No working Bluetooth controller or Apple SDK is available on the build host; macOS CI must establish Swift/iOS build results.
2. A dependency-free browser control preview in `apps/speak/research`, with clearly synthetic replay, source/session labels, ON/OFF, consent revocation, candidate confirmation, volume setting, and metadata-only export. Real decoding and speech remain blocked when trusted authorization or a compatible decoder is absent. Local flags or incoming text cannot establish authorization.
3. An independent Jaxon's Aura web workspace for user-supplied wording and voluntarily reported contextual cues. Preserve the original; present tentative interpretations, literal meaning, and a suggested clarification. Never diagnose neurotype, claim to know emotion/intent, or silently rewrite speech. Local processing only in this release; no microphone, scraping, Azure credentials, or shared sessions.
4. An independent Whisper Breaker emergency workspace for deliberate incident input, observed facts versus unverified reports, a bounded incident window, an authority-request record, and a metadata audit trail. A role label, claimed emergency, asserted legal basis, or non-consent selection cannot authorize capture, inference, export of sensitive content, or device control. A verifier is absent in production, so protected actions are denied. This release does not implement covert surveillance, thought extraction, LRAD actuation, or a blanket consent override.

## Controls and evidence

- OFF on startup; no automatic acquisition, restoration, or speech.
- Stop, revoke, and local deletion always work; revoke/stop invalidates late callbacks and candidate confirmation.
- Consent is scoped to the active workspace and session. Changing source/session clears pending output.
- Demo/replay is conspicuously labeled synthetic and cannot be promoted to live evidence.
- Device discovery is an inventory observation; RSSI is not identity, physiology, or decoded language.
- Preserve signal-derived candidate, any assistance, and user-confirmed text separately.
- Output authorization and scientific validity remain independent. Missing authority/decoder yields an explicit unavailable state.
- No health, commercial, payment, or SKYGRID network data is read or modified.
- Exports are user initiated and omit transcript/case content by default. An unsigned local activity record is not represented as a verified authorization receipt.

## Approaches considered

Extending the existing locked browser page alone cannot provide native Core Bluetooth on iPhone/iPad. A full clinical decoder and authority backend would require specifications and evidence not present in this task. The selected approach adds a native adapter and testable control surfaces while retaining explicit integration boundaries. Browser variations provide immediately reviewable local functionality without inventing recovered historical source.

## Verification

Existing Speak tests; meaningful new session, revocation, replay, source, timeout, emergency authority, and interpretation tests; local browser integration checks for the three workspaces; Swift package tests and iOS build on macOS CI when available. Report unsupported hardware and unrun checks separately from passed tests. Do not claim actual thought decoding, verified emotion inference, real BLE discovery, or native installation based on mock/replay tests.
