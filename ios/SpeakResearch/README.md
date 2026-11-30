# Speak Research for iPhone and iPad

Choose **Bluetooth**, start a local session, and tap **Scan for 10 seconds**. The list shows nearby BLE advertisements visible to the app. Select a connectable device, then tap **Connect to this device**. Speak owns at most one connection at a time.

**Stop this device** releases the selection and cancels Speak’s pending or active connection to that peripheral. The inventory and session stay available. Reconnecting requires selecting the device and tapping Connect again. **Stop session** clears the inventory, releases the connection, and ends consent.

Device controls run on the phone or iPad through Core Bluetooth. The native target links the local `SpeakResearchCore` package. It has no SKYGRID validator endpoint, credentials, or routing dependency. The synthetic replay is available offline.

## Verify the controls

Run `swift test --package-path ios/SpeakResearch` from the repository root. The native CI job also generates the Xcode project and builds the iOS Simulator target from a checkout containing only this directory.

For a hardware check, use two identifiable BLE accessories. Select A and tap Stop while the connection is pending. Select B, connect, and verify B stays selected when A finishes disconnecting. Repeat after A has connected and confirm that returning to A requires a fresh selection and connection request.
