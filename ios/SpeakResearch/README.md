# Speak Research for iPhone and iPad

The dashboard opens OFF and silent. Choose **Demo** for a generated signal or **Bluetooth** for the radio strength of a peripheral you explicitly connect. Gain changes the displayed level. Tap the tone button to hear that level as pitch through the current iOS audio output. The system controls set listening volume and select compatible outputs.

**Open on iPad.** Download the Speak Research iPad playground ZIP, tap it in Files to unzip it, then open **Speak Research.swiftpm** in Swift Playgrounds and tap **Run App**. The ZIP contains the complete app project. You can also build the native Xcode target below.

**Using Bluetooth.** Open the detailed controls, choose Bluetooth inventory, prepare the radio, give local consent, scan, select your peripheral and connect. Return to the dashboard and turn the meter on. The raw reading is in dBm. A missing or stale reading leaves audio unavailable. The dashboard does not record audio, acquire brain signals, infer thoughts, or produce speech.

## What works

| Control | Implemented behavior |
| --- | --- |
| Startup | OFF, no acquisition, no automatic permission prompt, no restored session. |
| Source | Synthetic demo or Bluetooth inventory. Changing source stops the session and requires fresh local consent. |
| Local controls ON | Requires an explicit session consent toggle. Enables visual replay or explicit inventory controls; it is not approval for live inference or audio. |
| Prepare Bluetooth | Explicitly initializes Core Bluetooth and checks availability/OS permission. Does not scan. |
| Scan | A separate tap scans without a service filter, listing every advertising BLE peripheral delivered by iOS. Default 10 seconds; selectable 1–60 seconds; maximum 60 seconds. |
| Selection and connection | Selecting an observed connectable device stops scanning. Connection requires a separate tap and has a 30-second timeout. No automatic reconnection. |
| Participant code | A participant can choose to save one random code on this iPhone or iPad. Linking it to a connected peripheral requires a separate confirmation for each connection. Speak keeps the link in memory and omits it and the code from exports. |
| Service profile | User supplies the vendor-documented service and notify-characteristic UUIDs. Accepts only 16-bit, 32-bit, or canonical 128-bit UUID syntax. No defaults or invented vendor protocol. Saving/clearing turns controls OFF. |
| Connected metadata | If a profile was supplied, discovers only its service and characteristic metadata and reports whether Notify/Indicate is advertised. Does not read characteristic values, subscribe, or write. |
| Synthetic replay | Replays one of three fixed fixtures with explicit synthetic provenance. Preserves original sample, illustrative assistance, and user-confirmed wording separately. |
| Confirmation | Requires an active unexpired synthetic candidate, its exact ID/session/epoch, and 1–500 nonblank characters. Candidate and confirmation expire after 30 seconds from candidate creation, with a monotonic native deadline bound to the exact candidate/token. Nothing is spoken automatically or manually. |
| Gain and output | The dashboard scales the meter by 0.5–4×. An explicit tap plays one short nonverbal tone. The separate advanced volume setting belongs to the visual research session. |
| Stop / revoke / delete | Always available and independent of authority or device connectivity. State is invalidated before transport cancellation. Delete also removes the saved participant code and clears the service profile, draft, inventory, and local volume setting. |
| Export | Explicit file export of unsigned session metadata and counts. No wording, peripheral identifiers, names, service UUIDs, or raw sensor values. It is not a verified authorization receipt. |

Advertising names and local peripheral UUIDs are inventory observations, not authenticated device/person identity. RSSI is displayed only as radio metadata. An unfiltered BLE scan cannot enumerate every paired, Classic Bluetooth, nonadvertising, hidden, or inaccessible connection. iOS decides which advertising peripherals it delivers.

The BLE inventory does not sample EEG. A 0.4–8 Hz analysis would require an independently recorded, time-stamped waveform from a documented sensor. Advertisement times and RSSI are radio observations. Speak does not use either to enroll a person, assign a participant code, or infer words.

The radio badge says **Last observed Bluetooth**. Stop retires its observer, so the badge does not claim to track radio changes while OFF. Prepare and each explicit scan refresh availability.

## Running the app

Requires macOS with Xcode 16.4 or a compatible newer toolchain and XcodeGen. The app deployment target is iOS 17 for iPhone and iPad. SwiftPM uses tools version 5.10; the Xcode project selects Swift 5 language mode. There are no third-party runtime or package dependencies.

To produce the downloadable iPad project, run `python3 ios/SpeakResearch/package-playground.py Speak-Research-iPad.zip` from the repository root.

To build with Xcode:

