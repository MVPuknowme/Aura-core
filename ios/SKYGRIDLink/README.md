# SKYGRID Link for iPhone and iPad

SKYGRID Link lets an operator choose one Bluetooth accessory, connect it locally and optionally send a one-time link check to the SKYGRID Emergency Data On-Ramp. It has a separate iOS app target in Aura-Core so Aura Presence, Speak and the other apps keep their existing permissions.

## Run on your iPhone or iPad

1. On a Mac, open the Aura-Core checkout containing this change. Use Xcode 16.4 or a compatible newer version, XcodeGen 2.46.0 and a physical iPhone or iPad running iOS or iPadOS 17 or later. From the repository root, run the commands below.
2. In Xcode, select **SKYGRIDLink → Signing & Capabilities**. Select your development team and a unique bundle identifier if needed. Select your iPhone or iPad as the destination and press Run. Follow Apple’s prompts to trust the Mac and enable Developer Mode if required.
3. Wake your accessory and put it in discoverable mode. Tap **Scan nearby** and allow Bluetooth. The foreground scan runs for up to 12 seconds. Tap the accessory, verify that it is yours or that you have permission and confirm. Check for **Connected to this device**.
4. Tap **Disconnect** before choosing another device. You can use discovery and connection without a SKYGRID account, network, host or key.

```bash
cd ios/SKYGRIDLink
xcodegen generate
open SKYGRIDLink.xcodeproj
```

Core Bluetooth lists peripherals that advertise to this app. Some accessories only advertise intermittently, some do not allow connections and some require a vendor app. The list can differ from Settings. A name, local ID or strong signal cannot establish ownership. The displayed dBm value is from discovery. A successful connection does not establish pairing, device identity or sensor compatibility.

## Configure the optional pilot

Leave the host blank for local testing. To exchange a real receipt, use a single trusted pilot instance of [the Aura-Core gateway](../../api/runtime.mjs) reachable from the phone through an approved HTTPS hostname. No live host or credentials ship with this app.

1. On the gateway provision a **new, pilot-only** `SKYGRID_BLE_SECRET` through your secret manager. Use 32 random bytes encoded as 64 lowercase hex digits. Keep the text as UTF-8. Never reuse ingest, desktop monitor or proof keys. Set `SKYGRID_BLE_ENABLED=1` for that process. The desktop monitor can remain disabled. Leave production and other routes unchanged.
2. Route `POST /api/agent/signals` to that handler over trusted HTTPS on port 443. Preserve the body and signed headers. Disable request logging at the proxy. The [local operator](../../scripts/skygrid-operator-runner.mjs) can run behind an existing approved TLS proxy with Node 24, dependencies installed and `node --run operator:local`. A phone cannot reach the Mac’s loopback address directly. Do not expose the development listener to the internet.
3. In the generated app target’s **Build Settings → User-Defined**, set `SKYGRID_BLE_HOST` to the approved lowercase DNS hostname only. Omit the scheme, path and port. Build and run again. Regenerating the project resets this setting. Never add the key to the project, an environment file in the repository, screenshots or chat.
4. Have your pilot key ready before connecting. Switching to another app clears the session. Connect the accessory and verify the displayed destination. Enter the dedicated pilot key in the secure field, tap **Review SKYGRID check** and confirm **Send once**. The app discards the field on sending, cancellation or session cleanup. A verified receipt reference applies to that observation only. Copy it before disconnecting if needed.
5. To revoke access, disable the receiver and rotate or remove the pilot key. The phone never needs an ingest or proof secret. A shared pilot key authenticates the request. It does not attest to a person or accessory.

**What is sent** is limited to a connected status, iOS BLE mode, fixed source and type, timestamp, 30-second consent interval, fresh receipt reference and the reviewed policy digest. The app keeps the results list, local ID, name, RSSI and Bluetooth advertisement data off the network. HTTPS peers can still observe connection metadata such as the client IP.

**What the receipt means** is that the advisory gateway accepted a link observation. It grants no execution rights. After a user-approved connection drops, the app makes one foreground attempt to reconnect that same accessory. No enrollment, mesh routing, background reconnect, GATT reads or writes, continuous reporting, emergency dispatch, account activity or device activation occurs. Accessory telemetry would require an approved service and characteristic contract.

## Stops and errors

- The app keeps up to 128 results in memory and clears unselected results after 60 seconds. The Bluetooth connection attempt times out after 15 seconds. Disconnect, backgrounding or a radio reset clears the session and cancels pending work. Link loss cancels pending work and starts one 15-second foreground reconnect attempt to the same selected accessory. Failure, timeout, a second drop, or an inactive scene after selection clears the session. A new scan and approval are required. A request already delivered cannot be recalled.
- If access was denied, allow the app in **Settings → Privacy & Security → Bluetooth**. If you see **View only**, the advertisement did not explicitly indicate connectability.
- A failed or missing acknowledgement leaves delivery unconfirmed. Check the pilot host, dedicated key, clocks and [PNPK policy](../../bridge/skygrid-emergency-onramp.pnpk). After policy changes, review and update the LF-normalized digest in `Core/LinkReport.swift`. A mismatch blocks acceptance.
- The request uses an ephemeral session with a five-second resource timeout, no redirects and no queue or automatic application retries. A valid response needs HTTP 202, the gateway security marker and an authenticated acknowledgement for the exact payload and nonce. Use one receiver instance because replay protection is held in process memory.

## Verification

From the repository root with Node 24 and Swift, run the following commands. Linux uses Swift Crypto for the tests. Apple builds use system CryptoKit. The interoperability test uses a synthetic key and the repository gateway on IPv4 loopback.

```bash
swift test --package-path ios/SKYGRIDLink
node --test network-integrity/*.test.mjs tests/skygrid-intake-policy-core.test.mjs
node scripts/test-runtime-security.mjs
```

On a Mac, run `bash ios/SKYGRIDLink/verify.sh` to test, generate and build the simulator app and check its permission keys. Use a physical iPhone and iPad for the following release checks.

| Check | Expected result |
| --- | --- |
| Start, deny, then restore Bluetooth permission | No prompt before Scan. Denial leaves reporting unavailable. A fresh scan works after permission is restored. |
| Scan with a known accessory and a nonconnectable beacon | Each appears once when advertising. Only the connectable one offers review. |
| Cancel selection or disconnect while connecting | No new connection or receipt appears after a delayed callback. |
| Connect, then interrupt the accessory link while the app stays open | The app tries the selected accessory once, reports the outcome and clears the session after failure or timeout. |
| Restore the accessory after one drop, then drop it again | No second retry. Scan and approve again. |
| Open Control Center during reconnect or send review | Session and inputs clear. No automatic resume or resend. |
| Connect, turn off Bluetooth, then background the app | No background auto-reconnect. The next session starts empty. |
| Send to an approved pilot and repeat with a wrong pilot key | A valid check shows a receipt. A wrong key never produces a verified state. |
| Disconnect while sending | The session clears and a late receipt cannot be assigned to another accessory. |
