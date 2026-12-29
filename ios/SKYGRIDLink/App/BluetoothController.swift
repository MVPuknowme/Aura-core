import Combine
import CoreBluetooth
import Foundation

/// All delegate callbacks arrive on the main queue. Each scan owns a new
/// manager, so a delayed callback can never authorize a later scan.
@MainActor
final class BluetoothController: NSObject, ObservableObject, @preconcurrency CBCentralManagerDelegate {
    @Published private(set) var link = LinkSession()
    @Published private(set) var note = "Scan for nearby Bluetooth accessories."

    private var manager: CBCentralManager?
    private var found: [UUID: CBPeripheral] = [:]
    private var active: CBPeripheral?
    private var deadline: Task<Void, Never>?
    private var delivery: Task<Void, Never>?

    private var sceneActive = false

    func updateActivity(_ active: Bool) {
        sceneActive = active
        if !active, link.selected != nil {
            stop("Session ended. Scan again to reconnect.")
        }
    }

    func scan() {
        guard sceneActive, link.selected == nil else { return }
        stop()
        link.start()
        note = "Waiting for Bluetooth permission…"
        manager = CBCentralManager(delegate: self, queue: .main,
            options: [CBCentralManagerOptionShowPowerAlertKey: false])
        schedule(30, phase: .preparing) { $0.stop("Bluetooth isn’t ready. Check Settings and try again.") }
    }

    private func schedule(_ seconds: Int, phase: LinkSession.Phase,
                          action: @escaping @MainActor (BluetoothController) -> Void) {
        deadline?.cancel()
        let scan = link.generation
        deadline = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
            guard let self, !Task.isCancelled, self.link.generation == scan,
                  self.link.phase == phase else { return }
            action(self)
        }
    }

    func finishScan() {
        guard link.phase == .scanning else { return }
        if let manager, manager.state == .poweredOn { manager.stopScan() }
        link.finishScan()
        note = found.isEmpty ? "Nothing found. Wake your accessory and scan again."
                             : "Choose an accessory you recognize."
        schedule(60, phase: .results) { $0.stop("Results cleared. Scan again to refresh.") }
    }

    func connect(_ device: NearbyDevice, scan: UUID) {
        guard sceneActive, let manager, manager.state == .poweredOn, let target = found[device.id],
              link.authorize(device, scan: scan) else { return }
        manager.stopScan()
        active = target
        found.removeAll()
        note = "Connecting to this device…"
        schedule(15, phase: .connecting) { $0.stop("Connection timed out. Scan again to retry.") }
        manager.connect(target, options: nil)
    }

    func sendOnce(secret: String, scan: UUID) {
        guard sceneActive, manager?.state == .poweredOn, active?.state == .connected,
              active?.identifier == link.selected?.id,
              let report = LinkReport(host: SKYGRIDClient.host, secret: secret),
              link.beginSharing(scan: scan) else { return }
        delivery = Task { [weak self] in
            guard let self, self.link.generation == scan, self.active?.state == .connected else { return }
            let receipt = try? await SKYGRIDClient.send(report)
            guard !Task.isCancelled, self.active?.state == .connected else { return }
            self.link.finishSharing(scan: scan, receipt: receipt)
        }
    }

    func stop(_ message: String = "Session cleared. Scan when you’re ready.") {
        deadline?.cancel()
        deadline = nil
        delivery?.cancel()
        delivery = nil
        let previous = manager
        manager = nil
        previous?.delegate = nil
        if let previous, previous.state == .poweredOn {
            previous.stopScan()
            if let active { previous.cancelPeripheralConnection(active) }
        }
        active = nil
        found.removeAll()
        link.clear()
        note = message
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard manager === central else { return }
        switch central.state {
        case .poweredOn:
            guard link.ready() else { return }
            note = "Scanning for 12 seconds…"
            central.scanForPeripherals(withServices: nil,
                options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
            schedule(12, phase: .scanning) { $0.finishScan() }
        case .poweredOff:
            stop("Turn on Bluetooth in Settings, then scan again.")
        case .unauthorized:
            stop("Allow Bluetooth in Settings → Privacy & Security → Bluetooth, then scan again.")
        case .unsupported:
            stop("Bluetooth is unavailable. Try a physical iPhone or iPad.")
        case .unknown where link.phase == .preparing:
            break
        default:
            stop("Bluetooth was interrupted. Scan again when ready.")
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard manager === central, link.phase == .scanning else { return }
        let name = advertisementData[CBAdvertisementDataLocalNameKey] as? String ?? peripheral.name
        let canConnect = (advertisementData[CBAdvertisementDataIsConnectable] as? NSNumber)?.boolValue
        let device = NearbyDevice(id: peripheral.identifier, name: name, rssi: RSSI.intValue,
                                  connectable: canConnect == true)
        if link.discover(device) { found[device.id] = peripheral }
        if found.count == LinkSession.limit {
            finishScan()
            note = "Showing the first \(LinkSession.limit) accessories. Scan again to refresh."
        }
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard manager === central, active === peripheral, central.state == .poweredOn,
              link.connected(peripheral.identifier) else { return }
        deadline?.cancel()
        note = "Connected to this device."
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral,
                        error: Error?) {
        guard manager === central, active === peripheral else { return }
        stop("Couldn’t connect. Check your accessory and scan again.")
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral,
                        error: Error?) {
        guard manager === central, active === peripheral else { return }
        guard sceneActive, central.state == .poweredOn,
              link.beginReconnect(peripheral.identifier) else {
            stop("Connection lost. Scan again to reconnect.")
            return
        }
        // A send already delivered cannot be recalled. Cancel local work and
        // invalidate its generation before trying this selected accessory once.
        delivery?.cancel()
        delivery = nil
        note = "Connection lost. Trying once to reconnect…"
        schedule(15, phase: .connecting) { $0.stop("Reconnect timed out. Scan again to retry.") }
        central.connect(peripheral, options: nil)
    }
}
