import CoreBluetooth
import Foundation
import SpeakResearchCore

/// Runs exclusively on the main queue. Each scan owns a new manager/delegate context.
/// A context makes at most one connection attempt, so late system callbacks cannot be
/// relabeled with a replacement connection token for the same peripheral identifier.
final class BluetoothTransport {
    static let dashboardSampleLifetime: TimeInterval = 3

    var onState: (BluetoothState) -> Void = { _ in }
    var tokenIsActive: (OperationToken) -> Bool = { _ in false }
    var onDiscovery: (PeripheralObservation, OperationToken) -> Void = { _, _ in }
    var onScanEnded: (OperationToken) -> Void = { _ in }
    var onConnected: (OperationToken) -> Bool = { _ in false }
    var onDisconnected: (OperationToken, String) -> Void = { _, _ in }
    var onConnectionTimeout: (OperationToken) -> Void = { _ in }
    var onMetadata: (OperationToken, String) -> Void = { _, _ in }
    var onDashboardRSSI: (OperationToken, Int?, TimeInterval) -> Void = { _, _, _ in }

    private var context: BluetoothContext?

    /// Called only by the explicit Prepare Bluetooth button. This does not scan.
    func prepare() {
        dispatchPrecondition(condition: .onQueue(.main))
        retireContext()
        let next = BluetoothContext(owner: self, scanToken: nil, scanDuration: nil)
        context = next
        next.initialize()
    }

    /// Called only after the model accepted an explicit scan action.
    func startScan(token: OperationToken, duration: TimeInterval) {
        dispatchPrecondition(condition: .onQueue(.main))
        retireContext()
        guard duration.isFinite, duration > 0, tokenIsActive(token) else { return }
        let next = BluetoothContext(owner: self, scanToken: token,
                                    scanDuration: min(duration, SpeakSession.maximumScanDuration))
        context = next
        next.initialize()
    }

    func stopScanning() {
        dispatchPrecondition(condition: .onQueue(.main))
        context?.finishScan()
    }

    func connect(token: OperationToken, profile: BLEProfile?) -> Bool {
        dispatchPrecondition(condition: .onQueue(.main))
        return context?.connect(token: token, profile: profile) ?? false
    }

    func requestDashboardRSSI(token: OperationToken) {
        dispatchPrecondition(condition: .onQueue(.main))
        context?.requestDashboardRSSI(token: token)
    }

    func discardPendingDashboardRSSI() {
        dispatchPrecondition(condition: .onQueue(.main))
        context?.discardPendingDashboardRSSI()
    }

    /// Model invalidation happens first at the caller; then cancellation is requested from iOS.
    func stop() {
        dispatchPrecondition(condition: .onQueue(.main))
        retireContext()
    }

    fileprivate func isCurrent(_ candidate: BluetoothContext) -> Bool {
        context === candidate && candidate.isValid
    }

    private func retireContext() {
        let previous = context
        context = nil // Reject callbacks before invoking any system termination method.
        previous?.invalidate()
    }
}

