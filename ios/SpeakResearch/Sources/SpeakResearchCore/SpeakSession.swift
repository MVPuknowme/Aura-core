import Foundation

// Deliberately inert test-first API shell. Production behavior follows the first RED CI run.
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
        self.sessionID = sessionID; self.epoch = epoch; self.source = source; self.peripheralID = peripheralID
    }
}

public struct BLEProfile: Equatable, Sendable {
    public let serviceUUID: String
    public let notifyCharacteristicUUID: String
    public init?(serviceUUID: String, notifyCharacteristicUUID: String) {
        self.serviceUUID = serviceUUID; self.notifyCharacteristicUUID = notifyCharacteristicUUID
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
        self.id = id; self.name = name; self.rssi = rssi; self.advertisedServiceUUIDs = advertisedServiceUUIDs
        self.isConnectable = isConnectable; self.lastSeen = lastSeen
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
    public var isOn: Bool { false }
    public init() {}
    public mutating func selectSource(_ source: SpeakSource) {}
    @discardableResult public mutating func beginSession(consent: Bool, now: Date) -> Bool { false }
    public mutating func updateBluetoothState(_ state: BluetoothState) {}
    public mutating func beginScan(now: Date, duration: TimeInterval = 10) -> OperationToken? { nil }
    @discardableResult public mutating func receiveDiscovery(_ observation: PeripheralObservation, token: OperationToken, now: Date) -> Bool { false }
    public mutating func finishScan(token: OperationToken) {}
    @discardableResult public mutating func selectPeripheral(_ id: UUID) -> Bool { false }
    public mutating func beginConnection(now: Date) -> OperationToken? { nil }
    @discardableResult public mutating func receiveConnected(token: OperationToken, now: Date) -> Bool { false }
    @discardableResult public mutating func receiveDisconnected(token: OperationToken) -> Bool { false }
    public mutating func beginDemoReplay(now: Date) -> OperationToken? { nil }
    @discardableResult public mutating func receiveDemoSample(_ sample: DemoSample, token: OperationToken, now: Date) -> Bool { false }
    @discardableResult public mutating func confirmCandidate(id: UUID, userText: String, now: Date) -> Bool { false }
    public mutating func tick(now: Date) {}
    public mutating func stop(reason: StopReason = .userStop) {}
    public mutating func revokeConsent() {}
    public mutating func deleteLocalData() {}
    public mutating func setVolume(_ value: Double) {}
    public mutating func configureProfile(_ value: BLEProfile?) {}
    public func requestLive(_ action: LiveAction) -> LiveDecision { .denied(.trustedAuthorityAndDecoderUnavailable) }
    public func metadataJSON(now: Date) -> Data? { nil }
}
