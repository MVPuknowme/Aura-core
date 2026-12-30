import Foundation

public enum SpeakSource: String, CaseIterable, Sendable { case demo, bluetooth }
public enum SpeakPhase: String, Sendable {
    case off, ready, scanning, connecting, connected, replaying, awaitingConfirmation, confirmed
}
public enum BluetoothState: String, Sendable {
    case unknown, resetting, unsupported, unauthorized, poweredOff, poweredOn
}
public enum StopReason: String, Sendable {
    case userStop, revoked, backgrounded, disconnected, bluetoothUnavailable
    case sourceChanged, profileChanged, deleted, connectionTimeout, invalidTime
}
public enum LiveAction: String, CaseIterable, Sendable { case subscribe, decode, speech }
public enum LiveDenial: String, Sendable { case trustedAuthorityAndDecoderUnavailable }

/// There is deliberately no allowed case or unsigned client-side grant path in this release.
public enum LiveDecision: Equatable, Sendable { case denied(LiveDenial) }
public enum CandidateOrigin: String, Sendable { case syntheticReplay }

/// Fixed, synthetic fixtures. No Bluetooth bytes, radio measurements, or free-form input enter this path.
public enum DemoSample: String, CaseIterable, Sendable {
    case hello, water, pause

    public var signalText: String {
        switch self {
        case .hello: return "hello"
        case .water: return "water"
        case .pause: return "pause"
        }
    }

    public var assistedText: String {
        switch self {
        case .hello: return "Hello. I would like to communicate."
        case .water: return "I would like some water."
        case .pause: return "Please give me a moment."
        }
    }
}

/// Identifies one operation, rather than granting authority. Native delegates must also match their transport context.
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

private enum BluetoothIdentifier {
    static func normalize(_ input: String) -> String? {
        // A large paste must be rejected before allocating a normalized copy.
        guard input.utf8.count <= 80 else { return nil }
        let value = input.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        if value.count == 4 || value.count == 8 {
            guard value.allSatisfy({ "0123456789ABCDEF".contains($0) }) else { return nil }
            return value
        }
        guard value.count == 36, let uuid = UUID(uuidString: value), uuid.uuidString == value else { return nil }
        return value
    }
}

/// Syntax validation only. A valid UUID does not establish a vendor protocol, decoder, or authorization.
public struct BLEProfile: Equatable, Sendable {
    public let serviceUUID: String
    public let notifyCharacteristicUUID: String

    public init?(serviceUUID: String, notifyCharacteristicUUID: String) {
        guard let service = BluetoothIdentifier.normalize(serviceUUID),
              let characteristic = BluetoothIdentifier.normalize(notifyCharacteristicUUID) else { return nil }
        self.serviceUUID = service
        self.notifyCharacteristicUUID = characteristic
    }
}

/// Minimal advertising metadata, with no manufacturer payload, inferred identity, or sensor values.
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
        let boundedName = name.map { String($0.prefix(Self.maximumNameLength)).trimmingCharacters(in: .whitespacesAndNewlines) }
        self.name = boundedName?.isEmpty == false ? boundedName : nil
        self.rssi = rssi.flatMap { (-127...20).contains($0) ? $0 : nil }
        self.advertisedServiceUUIDs = Array(Set(advertisedServiceUUIDs.compactMap(BluetoothIdentifier.normalize))).sorted()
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

/// A local display deadline, not an authorization grant. Native confirmation checks this
/// guard synchronously, even if the main queue has not yet processed its expiry timer.
public struct CandidateConfirmationLease: Equatable, Sendable {
    public let candidateID: UUID
    public let token: OperationToken
    public let deadlineUptime: TimeInterval
    private let startedAtUptime: TimeInterval

    public init?(candidateID: UUID, token: OperationToken, startedAtUptime: TimeInterval) {
        let deadline = startedAtUptime + SpeakSession.candidateLifetime
        guard token.source == .demo, token.peripheralID == nil,
              startedAtUptime.isFinite, startedAtUptime >= 0,
              deadline.isFinite, deadline > startedAtUptime else { return nil }
        self.candidateID = candidateID
        self.token = token
        self.startedAtUptime = startedAtUptime
        self.deadlineUptime = deadline
    }

