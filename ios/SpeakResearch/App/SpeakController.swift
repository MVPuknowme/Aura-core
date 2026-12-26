import Combine
import Foundation
import SpeakResearchCore
import SwiftUI
import UniformTypeIdentifiers

/// UI actions, delegate callbacks, and scheduled work are serialized on the main queue.
final class SpeakController: ObservableObject {
    static let liveBoundary = "Live output is unavailable. No trusted professional-review/grant verifier, revocation service, or validated sensor decoder is connected. Local consent and a valid UUID do not unlock it."

    @Published private(set) var session = SpeakSession()
    @Published var localConsent = false
    @Published var selectedSample: DemoSample = .water
    @Published var confirmationDraft = ""
    @Published var scanSeconds: Double = 10
    @Published var serviceUUIDInput = ""
    @Published var characteristicUUIDInput = ""
    @Published private(set) var status = "OFF. Choose a source and review the local-session consent below."
    @Published private(set) var connectionDetail = "No active connection."
    @Published private(set) var dashboardRSSI: Int?
    @Published var showingExporter = false
    @Published private(set) var exportDocument = MetadataDocument(data: Data())

    @Published private(set) var participantCode: UUID?
    @Published private(set) var participantStorageIssue: String?
    private let participantStore = ParticipantCodeStore()
    private let bluetooth = BluetoothTransport()
    private let speech = GuardedSpeechOutput()
    private var replayWork: DispatchWorkItem?
    private var candidateExpiryWork: DispatchWorkItem?
    private var confirmationLease: CandidateConfirmationLease?
    private var dashboardRSSIRequestedAt: TimeInterval?

    init() {
        reloadParticipantCode()
        bindBluetoothCallbacks()
    }

    func reloadParticipantCode() {
        do {
            participantCode = try participantStore.read()
            participantStorageIssue = nil
        } catch {
            participantCode = nil
            participantStorageIssue = "The saved participant code could not be read. Unlock the device and retry, or forget the saved code."
        }
        if session.linkedParticipantID != participantCode { session.unlinkParticipant() }
    }

    func createParticipantCode() {
        guard participantCode == nil, participantStorageIssue == nil else { return }
        do {
            participantCode = try participantStore.enroll()
        } catch {
            participantStorageIssue = "The participant code could not be saved. Unlock the device and retry."
        }
    }

    func confirmParticipant(_ code: UUID, connection: OperationToken) {
        // Check both the displayed code and the displayed connection at the tap itself.
        reloadParticipantCode()
        guard participantCode == code, session.linkParticipant(code, to: connection, now: Date()) else {
            status = "The code or connection changed. Review the current connection before linking."
            return
        }
        status = "You linked this participant code to the current connection for this session."
    }

    func unlinkParticipant() {
        session.unlinkParticipant()
        status = "Participant link cleared."
    }

    func forgetParticipantCode() {
        session.unlinkParticipant()
        participantCode = nil
        do {
            try participantStore.remove()
            participantStorageIssue = nil
        } catch {
            participantStorageIssue = "The link was cleared, but the saved code could not be deleted. Unlock the device and retry Forget."
        }
    }

    func selectSource(_ source: SpeakSource) {
        guard source != session.source else { return }
        session.selectSource(source)
        cancelEffects()
        clearSessionInputs()
        status = "Source changed. The previous session is OFF; consent must be given again."
    }

    func beginSession() {
        dispatchPrecondition(condition: .onQueue(.main))
        guard session.source != .bluetooth || session.bluetoothState == .poweredOn else {
            status = "Prepare Bluetooth while OFF, then begin the local inventory session."
            return
        }
        let accepted = session.beginSession(consent: localConsent, now: Date())
        cancelEffects()
        confirmationDraft = ""
        status = accepted
            ? "Local controls are ON. Acquisition begins only after your next explicit action."
            : "Consent is required for this local session. Controls remain OFF."
    }

    func stop(reason: StopReason = .userStop) {
        // Always invalidate application state before asking a transport to terminate.
        session.stop(reason: reason)
        cancelEffects()
        clearSessionInputs()
        switch reason {
        case .backgrounded: status = "OFF because the app became inactive. Start a new session explicitly when you return."
        case .connectionTimeout: status = "OFF. The connection attempt reached its 30-second limit."
        case .disconnected: status = "OFF. The selected device was disconnected; automatic reconnection is disabled."
        default: status = "OFF. Pending callbacks and confirmations were invalidated."
        }
    }