```sh
swift test --package-path ios/SpeakResearch
xcodegen generate --spec ios/SpeakResearch/project.yml
xcodebuild -project ios/SpeakResearch/SpeakResearch.xcodeproj \
  -scheme SpeakResearch \
  -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' \
  CODE_SIGNING_ALLOWED=NO build
```

Open the generated project, choose the `SpeakResearch` scheme, select an iPhone or iPad simulator/device, and run. A physical-device installation needs your normal Apple signing configuration; none is included here. Generated project files are not committed.

The UI smoke tests can run on an available simulator. Check the names returned by `xcrun simctl list devices available`, then use a matching destination, for example:

```sh
xcodebuild -project ios/SpeakResearch/SpeakResearch.xcodeproj \
  -scheme SpeakResearch \
  -destination 'platform=iOS Simulator,name=iPhone 16 Pro' \
  CODE_SIGNING_ALLOWED=NO test
```

The simulator can review the visual controls. It is not evidence of successful real-device BLE discovery or a compatible sensor protocol.

## Review flows

### Synthetic phrase review

Open the detailed controls from the dashboard.

1. Leave the source on **Synthetic demo**. Review the local consent statement and turn local controls ON.
2. Choose Hello, Water, or Pause and tap **Replay synthetic sample**.
3. Inspect the original sample and the separate illustrative assistance. Edit the proposed wording if desired, then tap **Confirm wording for display** within 30 seconds.
4. Confirm that the result stays labeled synthetic and that live speech is unavailable. Stop, revoke, or delete; the candidate and confirmed text disappear.

### BLE inventory on a supported physical device

1. Select **Bluetooth inventory** while OFF, then tap **Prepare Bluetooth** and respond to the iOS permission prompt. If preparation was interrupted by a background transition, tap Prepare again. There is no automatic resume.
2. After the radio reports powered on, review local consent and turn local controls ON.
3. Choose a duration and tap **Scan advertising BLE devices**. Inspect the metadata-only list. A blank list means no eligible advertisements were delivered during that window; it does not prove that no Bluetooth device exists nearby.
4. Tap a connectable peripheral you are authorized to use, then tap **Connect selected**. Confirm the distinction between Selected, Connecting, and Connected. A successful connection is metadata-only.
5. To inspect a documented profile, enter both UUIDs and save. This turns controls OFF. Begin a fresh session, rescan, select, and connect. Profile syntax and a matching characteristic do not establish sensor compatibility, scientific validity, professional approval, or permission to subscribe.
6. Test Stop during scan and connect, permission/radio loss, disconnect, backgrounding, and source changes. No late callback may restore acquisition, no notification stream should start, and returning to the app must leave the session OFF.

### Participant code on a shared or personal device

1. In the Bluetooth workspace, opt in to saving a participant code. Speak generates a random UUID on this device. The code identifies a local profile. It contains no name, medical details, or Bluetooth address.
2. Start a consented Bluetooth session, select the peripheral you intend to use, and connect. Once Speak reports a connection, confirm the link to the saved code. Discovery, device selection and reconnection each leave the participant unlinked.
3. To check the boundary with physical hardware, stop and reconnect the same peripheral. Verify a fresh confirmation is required. Unlinking ends the association for the current connection. Forgetting the code removes it from this device. A later enrollment creates a new code.
4. Only one participant code can be saved in this app at a time. On a shared iPad, forget the previous participant’s code before enrolling the next participant. A link records the operator’s explicit choice and does not verify who is wearing or holding a device.

## Cancellation and callback ownership

The Foundation model issues an `OperationToken` binding session UUID, epoch, source, and optional peripheral UUID. Stop, revocation, deletion, disconnect, source/profile changes, expiry, and radio/permission loss invalidate pending work. Tokens are correlation identifiers, not authorization grants.

The native adapter adds an independent transport identity check because Core Bluetooth callbacks do not carry application epochs. Every explicit scan creates a new central-manager/delegate context. That context retains the scan token and accepts **at most one** explicit connection attempt with an immutable connection token. Old callbacks cannot be relabeled with a later connection token for the same device. Retiring a context clears its delegates and invalidates it before asking Core Bluetooth to cancel.

A monotonic dispatch deadline bounds scan/connection requests and each displayed candidate. Candidate expiry checks both the exact candidate ID and its operation token, so a stale timer cannot clear a newer replay or session. The confirmation action also checks a pure `CandidateConfirmationLease` against current monotonic process uptime before accepting any wording; an overdue action is rejected even when queued cleanup has not run. This lease is only a local display deadline and cannot authorize live output. The model independently checks session times, callback deadlines, and backward clock movement between periodic ticks. There is no state restoration, background mode, automatic peripheral retrieval, or automatic reconnection. App inactivity during an active session stops it. Backgrounding also retires an idle Bluetooth preparation context.