    public func allowsConfirmation(of candidate: SpeakCandidate, activeToken: OperationToken, nowUptime: TimeInterval) -> Bool {
        activeToken == token && candidate.id == candidateID &&
        candidate.sessionID == token.sessionID && candidate.epoch == token.epoch &&
        candidate.source == .demo && candidate.origin == .syntheticReplay &&
        nowUptime.isFinite && nowUptime >= startedAtUptime && nowUptime < deadlineUptime
    }
}

/// Portable deterministic controller. Every side effect belongs to an app adapter.
/// Local consent permits only this session's visual demo and explicit inventory/connection controls.
public struct SpeakSession: Sendable {
    public static let maximumConfirmedTextLength = 500
    public static let defaultScanDuration: TimeInterval = 10
    public static let maximumScanDuration: TimeInterval = 60
    public static let connectionTimeout: TimeInterval = 30
    public static let candidateLifetime: TimeInterval = 30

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
    /// A participant's voluntary local label for the current connection. Never restored or exported.
    public private(set) var linkedParticipantID: UUID?
    public private(set) var profile: BLEProfile?
    public private(set) var candidate: SpeakCandidate?
    public private(set) var confirmedText: ConfirmedText?
    public private(set) var volume = 0.5
    public private(set) var lastStopReason: StopReason?

    private var sessionStartedAt: Date?
    private var lastTickAt: Date?
    private var operationStartedAt: Date?
    private var replayDeadline: Date?

    public var isOn: Bool { phase != .off }
    public init() {}

    public mutating func selectSource(_ value: SpeakSource) {
        guard source != value else { return }
        stop(reason: .sourceChanged)
        source = value
        sessionID = UUID()
    }

    @discardableResult
    public mutating func beginSession(consent: Bool, now: Date) -> Bool {
        stop()
        sessionID = UUID()
        guard consent, Self.valid(now) else {
            if !Self.valid(now) { lastStopReason = .invalidTime }
            return false
        }
        sessionStartedAt = now
        lastTickAt = now
        hasConsent = true
        phase = .ready
        lastStopReason = nil
        return true
    }

    public mutating func updateBluetoothState(_ value: BluetoothState) {
        bluetoothState = value
        if source == .bluetooth, isOn, value != .poweredOn {
            stop(reason: .bluetoothUnavailable)
        }
    }

    public mutating func beginScan(now: Date, duration: TimeInterval = 10) -> OperationToken? {
        guard hasConsent, isOn, source == .bluetooth, bluetoothState == .poweredOn,
              phase == .ready || phase == .scanning,
              validSessionTime(now), duration.isFinite, duration > 0 else { return nil }
        invalidateWork()
        discoveries.removeAll()
        selectedPeripheralID = nil
        connectedPeripheralID = nil
        operationStartedAt = now
        scanDeadline = now.addingTimeInterval(min(duration, Self.maximumScanDuration))
        phase = .scanning
        return issueToken(peripheralID: nil)
    }

    @discardableResult
    public mutating func receiveDiscovery(_ observation: PeripheralObservation, token: OperationToken, now: Date) -> Bool {
        guard phase == .scanning, accepts(token, at: now),
              let deadline = scanDeadline, now < deadline,
              Self.valid(observation.lastSeen), observation.lastSeen <= now,
              let startedAt = operationStartedAt, observation.lastSeen >= startedAt else { return false }
        if let index = discoveries.firstIndex(where: { $0.id == observation.id }) {
            guard observation.lastSeen >= discoveries[index].lastSeen else { return false }
            discoveries[index] = observation
        } else {
            // No service, name, RSSI, or connectability filter: every advertising peripheral is listed.
            discoveries.append(observation)
        }
        return true
    }

    public mutating func finishScan(token: OperationToken) {
        guard phase == .scanning, activeToken == token else { return }
        invalidateWork()
        phase = .ready
    }

    @discardableResult
    public mutating func selectPeripheral(_ id: UUID) -> Bool {
        guard hasConsent, isOn, source == .bluetooth, bluetoothState == .poweredOn,
              phase == .ready || phase == .scanning,
              discoveries.contains(where: { $0.id == id && $0.isConnectable }) else { return false }
        invalidateWork()
        selectedPeripheralID = id
        phase = .ready
        return true
    }

