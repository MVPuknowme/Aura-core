import Foundation

public enum SpeakSource: String, CaseIterable, Sendable { case demo, bluetooth }
public enum SpeakPhase: String, Sendable { case off, ready, scanning, connecting, connected, replaying, awaitingConfirmation, confirmed }
public enum BluetoothState: String, Sendable { case unknown, resetting, unsupported, unauthorized, poweredOff, poweredOn }
public enum StopReason: String, Sendable { case userStop, revoked, backgrounded, disconnected, bluetoothUnavailable, sourceChanged, profileChanged, deleted, connectionTimeout, invalidTime }
public enum LiveAction: String, CaseIterable, Sendable { case subscribe, decode, speech }
public enum LiveDenial: String, Sendable { case trustedAuthorityAndDecoderUnavailable }
public enum LiveDecision: Equatable, Sendable { case denied(LiveDenial) }
public enum CandidateOrigin: String, Sendable { case syntheticReplay }
public enum DemoSample: String, CaseIterable, Sendable { case hello, water, pause }

public struct OperationToken: Equatable, Sendable {
    public let sessionID: UUID
    public let epoch: UInt64
    public let source: SpeakSource
    public let peripheralID: UUID?
    public init(sessionID: UUID, epoch: UInt64, source: SpeakSource, peripheralID: UUID?) {
        self.sessionID = sessionID
        self.epoch = epoch
        self.source = source
        self.peripheralID = peripheralID
    }
}

public struct BLEProfile: Equatable, Sendable {
    public let serviceUUID: String
    public let notifyCharacteristicUUID: String
    public init?(serviceUUID: String, notifyCharacteristicUUID: String) {
        guard let service = Self.normalizedUUID(serviceUUID),
              let characteristic = Self.normalizedUUID(notifyCharacteristicUUID) else { return nil }
        self.serviceUUID = service
        self.notifyCharacteristicUUID = characteristic
    }

    fileprivate static func normalizedUUID(_ raw: String) -> String? {
        let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        switch value.utf8.count {
        case 4, 8:
            guard value.utf8.allSatisfy({
                (48...57).contains($0) || (65...70).contains($0) || (97...102).contains($0)
            }) else { return nil }
            return value.uppercased()
        case 36:
            return UUID(uuidString: value)?.uuidString
        default:
            return nil
        }
    }
}

public struct PeripheralObservation: Equatable, Identifiable, Sendable {
    public static let maximumNameLength = 120
    public let id: UUID
    public let name: String?
    public let rssi: Int?
    public let advertisedServiceUUIDs: [String]
    public let isConnectable: Bool
    public let lastSeen: Date
    public init(id: UUID, name: String?, rssi: Int?, advertisedServiceUUIDs: [String], isConnectable: Bool, lastSeen: Date) {
        self.id = id
        self.name = name.map { String($0.prefix(Self.maximumNameLength)) }
        self.rssi = rssi.flatMap { (-127...126).contains($0) ? $0 : nil }
        var seen: Set<String> = []
        self.advertisedServiceUUIDs = advertisedServiceUUIDs.compactMap(BLEProfile.normalizedUUID)
            .filter { seen.insert($0).inserted }
        self.isConnectable = isConnectable
        self.lastSeen = lastSeen
    }
}

public struct SpeakCandidate: Equatable, Identifiable, Sendable {
    public let id: UUID
    public let sessionID: UUID
    public let epoch: UInt64
    public let source: SpeakSource
    public let origin: CandidateOrigin
    public let signalText: String
    public let assistedText: String?
    public let createdAt: Date
    public let expiresAt: Date
}

public struct ConfirmedText: Equatable, Sendable {
    public let candidateID: UUID
    public let sessionID: UUID
    public let origin: CandidateOrigin
    public let text: String
    public let confirmedAt: Date
}

public struct SpeakSession: Sendable {
    public static let maximumConfirmedTextLength = 500
    public private(set) var source: SpeakSource = .demo
    public private(set) var phase: SpeakPhase = .off
    public private(set) var sessionID = UUID()
    public private(set) var epoch: UInt64 = 0
    public private(set) var hasConsent = false
    public private(set) var bluetoothState: BluetoothState = .unknown
    public private(set) var activeToken: OperationToken?
    public private(set) var scanDeadline: Date?
    public private(set) var connectionDeadline: Date?
    public private(set) var discoveries: [PeripheralObservation] = []
    public private(set) var selectedPeripheralID: UUID?
    public private(set) var connectedPeripheralID: UUID?
    public private(set) var profile: BLEProfile?
    public private(set) var candidate: SpeakCandidate?
    public private(set) var confirmedText: ConfirmedText?
    public private(set) var volume = 0.5
    public private(set) var lastStopReason: StopReason?
    private var operationStartedAt: Date?
    public var isOn: Bool { phase != .off }

