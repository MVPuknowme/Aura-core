import SpeakResearchCore
import SwiftUI

struct ContentView: View {
    @ObservedObject var controller: SpeakController
    @FocusState private var editingText: Bool
    private let ticker = Timer.publish(every: 0.5, on: .main, in: .common).autoconnect()

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    header
                    sourceControls
                    if controller.session.source == .demo {
                        demoControls
                    } else {
                        participantControls
                        bluetoothControls
                    }
                    outputControls
                    metadataControls
                }
                .frame(maxWidth: 760)
                .padding(18)
                .frame(maxWidth: .infinity)
            }
            .background(Color(red: 0.035, green: 0.055, blue: 0.10))
            .safeAreaInset(edge: .bottom, spacing: 0) { terminationControls }
            .navigationTitle("Speak Research")
            .navigationBarTitleDisplayMode(.inline)
            .onReceive(ticker) { _ in controller.refreshTime() }
            .fileExporter(isPresented: $controller.showingExporter,
                          document: controller.exportDocument, contentType: .json,
                          defaultFilename: "SpeakResearch-metadata", onCompletion: controller.exportCompleted)
        }
        .preferredColorScheme(.dark)
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("COMMUNICATION RESEARCH")
                .font(.caption.weight(.bold))
                .tracking(2)
                .foregroundStyle(.mint)
            HStack(alignment: .firstTextBaseline) {
                Text("Your controls.\nYour confirmation.")
                    .font(.largeTitle.weight(.bold))
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                Text(controller.session.isOn ? "ON" : "OFF")
                    .font(.headline.monospaced())
                    .padding(.horizontal, 13)
                    .padding(.vertical, 9)
                    .background(controller.session.isOn ? Color.mint.opacity(0.18) : Color.white.opacity(0.10), in: Capsule())
                    .foregroundStyle(controller.session.isOn ? .mint : .white)
                    .accessibilityLabel("Speak status: \(controller.session.isOn ? "ON" : "OFF")")
                    .accessibilityIdentifier("session-power")
            }
            Text("Visual synthetic replay and explicit Bluetooth inventory. This app does not decode thoughts or turn radio signals into speech.")
                .font(.body)
                .foregroundStyle(.secondary)
            Label(phaseDescription, systemImage: controller.session.isOn ? "circle.inset.filled" : "power")
                .font(.subheadline.weight(.semibold))
                .accessibilityIdentifier("session-phase")
            Text(controller.status)
                .font(.callout)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(14)
                .background(.white.opacity(0.055), in: RoundedRectangle(cornerRadius: 14))
                .accessibilityIdentifier("session-status")
        }
    }

    private var sourceControls: some View {
        VStack(alignment: .leading, spacing: 14) {
            sectionTitle("1", "Choose the source")
            Picker("Source", selection: Binding(get: { controller.session.source }, set: controller.selectSource)) {
                Text("Synthetic demo").tag(SpeakSource.demo)
                Text("Bluetooth inventory").tag(SpeakSource.bluetooth)
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("source-picker")
            Text("Changing the source ends this session and clears pending confirmation.")
                .font(.caption)
                .foregroundStyle(.secondary)
            Toggle(isOn: $controller.localConsent) {
                Text(controller.session.source == .demo
                     ? "I agree to a local synthetic demo and understand that it produces no live inference or audio."
                     : "I agree to a local inventory of advertising BLE devices and to connect only a device I choose and am authorized to use.")
                    .font(.callout)
            }
            .tint(.mint)
            .disabled(controller.session.isOn)
            .accessibilityIdentifier("local-consent")
            Button("Turn local controls ON") {
                editingText = false
                controller.beginSession()
            }
            .buttonStyle(.borderedProminent)
            .tint(.indigo)
            .disabled(!controller.localConsent || controller.session.isOn ||
                      (controller.session.source == .bluetooth && controller.session.bluetoothState != .poweredOn))
            .accessibilityIdentifier("begin-session")
            Text("Session \(controller.session.sessionID.uuidString.prefix(8)) · \(controller.session.source == .demo ? "SYNTHETIC" : "BLE METADATA")")
                .font(.caption.monospaced())
                .foregroundStyle(.secondary)
        }
        .card()
    }

    private var demoControls: some View {
        VStack(alignment: .leading, spacing: 14) {
            sectionTitle("2", "Replay and review")
            Label("SYNTHETIC SAMPLE — NO LIVE SIGNAL", systemImage: "play.rectangle")
                .font(.caption.weight(.bold))
                .foregroundStyle(.mint)
            Picker("Fixed demo sample", selection: $controller.selectedSample) {
                Text("Hello").tag(DemoSample.hello)
                Text("Water").tag(DemoSample.water)
                Text("Pause").tag(DemoSample.pause)
            }
            .pickerStyle(.segmented)
            Button("Replay synthetic sample") {
                editingText = false
                controller.replayDemo()
            }
            .buttonStyle(.borderedProminent)
            .tint(.indigo)
            .disabled(!controller.session.isOn)
            .accessibilityIdentifier("replay-sample")
            if controller.session.phase == .replaying {
                ProgressView("Loading a fixed demo fixture…")
            }
            if let candidate = controller.session.candidate {
                VStack(alignment: .leading, spacing: 12) {
                    labeledText("Original synthetic candidate", candidate.signalText)
                    if let assistance = candidate.assistedText {
                        labeledText("Illustrative assistance", assistance)
                    }
                    Text("The original sample and assisted wording are kept separate. Neither is evidence of a person's thoughts.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Text("Your wording to confirm")
                        .font(.subheadline.weight(.semibold))
                    TextField("Review or edit the wording", text: $controller.confirmationDraft, axis: .vertical)
                        .lineLimit(2...5)
                        .textFieldStyle(.roundedBorder)
                        .focused($editingText)
                        .disabled(controller.session.phase != .awaitingConfirmation)
                        .onChange(of: controller.confirmationDraft) { _, value in
                            if value.count > SpeakSession.maximumConfirmedTextLength {
                                controller.confirmationDraft = String(value.prefix(SpeakSession.maximumConfirmedTextLength))
                            }
                        }
                        .accessibilityIdentifier("confirmation-draft")
                    Text("\(controller.confirmationDraft.count)/500 characters · expires in \(max(0, Int(candidate.expiresAt.timeIntervalSinceNow))) seconds")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Button("Confirm wording for display") {
                        editingText = false
                        controller.confirmCandidate()
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(.teal)
                    .disabled(controller.session.phase != .awaitingConfirmation)
                    .accessibilityIdentifier("confirm-candidate")
                    if let confirmed = controller.session.confirmedText {
                        VStack(alignment: .leading, spacing: 6) {
                            Label("Confirmed by you · synthetic source", systemImage: "checkmark.circle.fill")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.mint)
                            Text(confirmed.text)
                                .font(.title3.weight(.medium))
                                .accessibilityIdentifier("confirmed-text")
                            Text("Display only. No speech output.")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        .padding(14)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(.mint.opacity(0.08), in: RoundedRectangle(cornerRadius: 14))
                    }
                }
            } else {
                Text("A fixed synthetic candidate will appear after you turn local controls ON and tap Replay. Confirmation never starts speech.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
        }
        .card()
    }

    private var participantControls: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Optional participant code").font(.headline)
            Text("Save one random code on this device. Anyone using the unlocked app can choose it. Each connection starts without a participant link.")
                .font(.callout)
                .foregroundStyle(.secondary)
            if let issue = controller.participantStorageIssue {
                Text(issue).accessibilityIdentifier("participant-storage-issue")
                Button("Retry reading code") { controller.reloadParticipantCode() }
                    .buttonStyle(.bordered)
                forgetParticipantButton
            } else if let code = controller.participantCode {
                Text(code.uuidString)
                    .font(.footnote.monospaced())
                    .privacySensitive()
                    .accessibilityIdentifier("participant-code")
                if controller.session.linkedParticipantID == code {
                    Label("Linked for this connection only", systemImage: "link")
                        .accessibilityIdentifier("participant-link-status")
                    Button("Unlink from connection") { controller.unlinkParticipant() }
                        .buttonStyle(.bordered)
                } else {
                    Text("No participant linked").accessibilityIdentifier("participant-link-status")
                    if controller.session.phase == .connected, let token = controller.session.activeToken,
                       let peripheral = token.peripheralID {
                        Text("Connected device: " + peripheral.uuidString)
                            .font(.footnote.monospaced())
                            .privacySensitive()
                        Button("Confirm my code for this connection") {
                            controller.confirmParticipant(code, connection: token)
                        }
                        .buttonStyle(.borderedProminent)
                        .accessibilityIdentifier("confirm-participant")
                    } else {
                        Text("To link your code, select and connect your device below.")
                            .font(.caption)
                    }
                }
                forgetParticipantButton
            } else {
                Button("Create my local code") { controller.createParticipantCode() }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("create-participant")
            }
        }
        .card()
    }

    private var forgetParticipantButton: some View {
        Button("Forget saved code", role: .destructive) { controller.forgetParticipantCode() }
            .buttonStyle(.bordered)
            .accessibilityIdentifier("forget-participant")
    }

    private var bluetoothControls: some View {
        VStack(alignment: .leading, spacing: 14) {
            sectionTitle("2", "Discover and select")
            Label("Last observed Bluetooth: \(bluetoothDescription)", systemImage: "antenna.radiowaves.left.and.right")
                .font(.subheadline.weight(.semibold))
                .accessibilityIdentifier("bluetooth-state")
            Text("Prepare and Scan refresh this observation. After Stop, the app no longer monitors radio changes.")
                .font(.caption)
                .foregroundStyle(.secondary)
            Text("Prepare Bluetooth while OFF. After iOS grants access, consent to a local session and tap Scan. Preparation alone does not scan.")
                .font(.callout)
                .foregroundStyle(.secondary)
            Button("Prepare Bluetooth") { controller.prepareBluetooth() }
                .buttonStyle(.bordered)
                .disabled(controller.session.isOn)
                .accessibilityIdentifier("prepare-bluetooth")
            HStack {
                Text("Scan duration")
                Spacer()
                Text("\(Int(controller.scanSeconds)) seconds").monospacedDigit()
            }
            Slider(value: $controller.scanSeconds, in: 1...60, step: 1)
                .tint(.mint)
                .disabled(controller.session.phase == .scanning)
                .accessibilityLabel("Scan duration in seconds")
            Button(controller.session.phase == .scanning ? "Scanning…" : "Scan advertising BLE devices") {
                editingText = false
                controller.startScan()
            }
            .buttonStyle(.borderedProminent)
            .tint(.indigo)
            .disabled(!controller.session.isOn || controller.session.phase != .ready || controller.session.bluetoothState != .poweredOn)
            .accessibilityIdentifier("scan-devices")
            Text("Scans stop after the selected duration, at most 60 seconds. This lists advertising BLE peripherals visible to iOS; it is not an inventory of all paired, Classic Bluetooth, or nonadvertising devices.")
                .font(.caption)
                .foregroundStyle(.secondary)
            if controller.session.discoveries.isEmpty {
                Text("No advertising peripherals observed in this session.")
                    .foregroundStyle(.secondary)
                    .padding(.vertical, 8)
            } else {
                Text("\(controller.session.discoveries.count) observed · tap a connectable device to select")
                    .font(.subheadline.weight(.semibold))
                ForEach(controller.session.discoveries) { observation in
                    peripheralRow(observation)
                }
            }
            HStack {
                Button("Connect selected") { controller.connectSelected() }
                    .buttonStyle(.borderedProminent)
                    .tint(.teal)
                    .disabled(controller.session.selectedPeripheralID == nil || controller.session.phase != .ready)
                    .accessibilityIdentifier("connect-selected")
                Button("Disconnect") { controller.stop(reason: .disconnected) }
                    .buttonStyle(.bordered)
                    .disabled(controller.session.phase != .connecting && controller.session.phase != .connected)
            }
            Text(controller.connectionDetail)
                .font(.callout)
                .accessibilityIdentifier("connection-detail")
            Text("Advertised names and RSSI are unverified inventory metadata. RSSI does not identify a person, measure physiology, or decode language.")
                .font(.caption)
                .foregroundStyle(.secondary)
            profileControls
            Button("Notifications unavailable") { controller.requestNotifications() }
                .buttonStyle(.bordered)
                .disabled(true)
                .accessibilityIdentifier("notifications-disabled")
        }
        .card()
    }

    private var profileControls: some View {
        DisclosureGroup("User-supplied service profile") {
            VStack(alignment: .leading, spacing: 12) {
                Text("Use only UUIDs documented by your device vendor. No vendor protocol is assumed. A saved profile checks service/characteristic metadata only; sensor reads and subscriptions remain blocked.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                TextField("Documented service UUID", text: $controller.serviceUUIDInput)
                    .textFieldStyle(.roundedBorder)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .focused($editingText)
                    .accessibilityLabel("Service UUID")
                TextField("Documented notify characteristic UUID", text: $controller.characteristicUUIDInput)
                    .textFieldStyle(.roundedBorder)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .focused($editingText)
                    .accessibilityLabel("Notify characteristic UUID")
                Button("Validate and save profile") {
                    editingText = false
                    controller.saveProfile()
                }
                .buttonStyle(.bordered)
                Text("Saving or clearing the profile turns controls OFF. Empty both fields to clear it. Accepted UUID forms: 4 or 8 hexadecimal digits, or the 36-character canonical form.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            .padding(.top, 12)
        }
    }

    private var outputControls: some View {
        VStack(alignment: .leading, spacing: 14) {
            sectionTitle("3", "Output boundary")
            Text(SpeakController.liveBoundary)
                .font(.callout)
                .foregroundStyle(.secondary)
            HStack {
                Label("App volume setting", systemImage: "speaker.wave.2")
                Spacer()
                Text("\(Int(controller.session.volume * 100))%").monospacedDigit()
            }
            Slider(value: Binding(get: { controller.session.volume }, set: controller.setVolume), in: 0...1)
                .tint(.mint)
                .accessibilityLabel("App volume setting")
                .accessibilityIdentifier("output-volume")
            Text("Stored for this local session only. There is currently no audio output, and this does not change system volume.")
                .font(.caption)
                .foregroundStyle(.secondary)
            Button("Live speech unavailable") { controller.requestSpeech() }
                .buttonStyle(.bordered)
                .disabled(true)
                .accessibilityIdentifier("live-speech-disabled")
        }
        .card()
    }

    private var metadataControls: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Local session record").font(.headline)
            Text("Export is optional and includes only session state and counts. It omits wording, participant codes, device identifiers, names, and service UUIDs. An unsigned local record is not a verified authorization receipt.")
                .font(.caption)
                .foregroundStyle(.secondary)
            Button("Export metadata only", systemImage: "square.and.arrow.up") {
                editingText = false
                controller.exportMetadata()
            }
            .buttonStyle(.bordered)
            Text("Session data stays in memory. An optional participant code stays on this device until you choose Forget or Delete. Files you exported remain in the location you chose.")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .card()
    }

    private var terminationControls: some View {
        HStack(spacing: 10) {
            Button("STOP") { editingText = false; controller.stop() }
                .buttonStyle(.borderedProminent)
                .tint(.red)
                .accessibilityLabel("Stop and turn OFF")
                .accessibilityIdentifier("stop-session")
            Button("Revoke") { editingText = false; controller.revokeConsent() }
                .buttonStyle(.bordered)
                .tint(.orange)
                .accessibilityLabel("Revoke consent")
                .accessibilityIdentifier("revoke-consent")
            Button("Delete") { editingText = false; controller.deleteLocalData() }
                .buttonStyle(.bordered)
                .accessibilityLabel("Delete local session data and saved participant code")
                .accessibilityIdentifier("delete-local-data")
        }
        .controlSize(.large)
        .font(.subheadline.weight(.bold))
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 12)
        .padding(.vertical, 12)
        .background(.ultraThinMaterial)
    }

    private func peripheralRow(_ observation: PeripheralObservation) -> some View {
        Button { controller.selectPeripheral(observation.id) } label: {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text(observation.name ?? "Unnamed peripheral").font(.headline)
                    Spacer(minLength: 6)
                    if controller.session.selectedPeripheralID == observation.id {
                        Image(systemName: "checkmark.circle.fill").foregroundStyle(.mint)
                    }
                }
                Text(observation.id.uuidString).font(.caption2.monospaced())
                Text("\(observation.rssi.map { "RSSI \($0) dBm" } ?? "RSSI unavailable") · \(observation.isConnectable ? "connectable" : "not connectable")")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                if !observation.advertisedServiceUUIDs.isEmpty {
                    Text("Advertised services: \(observation.advertisedServiceUUIDs.joined(separator: ", "))")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .lineLimit(3)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
            .background(.white.opacity(0.045), in: RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
        .disabled(!controller.session.isOn || !observation.isConnectable ||
                  (controller.session.phase != .scanning && controller.session.phase != .ready))
        .accessibilityHint("Selects this advertised peripheral. Connection requires a separate action.")
    }

    private func sectionTitle(_ number: String, _ title: String) -> some View {
        HStack(spacing: 10) {
            Text(number)
                .font(.caption.weight(.bold))
                .frame(width: 26, height: 26)
                .background(.indigo.opacity(0.4), in: Circle())
            Text(title).font(.title3.weight(.semibold))
        }
    }

    private func labeledText(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            Text(value).font(.body)
        }
    }

    private var phaseDescription: String {
        switch controller.session.phase {
        case .off: return "OFF · no acquisition or output"
        case .ready: return "Ready for your explicit action"
        case .scanning: return "Scanning advertising BLE metadata"
        case .connecting: return "Connecting to your selection"
        case .connected: return "Connected · metadata only"
        case .replaying: return "Preparing synthetic replay"
        case .awaitingConfirmation: return "Awaiting your confirmation · synthetic"
        case .confirmed: return "Confirmed wording · display only"
        }
    }

    private var bluetoothDescription: String {
        switch controller.session.bluetoothState {
        case .unknown: return "not prepared"
        case .resetting: return "resetting"
        case .unsupported: return "unsupported on this device"
        case .unauthorized: return "permission denied"
        case .poweredOff: return "powered off"
        case .poweredOn: return "powered on"
        }
    }
}

private extension View {
    func card() -> some View {
        self.padding(18)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.white.opacity(0.055), in: RoundedRectangle(cornerRadius: 20))
            .overlay(RoundedRectangle(cornerRadius: 20).stroke(Color.white.opacity(0.07), lineWidth: 1))
    }
}

#Preview { ContentView(controller: SpeakController()) }