    func revokeConsent() {
        session.revokeConsent()
        cancelEffects()
        clearSessionInputs()
        status = "Consent revoked. All acquisition and pending output are OFF."
    }

    func deleteLocalData() {
        session.deleteLocalData()
        cancelEffects()
        clearSessionInputs()
        selectedSample = .water
        scanSeconds = 10
        serviceUUIDInput = ""
        characteristicUUIDInput = ""
        exportDocument = MetadataDocument(data: Data())
        showingExporter = false
        forgetParticipantCode()
        status = participantStorageIssue ?? "Local session data and any saved participant code cleared. Previously exported files remain in the location you chose."
    }

    func prepareBluetooth() {
        guard session.source == .bluetooth, !session.isOn else {
            status = "Select Bluetooth and keep the session OFF before preparing the radio."
            return
        }
        status = "Checking iOS Bluetooth availability. Preparation does not start a scan."
        bluetooth.prepare()
    }

    func startScan() {
        let now = Date()
        guard let token = session.beginScan(now: now, duration: scanSeconds),
              let deadline = session.scanDeadline else {
            status = "A scan requires an active local Bluetooth session and a powered-on, permitted radio."
            return
        }
        connectionDetail = "No device selected."
        let duration = deadline.timeIntervalSince(now)
        status = "Scanning all visible advertising BLE peripherals for \(Int(duration)) seconds."
        bluetooth.startScan(token: token, duration: duration)
    }

    func selectPeripheral(_ id: UUID) {
        guard session.selectPeripheral(id) else {
            status = "Choose a connectable peripheral observed in this session."
            return
        }
        bluetooth.stopScanning()
        status = "Device selected. Connect requires a separate tap. An advertised name is not verified identity."
    }

    func connectSelected() {
        guard let token = session.beginConnection(now: Date()) else {
            status = "Select an observed connectable peripheral before requesting a connection."
            return
        }
        guard bluetooth.connect(token: token, profile: session.profile) else {
            stop(reason: .disconnected)
            status = "The scan context is no longer available. Start a new session and scan again."
            return
        }
        connectionDetail = "Connecting to the selected device; timeout 30 seconds."
        status = "Connection requested explicitly. Sensor subscription remains unavailable."
    }

    func saveProfile() {
        let service = serviceUUIDInput.trimmingCharacters(in: .whitespacesAndNewlines)
        let characteristic = characteristicUUIDInput.trimmingCharacters(in: .whitespacesAndNewlines)
        if service.isEmpty && characteristic.isEmpty {
            stop(reason: .profileChanged)
            session.configureProfile(nil)
            status = "Service profile cleared. Controls are OFF."
            return
        }
        guard let profile = BLEProfile(serviceUUID: service, notifyCharacteristicUUID: characteristic) else {
            status = "Enter both documented UUIDs: 4 or 8 hexadecimal digits, or a canonical 36-character UUID. No profile was saved."
            return
        }
        stop(reason: .profileChanged)
        session.configureProfile(profile)
        serviceUUIDInput = profile.serviceUUID
        characteristicUUIDInput = profile.notifyCharacteristicUUID
        status = "UUID syntax validated and saved for this app session. This does not validate a vendor protocol or authorize notifications. Controls are OFF."
    }

