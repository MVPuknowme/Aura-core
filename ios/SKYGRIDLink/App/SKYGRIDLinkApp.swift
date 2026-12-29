import SwiftUI

@main
struct SKYGRIDLinkApp: App {
    var body: some Scene {
        WindowGroup { LinkScreen() }
    }
}

@MainActor
struct LinkScreen: View {
    private struct Selection: Identifiable {
        let device: NearbyDevice
        let id: UUID // scan generation
    }

    @Environment(\.scenePhase) private var scene
    @StateObject private var radio = BluetoothController()
    @State private var pending: Selection?
    @State private var secret = ""
    @State private var review: UUID?

    private var link: LinkSession { radio.link }

    var body: some View {
        NavigationStack {
            List {
                status
                if link.selected != nil {
                    if link.phase == .connected { reporting }
                } else if !link.devices.isEmpty {
                    results
                }
            }
            .navigationTitle("SKYGRID Link")
            .alert(item: $pending) { item in
                Alert(
                    title: Text("Connect to this accessory?"),
                    message: Text("\(item.device.name) · \(shortID(item.device))\n\nNames can be imitated. Only connect if you own this accessory or have permission. This approval allows one automatic retry while the app is active. Switching away ends the connection. This step stays on your device."),
                    primaryButton: .default(Text("I have permission")) {
                        guard scene == .active else { return }
                        radio.connect(item.device, scan: item.id)
                    },
                    secondaryButton: .cancel()
                )
            }
            .confirmationDialog("Send this connection check?", isPresented: Binding(
                get: { review != nil }, set: { if !$0 { review = nil } }
            ), titleVisibility: .visible, presenting: review) { scan in
                Button("Send once") {
                    defer { secret = "" }
                    guard scene == .active else { return }
                    radio.sendOnce(secret: secret, scan: scan)
                }
                Button("Cancel", role: .cancel) { secret = "" }
            } message: { _ in
                Text("Send one connected status with timestamps, a policy digest and a random receipt reference to \(SKYGRIDClient.host). The receiver has 30 seconds to accept it. Your accessory details stay here.")
            }
        }
        .tint(.indigo)
        .privacySensitive()
        .overlay { if scene != .active { Color(uiColor: .systemBackground).ignoresSafeArea() } }
        .onChange(of: link.generation) { _, _ in resetInputs() }
        .onChange(of: scene, initial: true) { _, phase in
            radio.updateActivity(phase == .active)
            if phase != .active { resetInputs() }
            // System permission prompts may briefly make the scene inactive.
            if phase == .background { clear() }
        }
        .onDisappear { clear() }
    }

    private var status: some View {
        Section {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Image(systemName: link.phase == .connected ? "checkmark.circle.fill" : "antenna.radiowaves.left.and.right")
                        .foregroundStyle(link.phase == .connected ? Color.green : Color.indigo)
                        .font(.title2)
                    Text(link.selected?.name ?? "Nearby accessories").font(.headline)
                    Spacer()
                    if [.scanning, .preparing, .connecting].contains(link.phase) { ProgressView() }
                }
                if let selected = link.selected { details(selected) }
                Text(radio.note).foregroundStyle(.secondary).accessibilityIdentifier("link-status")
                controls
            }
            .padding(.vertical, 8)
        } footer: {
            Text(link.selected == nil
                 ? "Only advertising accessories appear. Scanning stays on this device. Leaving the app clears the session."
                 : "Disconnecting stops this app’s link and clears its results. A check already sent can’t be recalled.")
        }
    }

    @ViewBuilder
    private var controls: some View {
        switch link.phase {
        case .idle, .results:
            Button {
                radio.scan()
            } label: {
                Label(link.phase == .idle ? "Scan nearby" : "Scan again", systemImage: "dot.radiowaves.left.and.right")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier("scan-nearby")
            if link.phase == .results {
                Button("Clear results", role: .destructive) { clear() }.buttonStyle(.bordered)
            }
        case .scanning:
            Button("Stop scanning") { radio.finishScan() }.buttonStyle(.bordered)
        case .preparing, .connecting, .connected:
            Button(link.phase == .connected ? "Disconnect" : "Cancel", role: .destructive) {
                clear()
            }.buttonStyle(.bordered)
        }
    }

    private var results: some View {
        Section("Discovered · \(link.devices.count)") {
            ForEach(link.devices) { device in
                Button {
                    radio.finishScan()
                    pending = Selection(device: device, id: link.generation)
                } label: {
                    VStack(alignment: .leading, spacing: 5) {
                        Text(verbatim: device.name).font(.headline).foregroundStyle(.primary)
                        details(device)
                        Text(device.connectable ? "Review connection" : "View only")
                            .font(.subheadline)
                    }
                }
                .disabled(!device.connectable)
            }
        }
    }

    private func shortID(_ device: NearbyDevice) -> String {
        String(device.id.uuidString.prefix(8))
    }

    private func details(_ device: NearbyDevice) -> some View {
        let signal = device.rssi.map { "\($0) dBm at discovery" } ?? "Signal unavailable"
        return Text("\(shortID(device)) · \(signal)").font(.footnote.monospacedDigit())
            .foregroundStyle(.secondary)
    }

    @ViewBuilder
    private var reporting: some View {
        Section {
            switch link.sharing {
            case .local:
                if let url = LinkReport.endpoint(host: SKYGRIDClient.host) {
                    Text(verbatim: url.absoluteString).font(.footnote.monospaced())
                    SecureField("Pilot key · 64 lowercase hex digits", text: $secret)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .onChange(of: secret) { _, value in
                            if value.utf8.count > 64 { secret = "" }
                        }
                    Button("Review SKYGRID check") { review = link.generation }
                        .disabled(!LinkReport.validKey(secret))
                } else {
                    Label("Local connection only", systemImage: "lock.fill").font(.headline)
                    Text("This build has no approved pilot host. Set SKYGRID_BLE_HOST in Xcode to enable connection checks.")
                }
            case .sending:
                ProgressView("Waiting for SKYGRID…")
            case .verified(let reference):
                Label("SKYGRID verified the check", systemImage: "checkmark.seal.fill")
                    .foregroundStyle(.green)
                Text(verbatim: reference).font(.caption.monospaced()).textSelection(.enabled)
            case .unconfirmed:
                Text("No verified receipt. Delivery is uncertain. Check the pilot configuration and reconnect to try again.")
            }
        } header: {
            Text("SKYGRID · Optional")
        } footer: {
            Text("Only a connection check is shared. Device names, IDs and signal strength stay local. SKYGRID cannot control this accessory.")
        }
    }

    private func resetInputs() {
        secret = ""
        pending = nil
        review = nil
    }

    private func clear() {
        resetInputs()
        radio.stop()
    }
}