    public init() {}

    public mutating func selectSource(_ source: SpeakSource) {
        guard self.source != source else { return }
        stop(reason: .sourceChanged)
        self.source = source
    }

    @discardableResult
    public mutating func beginSession(consent: Bool, now: Date) -> Bool {
        guard consent else {
            revokeConsent()
            return false
        }
        guard now.isValid else {
            stop(reason: .invalidTime)
            return false
        }
        resetSession()
        hasConsent = true
        phase = .ready
        lastStopReason = nil
        return true
    }

    public mutating func updateBluetoothState(_ state: BluetoothState) {
        bluetoothState = state
        if source == .bluetooth && isOn && state != .poweredOn {
            stop(reason: .bluetoothUnavailable)
        }
    }

    public mutating func beginScan(now: Date, duration: TimeInterval = 10) -> OperationToken? {
        guard phase == .ready, source == .bluetooth, bluetoothState == .poweredOn,
              now.isValid, duration.isFinite, duration > 0 else { return nil }
        let deadline = now.addingTimeInterval(min(duration, 60))
        guard deadline.isValid, deadline > now else { return nil }

        discoveries.removeAll()
        selectedPeripheralID = nil
        scanDeadline = deadline
        phase = .scanning
        return startOperation(now: now)
    }

    @discardableResult
    public mutating func receiveDiscovery(_ observation: PeripheralObservation, token: OperationToken, now: Date) -> Bool {
        guard phase == .scanning, token == activeToken, withinOperation(now, before: scanDeadline),
              observation.lastSeen.isValid else { return false }
        if let index = discoveries.firstIndex(where: { $0.id == observation.id }) {
            guard observation.lastSeen >= discoveries[index].lastSeen else { return false }
            discoveries[index] = observation
        } else {
            discoveries.append(observation)
        }
        return true
    }

    public mutating func finishScan(token: OperationToken) {
        guard phase == .scanning, token == activeToken else { return }
        finishOperation()
        phase = .ready
    }

    @discardableResult
    public mutating func selectPeripheral(_ id: UUID) -> Bool {
        guard source == .bluetooth, bluetoothState == .poweredOn,
              phase == .scanning || phase == .ready,
              discoveries.contains(where: { $0.id == id && $0.isConnectable }) else { return false }
        finishOperation()
        selectedPeripheralID = id
        phase = .ready
        return true
    }

    public mutating func beginConnection(now: Date) -> OperationToken? {
        guard source == .bluetooth, phase == .ready, bluetoothState == .poweredOn,
              let id = selectedPeripheralID, now.isValid else { return nil }
        let deadline = now.addingTimeInterval(30)
        guard deadline.isValid, deadline > now else { return nil }
        connectionDeadline = deadline
        phase = .connecting
        return startOperation(now: now, peripheralID: id)
    }

    @discardableResult
    public mutating func receiveConnected(token: OperationToken, now: Date) -> Bool {
        guard phase == .connecting, token == activeToken,
              withinOperation(now, before: connectionDeadline) else { return false }
        connectedPeripheralID = token.peripheralID
        connectionDeadline = nil
        phase = .connected
        return true
    }

    @discardableResult
    public mutating func receiveDisconnected(token: OperationToken) -> Bool {
        guard phase == .connected || phase == .connecting, token == activeToken else { return false }
        stop(reason: .disconnected)
        return true
    }

    /// Release this session's selection while retaining its local discovery inventory.
    @discardableResult
    public mutating func stopDevice(_ id: UUID) -> Bool {
        guard source == .bluetooth, hasConsent, selectedPeripheralID == id else { return false }
        finishOperation()
        selectedPeripheralID = nil
        connectedPeripheralID = nil
        phase = .ready
        return true
    }