    func replayDemo() {
        guard let token = session.beginDemoReplay(now: Date()) else {
            status = "Begin a consented synthetic-demo session first."
            return
        }
        replayWork?.cancel()
        candidateExpiryWork?.cancel()
        candidateExpiryWork = nil
        confirmationLease = nil
        confirmationDraft = ""
        let sample = selectedSample
        status = "Preparing a fixed synthetic sample. No live signal is being decoded."
        let work = DispatchWorkItem { [weak self] in
            guard let self,
                  self.session.receiveDemoSample(sample, token: token, now: Date()),
                  let candidate = self.session.candidate else { return }
            guard let lease = CandidateConfirmationLease(candidateID: candidate.id, token: token,
                                                          startedAtUptime: ProcessInfo.processInfo.systemUptime) else {
                self.session.expireCandidate(id: candidate.id, token: token)
                self.status = "A bounded confirmation window could not be created. Replay a fresh sample."
                return
            }
            self.confirmationLease = lease
            self.confirmationDraft = candidate.assistedText ?? candidate.signalText
            self.status = "Synthetic candidate ready. Review or edit the wording and confirm it explicitly within 30 seconds."
            self.replayWork = nil
            let expiry = DispatchWorkItem { [weak self] in
                guard let self, self.session.expireCandidate(id: lease.candidateID, token: lease.token) else { return }
                self.candidateExpiryWork = nil
                self.confirmationLease = nil
                self.confirmationDraft = ""
                self.status = "The synthetic candidate expired. Replay a fresh sample to continue."
            }
            self.candidateExpiryWork = expiry
            // DispatchTime is monotonic; wall-clock adjustments cannot extend this interval.
            let remaining = max(0, lease.deadlineUptime - ProcessInfo.processInfo.systemUptime)
            DispatchQueue.main.asyncAfter(deadline: .now() + remaining, execute: expiry)
        }
        replayWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6, execute: work)
    }

    func confirmCandidate() {
        guard let candidate = session.candidate, let token = session.activeToken else {
            status = "Confirmation was rejected. Use a current synthetic candidate and 1–500 nonblank characters."
            return
        }
        // Recheck at the user action itself; a queued expiry timer may not have run yet.
        guard let lease = confirmationLease,
              lease.allowsConfirmation(of: candidate, activeToken: token,
                                       nowUptime: ProcessInfo.processInfo.systemUptime) else {
            session.expireCandidate(id: candidate.id, token: token)
            candidateExpiryWork?.cancel()
            candidateExpiryWork = nil
            confirmationLease = nil
            confirmationDraft = ""
            status = "Confirmation was rejected because its exact session window is missing, stale, or expired. Replay a fresh sample."
            return
        }
        guard session.confirmCandidate(id: candidate.id, userText: confirmationDraft, now: Date()) else {
            status = "Confirmation was rejected. Use a current synthetic candidate and 1–500 nonblank characters."
            return
        }
        status = "Your wording is confirmed for display only. Nothing was spoken, transmitted, or promoted to live evidence."
    }

    func setVolume(_ value: Double) { session.setVolume(value) }

    func requestSpeech() {
        switch speech.request(session: session) {
        case .denied: status = Self.liveBoundary
        }
    }

    func requestNotifications() {
        switch session.requestLive(.subscribe) {
        case .denied: status = Self.liveBoundary
        }
    }

    /// Only an explicitly established connection can supply a dashboard measurement.
    private var dashboardConnection: OperationToken? {
        guard session.hasConsent, session.phase == .connected, session.source == .bluetooth,
              session.bluetoothState == .poweredOn, let token = session.activeToken,
              let id = session.connectedPeripheralID, id == session.selectedPeripheralID,
              token.peripheralID == id, token.sessionID == session.sessionID,
              token.epoch == session.epoch, token.source == .bluetooth else { return nil }
        return token
    }

    func requestDashboardRSSI() {
        guard let token = dashboardConnection else { clearDashboardRSSI(); return }
        bluetooth.requestDashboardRSSI(token: token)
    }

    func clearDashboardRSSI() {
        bluetooth.discardPendingDashboardRSSI()
        resetDashboardReading()
    }

    private func resetDashboardReading() {
        dashboardRSSIRequestedAt = nil
        if dashboardRSSI != nil { dashboardRSSI = nil }
    }

    private func expireDashboardRSSI() {
        guard let start = dashboardRSSIRequestedAt else { return }
        let age = ProcessInfo.processInfo.systemUptime - start
        if !(0..<BluetoothTransport.dashboardSampleLifetime).contains(age) {
            resetDashboardReading()
        }
    }

    func exportMetadata() {
        guard let data = session.metadataJSON(now: Date()) else {
            status = "A metadata record could not be created."
            return
        }
        exportDocument = MetadataDocument(data: data)
        showingExporter = true
    }

    func exportCompleted(_ result: Result<URL, Error>) {
        switch result {
        case .success: status = "Unsigned local metadata exported. It contains no candidate text or device identifiers and is not an authorization receipt."
        case .failure: status = "The metadata export was canceled or could not be saved."
        }
    }

    func refreshTime() {
        expireDashboardRSSI()
        let previousPhase = session.phase
        let hadCandidate = session.candidate != nil
        session.tick(now: Date())
        if previousPhase == .scanning, session.phase != .scanning {
            bluetooth.stopScanning()
            status = "Scan finished. \(session.discoveries.count) advertising peripheral(s) observed; select one explicitly."
        }
        if previousPhase != .off, !session.isOn {
            cancelEffects()
            clearSessionInputs()
            status = "OFF. The current operation expired or its time context became invalid."
        } else if hadCandidate, session.candidate == nil {
            candidateExpiryWork?.cancel()
            candidateExpiryWork = nil
            confirmationLease = nil
            confirmationDraft = ""
            status = "The synthetic candidate expired. Replay a fresh sample to continue."
        }
    }

    private func bindBluetoothCallbacks() {
        bluetooth.onDashboardRSSI = { [weak self] token, reading, requestedAt in
            guard let self, self.dashboardConnection == token else { return }
            self.dashboardRSSIRequestedAt = reading == nil ? nil : requestedAt
            self.dashboardRSSI = reading
        }
        bluetooth.tokenIsActive = { [weak self] token in
            guard let self else { return false }
            return self.session.isOn && self.session.hasConsent && self.session.activeToken == token
        }
        bluetooth.onState = { [weak self] state in
            guard let self else { return }
            let wasOn = self.session.isOn
            self.session.updateBluetoothState(state)
            if wasOn, !self.session.isOn {
                self.cancelEffects()
                self.clearSessionInputs()
                self.status = "OFF. Bluetooth permission or availability changed. No automatic restart will occur."
            } else if state == .poweredOn, !self.session.isOn {
                self.status = "Bluetooth is ready. Review local-session consent, turn controls ON, then tap Scan."
            } else if state != .poweredOn {
                self.status = "Bluetooth is \(state.rawValue). No scan or connection is active."
            }
        }
        bluetooth.onDiscovery = { [weak self] observation, token in
            guard let self else { return }
            _ = self.session.receiveDiscovery(observation, token: token, now: Date())
        }
        bluetooth.onScanEnded = { [weak self] token in
            guard let self, self.session.phase == .scanning, self.session.activeToken == token else { return }
            self.session.finishScan(token: token)
            self.status = "Scan finished. \(self.session.discoveries.count) advertising peripheral(s) observed."
        }
        bluetooth.onConnected = { [weak self] token in
            guard let self, self.session.receiveConnected(token: token, now: Date()) else { return false }
            self.connectionDetail = "Connected to the explicitly selected peripheral. Metadata only."
            self.status = "Connected. Live notifications, decoding, and speech remain unavailable."
            return true
        }
        bluetooth.onDisconnected = { [weak self] token, detail in
            guard let self, self.session.receiveDisconnected(token: token) else { return }
            self.cancelEffects()
            self.clearSessionInputs()
            self.status = detail
        }
        bluetooth.onConnectionTimeout = { [weak self] token in
            guard let self, self.session.phase == .connecting, self.session.activeToken == token else { return }
            self.stop(reason: .connectionTimeout)
        }
        bluetooth.onMetadata = { [weak self] token, detail in
            guard let self, self.session.phase == .connected, self.session.activeToken == token else { return }
            self.connectionDetail = detail
        }
    }

    private func cancelEffects() {
        clearDashboardRSSI()
        replayWork?.cancel()
        replayWork = nil
        candidateExpiryWork?.cancel()
        candidateExpiryWork = nil
        confirmationLease = nil
        bluetooth.stop()
        speech.stop()
        connectionDetail = "No active connection."
    }

    private func clearSessionInputs() {
        localConsent = false
        confirmationDraft = ""
    }
}

struct MetadataDocument: FileDocument {
    static var readableContentTypes: [UTType] { [.json] }
    var data: Data

    init(data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents else { throw CocoaError(.fileReadCorruptFile) }
        self.data = data
    }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}
