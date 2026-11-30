import Combine
import CoreBluetooth
import Foundation
import SpeakResearchCore

@MainActor
final class SpeakDeviceController: NSObject, ObservableObject, @preconcurrency CBCentralManagerDelegate {
    @Published private(set) var session = SpeakSession()

    private var manager: CBCentralManager?
    private var radioToken: OperationToken?
    private var requestedPeripheral: CBPeripheral?
    private var deadlineTask: Task<Void, Never>?

    func selectSource(_ source: SpeakSource) {
        session.selectSource(source)
        synchronizeControls()
    }

    func beginSession(consent: Bool) {
        let started = session.beginSession(consent: consent, now: Date())
        if started && session.source == .bluetooth {
            openManager(for: nil)
        }
        synchronizeControls()
    }

    func startScan() {
        guard manager?.state == .poweredOn, let token = session.beginScan(now: Date()) else { return }
        openManager(for: token)
        scheduleDeadline()
    }

    func selectDevice(_ id: UUID) {
        if session.selectPeripheral(id) { synchronizeControls() }
    }

    func connect() {
        guard manager?.state == .poweredOn, let token = session.beginConnection(now: Date()) else { return }
        openManager(for: token)
        scheduleDeadline()
    }

    func stopDevice(_ id: UUID) {
        guard session.stopDevice(id) else { return }
        if radioToken?.peripheralID == id {
            cancelRadioOperation()
        }
        scheduleDeadline()
    }

    func stop() {
        session.stop()
        synchronizeControls()
    }

    func background() {
        session.stop(reason: .backgrounded)
        synchronizeControls()
    }

    func revokeConsent() {
        session.revokeConsent()
        synchronizeControls()
    }

    func deleteLocalData() {
        session.deleteLocalData()
        synchronizeControls()
    }

    func replay(_ sample: DemoSample) {
        let now = Date()
        guard let token = session.beginDemoReplay(now: now) else { return }
        session.receiveDemoSample(sample, token: token, now: now)
        scheduleDeadline()
    }

    func confirm(_ id: UUID, text: String) {
        let now = Date()
        session.tick(now: now)
        session.confirmCandidate(id: id, userText: text, now: now)
        scheduleDeadline()
    }

    func setVolume(_ value: Double) {
        session.setVolume(value)
    }

    // Core Bluetooth does not include request tokens in delegate callbacks. A distinct
    // manager per scan or connection lets us reject old events even for the same UUID.
    private func openManager(for token: OperationToken?) {
        closeManager()
        radioToken = token
        manager = CBCentralManager(delegate: self, queue: .main, options: [
            CBCentralManagerOptionShowPowerAlertKey: false
        ])
    }

    private func cancelRadioOperation() {
        if let manager, manager.state == .poweredOn {
            if manager.isScanning { manager.stopScan() }
            if let peripheral = requestedPeripheral, peripheral.identifier == radioToken?.peripheralID {
                manager.cancelPeripheralConnection(peripheral)
            }
        }
        requestedPeripheral = nil
        radioToken = nil
    }

    private func closeManager() {
        cancelRadioOperation()
        manager?.delegate = nil
        manager = nil
    }

    private func synchronizeControls() {
        if !session.isOn || session.source != .bluetooth {
            closeManager()
        } else if let radioToken, session.activeToken != radioToken {
            cancelRadioOperation()
        }
        scheduleDeadline()
    }

    private func scheduleDeadline() {
        deadlineTask?.cancel()
        deadlineTask = nil
        let candidateDeadline = session.phase == .awaitingConfirmation ? session.candidate?.expiresAt : nil
        guard let deadline = session.scanDeadline ?? session.connectionDeadline ?? candidateDeadline else { return }
        let delay = max(0, deadline.timeIntervalSinceNow)
        deadlineTask = Task { [weak self] in
            do {
                try await Task.sleep(for: .seconds(delay))
            } catch {
                return
            }
            guard let self, !Task.isCancelled else { return }
            self.session.tick(now: Date())
            self.synchronizeControls()
        }
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard central === manager else { return }
        session.updateBluetoothState(BluetoothState(central.state))
        session.tick(now: Date())
        guard central.state == .poweredOn, let token = radioToken, token == session.activeToken else {
            synchronizeControls()
            return
        }

        if session.phase == .scanning && !central.isScanning {
            central.scanForPeripherals(withServices: nil, options: nil)
        } else if session.phase == .connecting, requestedPeripheral == nil, let id = token.peripheralID {
            guard let peripheral = central.retrievePeripherals(withIdentifiers: [id]).first(where: { $0.identifier == id }) else {
                session.receiveDisconnected(token: token)
                synchronizeControls()
                return
            }
            requestedPeripheral = peripheral
            central.connect(peripheral, options: nil)
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard central === manager, let token = radioToken, session.phase == .scanning else { return }
        let now = Date()
        let services = advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID] ?? []
        let observation = PeripheralObservation(
            id: peripheral.identifier,
            name: advertisementData[CBAdvertisementDataLocalNameKey] as? String ?? peripheral.name,
            rssi: RSSI.intValue,
            advertisedServiceUUIDs: services.map(\.uuidString),
            isConnectable: (advertisementData[CBAdvertisementDataIsConnectable] as? NSNumber)?.boolValue ?? false,
            lastSeen: now
        )
        session.receiveDiscovery(observation, token: token, now: now)
    }

    private func connectionToken(for peripheral: CBPeripheral, from central: CBCentralManager) -> OperationToken? {
        guard central === manager, peripheral === requestedPeripheral, let token = radioToken,
              token == session.activeToken, token.peripheralID == peripheral.identifier else { return nil }
        return token
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard session.phase == .connecting, let token = connectionToken(for: peripheral, from: central) else { return }
        let now = Date()
        session.tick(now: now)
        if session.isOn && !session.receiveConnected(token: token, now: now) {
            session.stop(reason: .invalidTime)
        }
        synchronizeControls()
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        connectionEnded(peripheral, from: central)
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        connectionEnded(peripheral, from: central)
    }

    private func connectionEnded(_ peripheral: CBPeripheral, from central: CBCentralManager) {
        guard let token = connectionToken(for: peripheral, from: central) else { return }
        requestedPeripheral = nil
        session.receiveDisconnected(token: token)
        synchronizeControls()
    }
}

private extension BluetoothState {
    init(_ state: CBManagerState) {
        switch state {
        case .unknown: self = .unknown
        case .resetting: self = .resetting
        case .unsupported: self = .unsupported
        case .unauthorized: self = .unauthorized
        case .poweredOff: self = .poweredOff
        case .poweredOn: self = .poweredOn
        @unknown default: self = .unknown
        }
    }
}
