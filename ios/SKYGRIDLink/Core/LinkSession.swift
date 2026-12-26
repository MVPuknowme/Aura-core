import Foundation

/// Discovery results live only for one scan. Never encode these for transport.
struct NearbyDevice: Identifiable, Equatable {
    let id: UUID
    let name: String
    let rssi: Int?
    let connectable: Bool

    init(id: UUID, name: String?, rssi: Int, connectable: Bool) {
        self.id = id
        // Radio names are untrusted labels. Strip controls and bidi overrides.
        let label = (name ?? "").unicodeScalars.filter {
            !CharacterSet.controlCharacters.union(.newlines).contains($0)
        }
        let trimmed = String(label).trimmingCharacters(in: .whitespacesAndNewlines)
        self.name = trimmed.isEmpty ? "Unnamed accessory" : String(trimmed.prefix(40))
        self.rssi = (-127...20).contains(rssi) ? rssi : nil
        self.connectable = connectable
    }
}

/// The controller also checks the originating central manager and peripheral
/// by object identity. A fresh generation invalidates alerts, timers and sends.
struct LinkSession {
    enum Phase: Equatable { case idle, preparing, scanning, results, connecting, connected }
    enum Sharing: Equatable { case local, sending, verified(String), unconfirmed }

    private(set) var generation = UUID()
    private(set) var phase = Phase.idle
    private(set) var devices: [NearbyDevice] = []
    private(set) var selected: NearbyDevice?
    private(set) var sharing = Sharing.local
    private var reconnectUsed = false
    static let limit = 128

    mutating func start() {
        self = LinkSession()
        phase = .preparing
    }

    mutating func ready() -> Bool {
        guard phase == .preparing else { return false }
        phase = .scanning
        return true
    }

    @discardableResult
    mutating func discover(_ device: NearbyDevice) -> Bool {
        guard phase == .scanning else { return false }
        if let index = devices.firstIndex(where: { $0.id == device.id }) {
            devices[index] = device
        } else {
            guard devices.count < Self.limit else { return false }
            devices.append(device)
        }
        return true
    }

    mutating func finishScan() {
        if phase == .scanning { phase = .results }
    }

    mutating func authorize(_ device: NearbyDevice, scan: UUID) -> Bool {
        guard generation == scan, phase == .scanning || phase == .results,
              device.connectable, devices.contains(device) else { return false }
        selected = device
        devices.removeAll()
        phase = .connecting
        return true
    }

    mutating func connected(_ id: UUID) -> Bool {
        guard phase == .connecting, selected?.id == id else { return false }
        phase = .connected
        return true
    }

    /// One foreground reconnect is allowed only for the currently selected,
    /// already connected accessory. Invalidate in-flight sharing and alerts.
    mutating func beginReconnect(_ id: UUID) -> Bool {
        guard phase == .connected, selected?.id == id, !reconnectUsed else { return false }
        reconnectUsed = true
        generation = UUID()
        sharing = .local
        phase = .connecting
        return true
    }

    mutating func beginSharing(scan: UUID) -> Bool {
        guard scan == generation, phase == .connected, sharing == .local else { return false }
        sharing = .sending
        return true
    }

    mutating func finishSharing(scan: UUID, receipt: String?) {
        guard scan == generation, phase == .connected, sharing == .sending else { return }
        sharing = receipt.map(Sharing.verified) ?? .unconfirmed
    }

    mutating func clear() { self = LinkSession() }
}