    public mutating func beginConnection(now: Date) -> OperationToken? {
        guard hasConsent, phase == .ready, source == .bluetooth, bluetoothState == .poweredOn,
              validSessionTime(now), let selected = selectedPeripheralID,
              discoveries.contains(where: { $0.id == selected && $0.isConnectable }) else { return nil }
        invalidateWork()
        operationStartedAt = now
        connectionDeadline = now.addingTimeInterval(Self.connectionTimeout)
        phase = .connecting
        return issueToken(peripheralID: selected)
    }

    @discardableResult
    public mutating func receiveConnected(token: OperationToken, now: Date) -> Bool {
        guard phase == .connecting, source == .bluetooth, bluetoothState == .poweredOn,
              accepts(token, at: now), let selected = selectedPeripheralID,
              token.peripheralID == selected, let deadline = connectionDeadline,
              now < deadline else { return false }
        connectedPeripheralID = selected
        operationStartedAt = now
        connectionDeadline = nil
        phase = .connected
        return true
    }

    /// Use the token shown when the participant confirmed, so a later connection cannot inherit that choice.
    @discardableResult
    public mutating func linkParticipant(_ id: UUID, to token: OperationToken, now: Date) -> Bool {
        guard linkedParticipantID == nil, phase == .connected, source == .bluetooth,
              bluetoothState == .poweredOn, accepts(token, at: now),
              let lastTickAt, now >= lastTickAt,
              let connected = connectedPeripheralID, connected == selectedPeripheralID,
              connected == token.peripheralID else { return false }
        linkedParticipantID = id
        return true
    }

    public mutating func unlinkParticipant() {
        linkedParticipantID = nil
    }

    @discardableResult
    public mutating func receiveDisconnected(token: OperationToken) -> Bool {
        guard activeToken == token, source == .bluetooth,
              phase == .connecting || phase == .connected else { return false }
        stop(reason: .disconnected)
        return true
    }

    public mutating func beginDemoReplay(now: Date) -> OperationToken? {
        guard hasConsent, isOn, source == .demo, validSessionTime(now) else { return nil }
        invalidateWork()
        operationStartedAt = now
        replayDeadline = now.addingTimeInterval(Self.candidateLifetime)
        phase = .replaying
        return issueToken(peripheralID: nil)
    }

    @discardableResult
    public mutating func receiveDemoSample(_ sample: DemoSample, token: OperationToken, now: Date) -> Bool {
        guard phase == .replaying, source == .demo, token.source == .demo,
              token.peripheralID == nil, accepts(token, at: now),
              let deadline = replayDeadline, now < deadline else { return false }
        candidate = SpeakCandidate(
            id: UUID(), sessionID: sessionID, epoch: epoch, source: .demo, origin: .syntheticReplay,
            signalText: sample.signalText, assistedText: sample.assistedText,
            createdAt: now, expiresAt: now.addingTimeInterval(Self.candidateLifetime)
        )
        replayDeadline = nil
        phase = .awaitingConfirmation
        return true
    }

    @discardableResult
    public mutating func confirmCandidate(id: UUID, userText: String, now: Date) -> Bool {
        guard hasConsent, phase == .awaitingConfirmation, source == .demo,
              let value = candidate, value.id == id, value.sessionID == sessionID,
              value.epoch == epoch, value.source == .demo, value.origin == .syntheticReplay,
              let token = activeToken, accepts(token, at: now),
              now >= value.createdAt, now < value.expiresAt else { return false }
        let text = userText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.count <= Self.maximumConfirmedTextLength else { return false }
        confirmedText = ConfirmedText(candidateID: id, sessionID: sessionID, origin: value.origin,
                                      text: text, confirmedAt: now)
        phase = .confirmed
        return true
    }

    /// Invoked by the native monotonic deadline. An old timer cannot clear replacement work.
    @discardableResult
    public mutating func expireCandidate(id: UUID, token: OperationToken) -> Bool {
        guard hasConsent, source == .demo,
              phase == .awaitingConfirmation || phase == .confirmed,
              activeToken == token, token.sessionID == sessionID, token.epoch == epoch,
              token.source == .demo, token.peripheralID == nil,
              let value = candidate, value.id == id, value.sessionID == sessionID,
              value.epoch == epoch, value.origin == .syntheticReplay else { return false }
        invalidateWork()
        phase = .ready
        return true
    }