    public mutating func beginDemoReplay(now: Date) -> OperationToken? {
        guard isOn, source == .demo, now.isValid else { return nil }
        candidate = nil
        confirmedText = nil
        phase = .replaying
        return startOperation(now: now)
    }

    @discardableResult
    public mutating func receiveDemoSample(_ sample: DemoSample, token: OperationToken, now: Date) -> Bool {
        guard phase == .replaying, source == .demo, token == activeToken,
              now.isValid, let start = operationStartedAt, now >= start else { return false }
        let expiry = now.addingTimeInterval(30)
        guard expiry.isValid, expiry > now else { return false }
        let assistance: String
        switch sample {
        case .hello: assistance = "Hello."
        case .water: assistance = "I would like some water."
        case .pause: assistance = "I would like to pause."
        }
        candidate = SpeakCandidate(
            id: UUID(), sessionID: token.sessionID, epoch: token.epoch, source: .demo,
            origin: .syntheticReplay, signalText: sample.rawValue, assistedText: assistance,
            createdAt: now, expiresAt: expiry
        )
        phase = .awaitingConfirmation
        return true
    }

    @discardableResult
    public mutating func confirmCandidate(id: UUID, userText: String, now: Date) -> Bool {
        guard phase == .awaitingConfirmation, let candidate, candidate.id == id,
              now.isValid, now >= candidate.createdAt, now < candidate.expiresAt else { return false }
        let text = userText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.count <= Self.maximumConfirmedTextLength else { return false }
        confirmedText = ConfirmedText(candidateID: id, sessionID: sessionID, origin: candidate.origin,
                                      text: text, confirmedAt: now)
        phase = .confirmed
        return true
    }

    public mutating func tick(now: Date) {
        guard isOn else { return }
        guard now.isValid else {
            stop(reason: .invalidTime)
            return
        }
        if let scanDeadline, now >= scanDeadline, let token = activeToken {
            finishScan(token: token)
        } else if let connectionDeadline, now >= connectionDeadline {
            stop(reason: .connectionTimeout)
        } else if phase == .awaitingConfirmation, let candidate, now >= candidate.expiresAt {
            finishOperation()
            self.candidate = nil
            phase = .ready
        }
    }

    public mutating func stop(reason: StopReason = .userStop) {
        resetSession()
        lastStopReason = reason
    }

    public mutating func revokeConsent() {
        stop(reason: .revoked)
    }

    public mutating func deleteLocalData() {
        let radio = bluetoothState
        self = SpeakSession()
        bluetoothState = radio
        lastStopReason = .deleted
    }

    public mutating func setVolume(_ value: Double) {
        volume = value.isFinite ? min(max(value, 0), 1) : 0
    }

    public mutating func configureProfile(_ value: BLEProfile?) {
        guard value != profile else { return }
        stop(reason: .profileChanged)
        profile = value
    }

    public func requestLive(_ action: LiveAction) -> LiveDecision {
        .denied(.trustedAuthorityAndDecoderUnavailable)
    }

    public func metadataJSON(now: Date) -> Data? {
        guard now.isValid else { return nil }
        let fields: [String: Any] = [
            "workspace": "SpeakResearch",
            "source": source.rawValue,
            "phase": phase.rawValue,
            "recordKind": "unsigned-local-metadata",
            "speechAuthorized": false,
            "timestamp": now.timeIntervalSince1970
        ]
        return try? JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys])
    }

    private mutating func startOperation(now: Date, peripheralID: UUID? = nil) -> OperationToken {
        epoch += 1
        let token = OperationToken(sessionID: sessionID, epoch: epoch, source: source, peripheralID: peripheralID)
        activeToken = token
        operationStartedAt = now
        return token
    }

    private func withinOperation(_ now: Date, before deadline: Date?) -> Bool {
        guard now.isValid, let start = operationStartedAt, let deadline else { return false }
        return now >= start && now < deadline
    }

    private mutating func finishOperation() {
        activeToken = nil
        operationStartedAt = nil
        scanDeadline = nil
        connectionDeadline = nil
    }

    private mutating func resetSession() {
        finishOperation()
        sessionID = UUID()
        epoch = 0
        phase = .off
        hasConsent = false
        selectedPeripheralID = nil
        connectedPeripheralID = nil
        discoveries.removeAll()
        candidate = nil
        confirmedText = nil
    }
}

private extension Date {
    var isValid: Bool { timeIntervalSince1970.isFinite }
}
