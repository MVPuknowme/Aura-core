import SpeakResearchCore
import SwiftUI
import UniformTypeIdentifiers

@main
@MainActor
struct SpeakResearchApp: App {
    @StateObject private var controller = SpeakDeviceController()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            SpeakControls(controller: controller)
                .onChange(of: scenePhase) { _, phase in
                    if phase == .background { controller.background() }
                }
        }
    }
}

private struct SpeakControls: View {
    @ObservedObject var controller: SpeakDeviceController
    @State private var metadata: SessionMetadata?
    @State private var exporting = false
    @State private var exportError: String?

    private var session: SpeakSession { controller.session }

    var body: some View {
        NavigationStack {
            Form {
                Section("Session") {
                    Picker("Source", selection: Binding(
                        get: { session.source }, set: { controller.selectSource($0) }
                    )) {
                        Text("Synthetic replay").tag(SpeakSource.demo)
                        Text("Bluetooth").tag(SpeakSource.bluetooth)
                    }
                    LabeledContent("Session", value: session.isOn ? "On" : "Off")
                    if !session.isOn {
                        Button("Give consent and start session") {
                            controller.beginSession(consent: true)
                        }
                    }
                    Button("Stop session", role: .destructive) { controller.stop() }
                }

                if session.source == .bluetooth {
                    BluetoothControls(controller: controller)
                } else {
                    DemoControls(controller: controller)
                }

                Section("Output") {
                    LabeledContent("Volume", value: session.volume.formatted(.percent))
                    Slider(value: Binding(
                        get: { session.volume }, set: { controller.setVolume($0) }
                    ), in: 0...1)
                    .accessibilityLabel("Volume")
                    Text("Live decoding and speech are unavailable.")
                }

                Section("Local data") {
                    Button("Export session metadata") {
                        guard let data = session.metadataJSON(now: Date()) else { return }
                        metadata = SessionMetadata(data)
                        exporting = true
                    }
                    if let exportError { Text(exportError) }
                    Button("Revoke consent") { controller.revokeConsent() }
                    Button("Delete local data", role: .destructive) {
                        metadata = nil
                        exportError = nil
                        controller.deleteLocalData()
                    }
                }
            }
            .navigationTitle("Speak Research")
            .fileExporter(
                isPresented: $exporting,
                document: metadata,
                contentType: .json,
                defaultFilename: "Speak-metadata"
            ) { result in
                metadata = nil
                if case let .failure(error) = result {
                    exportError = error.localizedDescription
                } else {
                    exportError = nil
                }
            }
        }
    }
}

private struct BluetoothControls: View {
    @ObservedObject var controller: SpeakDeviceController
    private var session: SpeakSession { controller.session }

    var body: some View {
        Section("Nearby Bluetooth devices") {
            LabeledContent("Bluetooth", value: radioDescription)
            Button(session.phase == .scanning ? "Scanning…" : "Scan for 10 seconds") {
                controller.startScan()
            }
            .disabled(!session.isOn || session.bluetoothState != .poweredOn || session.phase != .ready)

            ForEach(session.discoveries) { device in
                VStack(alignment: .leading, spacing: 6) {
                    Text(device.name ?? "Unnamed device").font(.headline)
                    Text(device.id.uuidString)
                        .font(.caption.monospaced())
                        .foregroundStyle(.secondary)
                    if session.selectedPeripheralID == device.id {
                        if session.phase == .connecting {
                            Text("Connecting…")
                        } else if session.connectedPeripheralID == device.id {
                            Text("Connected")
                        } else {
                            Button("Connect to this device") { controller.connect() }
                                .buttonStyle(.bordered)
                        }
                        Button("Stop this device", role: .destructive) {
                            controller.stopDevice(device.id)
                        }
                        .buttonStyle(.bordered)
                        .accessibilityLabel("Stop \(device.name ?? device.id.uuidString)")
                    } else if device.isConnectable {
                        Button("Select device") { controller.selectDevice(device.id) }
                            .buttonStyle(.bordered)
                            .disabled(session.phase != .scanning && session.phase != .ready)
                    } else {
                        Text("Advertising only").foregroundStyle(.secondary)
                    }
                }
            }
        }
    }

    private var radioDescription: String {
        switch session.bluetoothState {
        case .unknown: return "Unknown"
        case .resetting: return "Resetting"
        case .unsupported: return "Unsupported"
        case .unauthorized: return "Permission required"
        case .poweredOff: return "Off"
        case .poweredOn: return "On"
        }
    }
}

private struct DemoControls: View {
    @ObservedObject var controller: SpeakDeviceController
    private var session: SpeakSession { controller.session }

    var body: some View {
        Section("Synthetic replay") {
            Menu("Play a sample") {
                ForEach(DemoSample.allCases, id: \.self) { sample in
                    Button(sample.rawValue.capitalized) { controller.replay(sample) }
                }
            }
            .disabled(!session.isOn)
            if let candidate = session.candidate {
                LabeledContent("Sample text", value: candidate.signalText)
                if let assistance = candidate.assistedText {
                    LabeledContent("Suggested wording", value: assistance)
                }
                if let confirmed = session.confirmedText {
                    LabeledContent("Your confirmed text", value: confirmed.text)
                } else {
                    CandidateEditor(candidate: candidate) { text in
                        controller.confirm(candidate.id, text: text)
                    }
                    .id(candidate.id)
                }
            }
        }
    }
}

private struct CandidateEditor: View {
    let candidate: SpeakCandidate
    let confirm: (String) -> Void
    @State private var text = ""

    var body: some View {
        TextField("Your wording", text: $text, axis: .vertical)
            .onAppear { text = candidate.assistedText ?? candidate.signalText }
        Button("Confirm text") { confirm(text) }
            .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                      || text.count > SpeakSession.maximumConfirmedTextLength)
    }
}

private struct SessionMetadata: FileDocument {
    static let readableContentTypes: [UTType] = [.json]
    let data: Data

    init(_ data: Data) { self.data = data }

    init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents else {
            throw CocoaError(.fileReadCorruptFile)
        }
        self.data = data
    }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}