    public mutating func tick(now: Date) {
        guard Self.valid(now), !isOn || validSessionTime(now) else {
            stop(reason: .invalidTime)
            return
        }
        if let previous = lastTickAt, now < previous {
            stop(reason: .invalidTime)
            return
        }
        if let startedAt = operationStartedAt, now < startedAt {
            stop(reason: .invalidTime)
            return
        }
        if isOn { lastTickAt = now }
        if phase == .scanning, let deadline = scanDeadline, now >= deadline, let token = activeToken {
            finishScan(token: token)
        } else if phase == .connecting, let deadline = connectionDeadline, now >= deadline {
            stop(reason: .connectionTimeout)
        } else if phase == .replaying, let deadline = replayDeadline, now >= deadline {
            invalidateWork()
            phase = .ready
        } else if let value = candidate, now >= value.expiresAt, let token = activeToken {
            expireCandidate(id: value.id, token: token)
        }
    }

    /// Independent of authorization, connectivity, and all device APIs.
    public mutating func stop(reason: StopReason = .userStop) {
        invalidateWork()
        hasConsent = false
        phase = .off
        sessionStartedAt = nil
        lastTickAt = nil
        selectedPeripheralID = nil
        connectedPeripheralID = nil
        discoveries.removeAll()
        lastStopReason = reason
    }

    public mutating func revokeConsent() { stop(reason: .revoked) }

    public mutating func deleteLocalData() {
        stop(reason: .deleted)
        sessionID = UUID()
        profile = nil
        volume = 0.5
        source = .demo
    }

    public mutating func setVolume(_ value: Double) {
        volume = value.isFinite ? min(1, max(0, value)) : 0
    }

    public mutating func configureProfile(_ value: BLEProfile?) {
        guard value != profile else { return }
        stop(reason: .profileChanged)
        profile = value
    }

    public func requestLive(_ action: LiveAction) -> LiveDecision {
        // No verifier, revocation service, validated decoder, or approved output path is installed.
        .denied(.trustedAuthorityAndDecoderUnavailable)
    }

    /// User-requested unsigned metadata, deliberately excluding content and device identifiers.
    public func metadataJSON(now: Date) -> Data? {
        guard Self.valid(now) else { return nil }
        struct Record: Encodable {
            let workspace = "SpeakResearch"
            let recordKind = "unsigned-local-metadata"
            let authorityVerifier = "unavailable"
            let decoder = "unavailable"
            let speechAuthorized = false
            let sessionID: String
            let source: String
            let phase: String
            let consentForLocalPreview: Bool
            let observedPeripheralCount: Int
            let isConnected: Bool
            let hasSyntheticCandidate: Bool
            let hasConfirmedText: Bool
            let generatedAt: Double
        }
        let record = Record(sessionID: sessionID.uuidString, source: source.rawValue, phase: phase.rawValue,
                            consentForLocalPreview: hasConsent, observedPeripheralCount: discoveries.count,
                            isConnected: connectedPeripheralID != nil, hasSyntheticCandidate: candidate != nil,
                            hasConfirmedText: confirmedText != nil, generatedAt: now.timeIntervalSince1970)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return try? encoder.encode(record)
    }

    private static func valid(_ value: Date) -> Bool { value.timeIntervalSince1970.isFinite }

    private func validSessionTime(_ now: Date) -> Bool {
        guard Self.valid(now), let startedAt = sessionStartedAt else { return false }
        return now >= startedAt
    }

    private func accepts(_ token: OperationToken, at now: Date) -> Bool {
        guard hasConsent, isOn, activeToken == token, token.sessionID == sessionID,
              token.epoch == epoch, token.source == source,
              validSessionTime(now), let startedAt = operationStartedAt else { return false }
        return now >= startedAt
    }

    private mutating func issueToken(peripheralID: UUID?) -> OperationToken {
        let token = OperationToken(sessionID: sessionID, epoch: epoch, source: source, peripheralID: peripheralID)
        activeToken = token
        return token
    }

    private mutating func invalidateWork() {
        if epoch == UInt64.max {
            sessionID = UUID()
            epoch = 0
        } else {
            epoch += 1
        }
        activeToken = nil
        linkedParticipantID = nil
        operationStartedAt = nil
        scanDeadline = nil
        connectionDeadline = nil
        replayDeadline = nil
        candidate = nil
        confirmedText = nil
    }
}