private final class BluetoothContext: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    weak var owner: BluetoothTransport?
    let scanToken: OperationToken?
    private(set) var isValid = true

    private var manager: CBCentralManager?
    private var peripherals: [UUID: CBPeripheral] = [:]
    private var scanTimer: DispatchWorkItem?
    private var connectionTimer: DispatchWorkItem?
    private let scanDuration: TimeInterval?
    private let scanExpiresUptime: TimeInterval?
    private var scanStarted = false
    private var scanFinished = false
    private var hasReachedPoweredOn = false
    private var attemptedConnection = false
    private var connectionToken: OperationToken?
    private var connectedPeripheral: CBPeripheral?
    private var configuredProfile: BLEProfile?
    private var configuredService: CBService?
    private var rssiReadInFlight = false
    private var rssiRequestedAt: TimeInterval?

    init(owner: BluetoothTransport, scanToken: OperationToken?, scanDuration: TimeInterval?) {
        self.owner = owner
        self.scanToken = scanToken
        self.scanDuration = scanDuration
        self.scanExpiresUptime = scanDuration.map { ProcessInfo.processInfo.systemUptime + $0 }
        super.init()
    }

    func initialize() {
        // No restoration identifier, background modes, auto-connect options, or peripheral retrieval.
        manager = CBCentralManager(delegate: self, queue: .main,
                                   options: [CBCentralManagerOptionShowPowerAlertKey: false])
        if let duration = scanDuration {
            let work = DispatchWorkItem { [weak self] in self?.finishScan() }
            scanTimer = work
            DispatchQueue.main.asyncAfter(deadline: .now() + duration, execute: work)
        }
    }

    func invalidate() {
        guard isValid else { return }
        isValid = false
        scanTimer?.cancel()
        connectionTimer?.cancel()
        scanTimer = nil
        connectionTimer = nil
        rssiReadInFlight = false
        rssiRequestedAt = nil
        // Delegates and token validity are removed before cancellation, including pending connects.
        manager?.delegate = nil
        connectedPeripheral?.delegate = nil
        if let manager, manager.state == .poweredOn {
            if manager.isScanning { manager.stopScan() }
            if let peripheral = connectedPeripheral {
                manager.cancelPeripheralConnection(peripheral)
            }
        }
        connectionToken = nil
        connectedPeripheral = nil
        configuredService = nil
        configuredProfile = nil
        peripherals.removeAll()
        manager = nil
    }

    func finishScan() {
        guard isValid, owner?.isCurrent(self) == true, !scanFinished else { return }
        scanFinished = true
        scanTimer?.cancel()
        scanTimer = nil
        if let manager, manager.state == .poweredOn, manager.isScanning { manager.stopScan() }
        if let token = scanToken { owner?.onScanEnded(token) }
    }

    func connect(token: OperationToken, profile: BLEProfile?) -> Bool {
        guard isValid, owner?.isCurrent(self) == true, owner?.tokenIsActive(token) == true,
              !attemptedConnection, token.source == .bluetooth,
              scanToken?.sessionID == token.sessionID, let id = token.peripheralID,
              let peripheral = peripherals[id], let manager, manager.state == .poweredOn else { return false }
        finishScan()
        attemptedConnection = true
        connectionToken = token // Assigned once; never rebound after cancellation or failure.
        connectedPeripheral = peripheral
        configuredProfile = profile
        peripheral.delegate = self
        manager.connect(peripheral, options: nil)
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.owner?.isCurrent(self) == true,
                  self.owner?.tokenIsActive(token) == true else { return }
            self.owner?.onConnectionTimeout(token)
        }
        connectionTimer = work
        DispatchQueue.main.asyncAfter(deadline: .now() + SpeakSession.connectionTimeout, execute: work)
        return true
    }

    func requestDashboardRSSI(token: OperationToken) {
        guard !rssiReadInFlight, manager?.state == .poweredOn,
              let peripheral = connectedPeripheral, peripheral.state == .connected,
              validConnection(for: peripheral) == token else { return }
        rssiReadInFlight = true
        rssiRequestedAt = ProcessInfo.processInfo.systemUptime
        peripheral.readRSSI()
    }

    func discardPendingDashboardRSSI() {
        // CoreBluetooth returns no read ID. Drain the outstanding callback before
        // issuing another read, even if its deadline passes or the dashboard stops.
        rssiRequestedAt = nil
    }

    func peripheral(_ peripheral: CBPeripheral, didReadRSSI RSSI: NSNumber, error: Error?) {
        guard rssiReadInFlight, let token = validConnection(for: peripheral) else { return }
        rssiReadInFlight = false
        guard let requestedAt = rssiRequestedAt else { return }
        rssiRequestedAt = nil

        let age = ProcessInfo.processInfo.systemUptime - requestedAt
        let raw = RSSI.doubleValue
        let value: Int?
        if error == nil, manager?.state == .poweredOn, peripheral.state == .connected,
           age >= 0, age < BluetoothTransport.dashboardSampleLifetime,
           let dbm = Int(exactly: raw), (-127...20).contains(dbm) {
            value = dbm
        } else {
            value = nil
        }
        owner?.onDashboardRSSI(token, value, requestedAt)
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard current(central) else { return }
        let state = Self.mapState(central.state)
        // A new manager can begin unknown; its explicit pending scan still has the original
        // monotonic deadline. Unknown after a working radio is permission/availability loss.
        if state == .unknown, !hasReachedPoweredOn { return }
        if state == .poweredOn { hasReachedPoweredOn = true }
        owner?.onState(state)
        guard current(central), state == .poweredOn, !scanStarted, !scanFinished,
              let token = scanToken, owner?.tokenIsActive(token) == true,
              let expiry = scanExpiresUptime, ProcessInfo.processInfo.systemUptime < expiry else { return }
        scanStarted = true
        // Deliberately nil: inventory all visible advertising BLE peripherals, without a service filter.
        // Coalesced duplicates keep the inventory bounded by devices rather than advertisement frequency.
        central.scanForPeripherals(withServices: nil,
                                   options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard current(central), scanStarted, !scanFinished, let token = scanToken,
              owner?.tokenIsActive(token) == true, let expiry = scanExpiresUptime,
              ProcessInfo.processInfo.systemUptime < expiry else { return }
        peripherals[peripheral.identifier] = peripheral
        let services = (advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID] ?? [])
            .map(\.uuidString)
        let connectable = (advertisementData[CBAdvertisementDataIsConnectable] as? NSNumber)?.boolValue ?? false
        let name = advertisementData[CBAdvertisementDataLocalNameKey] as? String ?? peripheral.name
        let observation = PeripheralObservation(
            id: peripheral.identifier, name: name, rssi: RSSI.intValue,
            advertisedServiceUUIDs: services, isConnectable: connectable, lastSeen: Date()
        )
        owner?.onDiscovery(observation, token)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard current(central), let token = validConnection(for: peripheral),
              owner?.onConnected(token) == true else {
            // A canceled or stale successful connection is never adopted by a later session.
            if central.state == .poweredOn { central.cancelPeripheralConnection(peripheral) }
            return
        }
        connectionTimer?.cancel()
        connectionTimer = nil
        guard let profile = configuredProfile else {
            owner?.onMetadata(token, "Connected for metadata only. No service profile is configured; no sensor stream is active.")
            return
        }
        owner?.onMetadata(token, "Checking only the service and characteristic UUIDs you supplied. No sensor values are read.")
        peripheral.discoverServices([CBUUID(string: profile.serviceUUID)])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        guard current(central), let token = validConnection(for: peripheral) else { return }
        connectionTimer?.cancel()
        connectionTimer = nil
        owner?.onDisconnected(token, "Connection failed. Start a new session and scan to try again.")
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        guard current(central), let token = validConnection(for: peripheral) else { return }
        connectionTimer?.cancel()
        connectionTimer = nil
        owner?.onDisconnected(token, "Device disconnected. Automatic reconnection is disabled.")
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard let token = validConnection(for: peripheral), let profile = configuredProfile else { return }
        guard error == nil else {
            owner?.onMetadata(token, "Service metadata could not be discovered. No notification subscription was started.")
            return
        }
        guard let service = peripheral.services?.first(where: { $0.uuid == CBUUID(string: profile.serviceUUID) }) else {
            owner?.onMetadata(token, "The supplied service UUID was not found. A valid UUID does not establish device compatibility.")
            return
        }
        configuredService = service
        peripheral.discoverCharacteristics([CBUUID(string: profile.notifyCharacteristicUUID)], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard let token = validConnection(for: peripheral), let profile = configuredProfile,
              configuredService === service else { return }
        guard error == nil,
              let characteristic = service.characteristics?.first(where: { $0.uuid == CBUUID(string: profile.notifyCharacteristicUUID) }) else {
            owner?.onMetadata(token, "The supplied characteristic could not be found. Notifications remain unavailable.")
            return
        }
        let supportsNotifications = characteristic.properties.contains(.notify) || characteristic.properties.contains(.indicate)
        let detail = supportsNotifications
            ? "The configured characteristic advertises Notify or Indicate. Subscription is still blocked: trusted authorization and a validated decoder are unavailable."
            : "The configured characteristic does not advertise Notify or Indicate. Subscription is blocked."
        owner?.onMetadata(token, detail)
        // No setNotifyValue, readValue, writeValue, or data-decoding path exists in this release.
    }

    private func current(_ central: CBCentralManager) -> Bool {
        isValid && manager === central && owner?.isCurrent(self) == true
    }

    private func validConnection(for peripheral: CBPeripheral) -> OperationToken? {
        guard isValid, owner?.isCurrent(self) == true, connectedPeripheral === peripheral,
              let token = connectionToken, token.peripheralID == peripheral.identifier,
              owner?.tokenIsActive(token) == true else { return nil }
        return token
    }

    private static func mapState(_ state: CBManagerState) -> BluetoothState {
        switch state {
        case .unknown: return .unknown
        case .resetting: return .resetting
        case .unsupported: return .unsupported
        case .unauthorized: return .unauthorized
        case .poweredOff: return .poweredOff
        case .poweredOn: return .poweredOn
        @unknown default: return .unknown
        }
    }
}
