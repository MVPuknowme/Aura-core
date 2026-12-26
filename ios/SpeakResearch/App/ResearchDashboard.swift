import Combine
import SpeakResearchCore
import SwiftUI

struct ResearchDashboard: View {
    @ObservedObject var controller: SpeakController
    @StateObject private var audio = DashboardToneOutput()
    @Environment(\.scenePhase) private var scenePhase
    @State private var enabled = false
    @State private var gain = 1.0
    @State private var demoStart: TimeInterval = 0
    @State private var elapsed: TimeInterval = 0
    @State private var showingDetails = false
    private let ticker = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Toggle("Meter power", isOn: Binding(get: { enabled }, set: changePower))
                        .font(.headline)
                        .accessibilityIdentifier("dash-power")

                    Picker("Signal source", selection: Binding(get: { controller.session.source },
                                                              set: changeSource)) {
                        Text("Demo").tag(SpeakSource.demo)
                        Text("Bluetooth").tag(SpeakSource.bluetooth)
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("dash-source")

                    signalPanel
                    audioPanel

                    Button("Device & session controls", systemImage: "slider.horizontal.3") {
                        pauseMeter()
                        showingDetails = true
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("dash-details")

                    if !enabled && controller.session.isOn {
                        Button("Stop active session", role: .destructive) { changePower(false) }
                            .buttonStyle(.bordered)
                    }
                }
                .padding(20)
                .frame(maxWidth: 620)
                .frame(maxWidth: .infinity)
            }
            .navigationTitle("Speak")
            .onReceive(ticker) { _ in updateMeter() }
            .onChange(of: controller.session.source) { _, _ in pauseMeter() }
            .onChange(of: controller.session.isOn) { wasOn, isOn in
                if wasOn && !isOn { pauseMeter() }
            }
            .onChange(of: controller.session.connectedPeripheralID) { previous, current in
                if previous != nil && previous != current { pauseMeter() }
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .background || (phase == .inactive && (enabled || controller.session.isOn)) {
                    pauseMeter()
                    controller.stop(reason: .backgrounded)
                }
            }
            .sheet(isPresented: $showingDetails) {
                VStack(spacing: 0) {
                    HStack {
                        Spacer()
                        Button("Done") { showingDetails = false }
                            .frame(minWidth: 50, minHeight: 44)
                            .accessibilityIdentifier("dash-done")
                    }
                    .padding(.horizontal)
                    ContentView(controller: controller)
                }
                .preferredColorScheme(.dark)
            }
        }
    }

    private var signalPanel: some View {
        GroupBox {
            VStack(alignment: .leading, spacing: 12) {
                Text(levelText)
                    .font(.title.bold().monospacedDigit())
                    .accessibilityIdentifier("dash-level")
                ProgressView(value: displayedLevel ?? 0)
                    .tint(.indigo)
                    .accessibilityHidden(true)
                Text(sourceDetail).font(.callout).foregroundStyle(.secondary)
                HStack {
                    Text("Meter gain")
                    Spacer()
                    Text(gain.formatted() + "×").monospacedDigit()
                }
                Slider(value: $gain, in: 0.5...4, step: 0.25)
                    .accessibilityLabel("Meter gain")
                    .accessibilityValue(gain.formatted() + " times")
                    .accessibilityIdentifier("dash-gain")
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } label: {
            Label("Signal level", systemImage: "waveform")
        }
    }

    private var audioPanel: some View {
        GroupBox {
            VStack(alignment: .leading, spacing: 10) {
                Text(audio.routeName)
                    .font(.headline)
                SystemAudioRouteControl()
                    .frame(maxWidth: .infinity)
                    .frame(height: 44)
                Button("Play level tone", systemImage: "speaker.wave.2") {
                    // Recheck freshness at the tap even if a scheduled tick has been delayed.
                    if controller.session.source == .bluetooth { controller.refreshTime() }
                    guard let level = displayedLevel else { return }
                    audio.play(level: level)
                }
                .buttonStyle(.borderedProminent)
                .disabled(displayedLevel == nil)
                .accessibilityHint("Plays a short tone. Higher levels have a higher pitch.")
                .accessibilityIdentifier("dash-tone")
                if let notice = audio.notice {
                    Text(notice).font(.caption).foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } label: {
            Label("Audio output", systemImage: "hifispeaker")
        }
    }

    private var connectedRadio: Bool {
        let session = controller.session
        guard session.source == .bluetooth, session.hasConsent, session.phase == .connected,
              let id = session.connectedPeripheralID else { return false }
        return session.selectedPeripheralID == id && session.activeToken?.peripheralID == id
    }

    private var displayedLevel: Double? {
        guard scenePhase == .active, enabled, !showingDetails else { return nil }
        switch controller.session.source {
        case .demo:
            return DashboardMeter.displayLevel(input: DashboardMeter.demoLevel(elapsed: elapsed), gain: gain)
        case .bluetooth:
            guard connectedRadio, let input = DashboardMeter.radioLevel(rssi: controller.dashboardRSSI) else { return nil }
            return DashboardMeter.displayLevel(input: input, gain: gain)
        }
    }

    private var levelText: String {
        if !enabled { return "Off" }
        if let level = displayedLevel {
            return level.formatted(.percent.precision(.fractionLength(0)))
        }
        return connectedRadio ? "Waiting for signal" : "Waiting for device"
    }

    private var sourceDetail: String {
        if controller.session.source == .demo { return "Generated demo signal" }
        guard connectedRadio else { return "Select and connect a Bluetooth device in Device & session controls." }
        if enabled, let rssi = controller.dashboardRSSI { return "Selected device radio strength · \(rssi) dBm" }
        return "Selected device radio strength"
    }

    private func changeSource(_ source: SpeakSource) {
        guard controller.session.source != source else { return }
        pauseMeter()
        controller.selectSource(source)
    }

    private func changePower(_ on: Bool) {
        if on {
            guard scenePhase == .active, !showingDetails else { return }
            demoStart = ProcessInfo.processInfo.systemUptime
            elapsed = 0
            enabled = true
            if connectedRadio { controller.requestDashboardRSSI() }
        } else {
            pauseMeter()
            controller.stop()
        }
    }

    private func pauseMeter() {
        enabled = false
        elapsed = 0
        audio.stop()
        controller.clearDashboardRSSI()
    }

    private func updateMeter() {
        guard scenePhase == .active, !showingDetails else { return }
        if controller.session.isOn { controller.refreshTime() }
        guard enabled else { return }
        if controller.session.source == .demo {
            elapsed = max(0, ProcessInfo.processInfo.systemUptime - demoStart)
        } else if connectedRadio {
            controller.requestDashboardRSSI()
        }
    }
}