Canceling this app's BLE connection does not assert that iOS or another app has physically disconnected its own link to the same device. The UI reports the state of this app's connection only.

## Data and integration boundaries

The optional participant code is saved in a file in the app’s private Application Support directory, with complete file protection and backup exclusion. Session state and participant-to-device links stay in memory. The user can export an unsigned metadata document that omits both participant and peripheral identifiers. There is no network client, cloud processing, microphone, speech recognition, HealthKit entitlement, payment/wallet access, or access to sibling application credentials. The Info.plist permission text requests Bluetooth access only. Deleting local data cannot remove files previously exported to a user-chosen location.

`GuardedSpeechOutput` contains native cancellation wiring and consults the hard-denied live gate. Speech remains disabled. DashboardToneOutput temporarily activates a playback-only audio session for the generated tone. The app acquires no microphone samples or peripheral characteristic values.

A future integration requires the independent professional review, informed revocable consent, scoped grant verification, revocation, trustworthy device/session binding, validated read-only sensor protocol, scientifically supported decoder, and output enforcement described in [the original Speak professional-review boundary](../../docs/speak-professional-review-boundary.md). Those are unresolved dependencies, not capabilities this controller has implemented. Do not replace them with local checkboxes, imported unsigned JSON, or a client-side `approved` flag.

## Verification scope

The portable XCTest suite covers default OFF, consent, hard live denial, scan bounds, discovery/selection, connection timeout, stale callbacks, new sessions/source changes, revocation/backgrounding, radio loss, synthetic provenance, confirmation expiry and bounds, invalid UUIDs/timestamps, volume, deletion, and content-free metadata export. Participant tests cover connection-specific confirmation, reconnecting the same peripheral and removal on session invalidation. The UI tests cover the launch dashboard, gain and tone controls, startup/termination controls, explicit synthetic confirmation followed by Stop, and saving, forgetting and deleting a participant code across launches.

The tests were written before production behavior. The first macOS CI run compiled the inert API shell and executed 25 tests with the expected assertion failures. The first complete implementation subsequently passed all 25 tests and built for the iOS Simulator. Three expiry regression tests expanded the suite to 28; two of those tests reproduced the clock rollback and missing-expiry behavior on macOS before the fixes. Three production-guard tests then expanded the suite to 31, covering an overdue confirmation before timer cleanup, a stale lease, and invalid monotonic inputs. This development host has no Swift compiler, Apple SDK, or usable Bluetooth controller; check the PR's macOS CI for the final expanded test/build/UI-test result. Real BLE hardware behavior, device compatibility, clinical validity, and device installation remain separate validation tasks.

## Source map

- `Sources/SpeakResearchCore/SpeakSession.swift`: pure Foundation state machine, validation, provenance, and metadata encoding.
- `Tests/SpeakResearchCoreTests/SpeakSessionTests.swift`: portable behavior and race tests.
- `App/BluetoothTransport.swift`: explicit Core Bluetooth inventory, one-shot selected connection, metadata discovery, and context cancellation.
- `App/SpeakController.swift`: serialized UI actions, delegate events, replay scheduling, export, and termination.
- `App/GuardedSpeechOutput.swift`: denied speech activation and independent cancellation.
- `App/ContentView.swift`, `App/SpeakResearchApp.swift`: accessible SwiftUI controls and scene-lifecycle termination.
- `UITests/SpeakResearchUITests.swift`: simulator UI smoke tests.
- `project.yml`: XcodeGen application and UI-test targets.

## Apple API references

- [Scanning for advertising peripherals](https://developer.apple.com/documentation/corebluetooth/cbcentralmanager/scanforperipherals(withservices:options:)): a nil service filter includes all discovered advertising peripherals regardless of services.
- [Connecting to a peripheral](https://developer.apple.com/documentation/corebluetooth/cbcentralmanager/connect(_:options:)): Core Bluetooth connection attempts have no built-in timeout; this adapter imposes one.
- [Canceling an app connection](https://developer.apple.com/documentation/corebluetooth/cbcentralmanager/cancelperipheralconnection(_:)): cancellation is asynchronous and does not guarantee another app's underlying link ends.
- [Bluetooth usage-description key](https://developer.apple.com/documentation/bundleresources/information-property-list/nsbluetoothalwaysusagedescription).
