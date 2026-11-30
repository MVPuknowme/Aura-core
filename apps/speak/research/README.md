# Speak research controls

This is a new, independent control preview for Speak. The original application in
`apps/speak/` retains its activation lock. This preview demonstrates deliberate
session controls using three bundled synthetic phrases. It does not decode a
person's thoughts, capture a signal, or play speech.

## Run the three workspaces

From the repository root with Node.js 24 or later:

```powershell
node .\scripts\speak-research-server.mjs
```

Open <http://127.0.0.1:8091>. The launcher links to three independent pages:

| Route | Workspace | Implemented behavior |
| --- | --- | --- |
| `/speak/` | Speak research controls | Synthetic replay, consent, ON/OFF, candidate confirmation, volume setting, Stop and deletion |
| `/jaxons-aura/` | Jaxon's Aura | User-entered wording, possible interpretations, original-only view and clarifying questions |
| `/whisper-breaker/` | Whisper Breaker | Emergency-only incident intake, bounded local review and an unverified request draft |

The default server listens on this computer's loopback interface. A phone cannot
reach another computer's `127.0.0.1`; use a deliberately configured development
preview when reviewing the browser pages from another device. The browser preview
does not acquire Bluetooth data even on a device with a Bluetooth adapter.

The server serves only these workspace assets. Its `/health` response means the
preview server is responding, not that any capture or speech permission exists.

## Speak controls

1. Choose **Synthetic replay** and explicitly select local preview consent.
2. Choose **Turn ON preview**. A bundled sample appears after a short delay.
3. Inspect its provenance, then choose **Confirm this sample**. This confirms a
   synthetic phrase for the current session; it does not enable audio.
4. Use **Load next sample** to replace it, or **Stop / OFF** to clear pending and
   confirmed output. A delayed result cannot reactivate a stopped session.
5. Revoke consent, switch source, leave the page or let the five-minute window
   expire to close the session. Expiry and invalid clock changes are checked in
   the session core, including when a pending callback completes.
6. **Clear local session** removes the session and local activity. **Export metadata**
   downloads an unsigned control record without candidate or confirmed wording.

The volume control stores a setting only. **Speak** remains disabled, and its
underlying action also denies output. Choosing native Bluetooth leaves capture
unavailable in this page; it does not show a pretend device list.

## Native iPhone / iPad companion

[`ios/SpeakResearch`](../../../ios/SpeakResearch) contains the separate native
SwiftUI app and its pure Swift session core. Its README documents Xcode project
generation and installation. Discovery is an explicit, bounded scan of nearby
advertising BLE peripherals exposed by CoreBluetooth, followed by explicit
selection and connection. This cannot enumerate every device, paired accessory,
person, or Bluetooth Classic audio route.

The native live pipeline requires a compatible sensor, a documented service and
characteristic protocol, a validated decoder, and a trusted authorization and
revocation path. Those integrations are not present. Subscribing to sensor data,
live inference, and speech output remain denied. Device discovery or an established
BLE connection is not evidence of thought decoding or consent to capture content.

## Variations

Jaxon's Aura uses a small deterministic English phrase guide. It preserves exact
input and lists tentative readings without choosing a speaker's true feelings or
intent. Optional tone cues are reported by the user. No speech/audio emotion model,
clinical validation, Azure service or automatic language model is connected.
See its [README](../../jaxons-aura/README.md).

Whisper Breaker prepares a local emergency request only. A role, a reported
emergency, absent consent or a claimed legal basis never authorizes a protected
action. The one-to-fifteen-minute window cannot be extended in place. No responder
is contacted and no request is submitted. See its
[README](../../whisper-breaker/README.md).

All three workspaces keep content in page memory and provide explicit deletion.
Exports contain restricted metadata, not the entered narratives. Downloads and
clipboard text that the user explicitly saves remain outside that page's deletion
scope. The workspaces have no cloud client, persistent content store, telemetry,
wallet connection, shared authorization token, or sibling-app state import.

## Verification

Run the scoped core and server tests from the repository root:

```powershell
node --test apps/speak/default-off.test.mjs apps/speak/calibration.test.mjs tests/speak-review-lock.test.mjs apps/speak/research/session.test.mjs apps/jaxons-aura/interpretation.test.mjs apps/whisper-breaker/emergency-case.test.mjs tests/speak-research-server.test.mjs
```

The `Speak research controls` GitHub workflow also runs real Chrome interactions
and captures desktop/mobile screenshots. Its macOS job runs the native Swift
tests and builds the iOS Simulator app. These checks do not establish physical
Bluetooth behavior, accessibility with every assistive technology, clinical
effectiveness, legal authority, or accuracy of a future decoder.

To run the browser checks with a local Chrome installation:

```powershell
python -m pip install playwright==1.65.2
python tests/speak-workspaces-browser.py
```

`CHROME_EXECUTABLE` can select an installed Chrome binary. Screenshots default to
`/tmp/speak-browser-screenshots`; set `SPEAK_SCREENSHOT_DIR` to another location as
needed. Test input is synthetic and no device permission is requested.
