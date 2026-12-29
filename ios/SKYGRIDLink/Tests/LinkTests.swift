import Foundation
import XCTest
@testable import SKYGRIDLinkCore

final class LinkTests: XCTestCase {
    private func device(id: UUID = UUID(), name: String? = "Sensor",
                        rssi: Int = -62, connectable: Bool = true) -> NearbyDevice {
        NearbyDevice(id: id, name: name, rssi: rssi, connectable: connectable)
    }

    private func scanning() -> LinkSession {
        var session = LinkSession()
        session.start()
        XCTAssertTrue(session.ready())
        return session
    }

    func testDiscoveryOnlyWhileScanning() {
        var session = LinkSession()
        let target = device()
        XCTAssertFalse(session.ready())
        XCTAssertFalse(session.discover(target))
        session.start()
        XCTAssertFalse(session.discover(target))
        XCTAssertTrue(session.ready())
        XCTAssertFalse(session.ready())
        XCTAssertTrue(session.discover(target))
        session.finishScan()
        XCTAssertFalse(session.discover(device()))
        XCTAssertEqual(session.devices, [target])
        XCTAssertNil(session.selected)
        XCTAssertEqual(session.phase, .results)
        XCTAssertFalse(session.connected(target.id))
        XCTAssertFalse(session.beginSharing(scan: session.generation))
    }

    func testBoundedResultsReplaceExistingIdentifierWithoutEvictingOthers() {
        var session = scanning()
        let first = device()
        session.discover(first)
        for _ in 1..<LinkSession.limit { XCTAssertTrue(session.discover(device())) }
        let overflow = device()
        XCTAssertFalse(session.discover(overflow))
        let update = device(id: first.id, rssi: -49)
        XCTAssertTrue(session.discover(update))
        XCTAssertEqual(session.devices.count, LinkSession.limit)
        XCTAssertEqual(session.devices.first, update)
        XCTAssertFalse(session.authorize(overflow, scan: session.generation))
    }

    func testOnlyCurrentConnectableSelectionCanConnect() {
        var session = scanning()
        let scan = session.generation
        let beacon = device(connectable: false)
        let target = device()
        let other = device()
        session.discover(beacon)
        session.discover(target)
        session.discover(other)
        XCTAssertFalse(session.authorize(beacon, scan: scan))
        XCTAssertFalse(session.authorize(device(id: beacon.id), scan: scan))
        XCTAssertFalse(session.authorize(device(id: target.id, name: "Changed"), scan: scan))
        XCTAssertNil(session.selected)
        XCTAssertTrue(session.authorize(target, scan: scan))
        XCTAssertEqual(session.selected, target)
        XCTAssertTrue(session.devices.isEmpty)
        XCTAssertFalse(session.authorize(other, scan: scan))
        XCTAssertFalse(session.connected(other.id))
        XCTAssertFalse(session.beginSharing(scan: scan))
        XCTAssertEqual(session.phase, .connecting)
        XCTAssertTrue(session.connected(target.id))
        XCTAssertFalse(session.connected(target.id))
        XCTAssertEqual(session.sharing, .local)
    }

    func testSharingRequiresSeparateConsentAndCompletesOnlyOnce() {
        var session = scanning()
        let scan = session.generation
        let target = device()
        session.discover(target)
        session.finishScan()
        XCTAssertTrue(session.authorize(target, scan: scan))
        XCTAssertTrue(session.connected(target.id))
        session.finishSharing(scan: scan, receipt: "unsolicited")
        XCTAssertEqual(session.sharing, .local)
        XCTAssertTrue(session.beginSharing(scan: scan))
        XCTAssertFalse(session.beginSharing(scan: scan))
        XCTAssertEqual(session.sharing, .sending)
        session.finishSharing(scan: scan, receipt: "accepted")
        session.finishSharing(scan: scan, receipt: nil)
        XCTAssertEqual(session.sharing, .verified("accepted"))
        XCTAssertFalse(session.beginSharing(scan: scan))
    }

    func testStoppingAtAnyStageClearsStateAndRejectsDelayedEvents() {
        let target = device()
        var session = LinkSession()
        session.start()
        let scan = session.generation
        var stages = [session]
        XCTAssertTrue(session.ready())
        session.discover(target)
        stages.append(session)
        session.finishScan()
        stages.append(session)
        XCTAssertTrue(session.authorize(target, scan: scan))
        stages.append(session)
        XCTAssertTrue(session.connected(target.id))
        stages.append(session)
        XCTAssertTrue(session.beginSharing(scan: scan))
        stages.append(session)
        session.finishSharing(scan: scan, receipt: "accepted")
        stages.append(session)

        for var stopped in stages {
            stopped.clear()
            XCTAssertNotEqual(stopped.generation, scan)
            XCTAssertFalse(stopped.ready())
            XCTAssertFalse(stopped.discover(target))
            stopped.finishScan()
            XCTAssertFalse(stopped.authorize(target, scan: scan))
            XCTAssertFalse(stopped.connected(target.id))
            XCTAssertFalse(stopped.beginSharing(scan: scan))
            stopped.finishSharing(scan: scan, receipt: "late")
            XCTAssertEqual(stopped.phase, .idle)
            XCTAssertTrue(stopped.devices.isEmpty)
            XCTAssertNil(stopped.selected)
            XCTAssertEqual(stopped.sharing, .local)
        }
    }

    func testSameAccessoryInNewScanRequiresFreshAuthorizations() {
        var session = scanning()
        let target = device()
        let old = session.generation
        session.discover(target)
        XCTAssertTrue(session.authorize(target, scan: old))
        XCTAssertTrue(session.connected(target.id))
        XCTAssertTrue(session.beginSharing(scan: old))
        session.clear()
        session.start()
        let current = session.generation
        XCTAssertTrue(session.ready())
        session.discover(target)
        XCTAssertFalse(session.authorize(target, scan: old))
        XCTAssertTrue(session.authorize(target, scan: current))
        XCTAssertTrue(session.connected(target.id))
        XCTAssertFalse(session.beginSharing(scan: old))
        XCTAssertTrue(session.beginSharing(scan: current))
        session.finishSharing(scan: old, receipt: "stale")
        XCTAssertEqual(session.sharing, .sending)
        session.finishSharing(scan: current, receipt: nil)
        session.finishSharing(scan: current, receipt: "late")
        XCTAssertEqual(session.sharing, .unconfirmed)
        XCTAssertFalse(session.beginSharing(scan: current))
    }

    func testReconnectIsLimitedToCurrentConnectedSelectionAndInvalidatesSharing() {
        var session = scanning()
        let target = device()
        let old = session.generation
        XCTAssertFalse(session.beginReconnect(target.id))
        session.discover(target)
        XCTAssertTrue(session.authorize(target, scan: old))
        XCTAssertFalse(session.beginReconnect(target.id))
        XCTAssertTrue(session.connected(target.id))
        XCTAssertTrue(session.beginSharing(scan: old))
        XCTAssertFalse(session.beginReconnect(UUID()))
        XCTAssertTrue(session.beginReconnect(target.id))
        XCTAssertNotEqual(session.generation, old)
        XCTAssertEqual(session.phase, .connecting)
        XCTAssertEqual(session.sharing, .local)
        XCTAssertFalse(session.beginReconnect(target.id))
        session.finishSharing(scan: old, receipt: "late")
        XCTAssertEqual(session.sharing, .local)
        XCTAssertFalse(session.connected(UUID()))
        XCTAssertTrue(session.connected(target.id))
        XCTAssertFalse(session.beginSharing(scan: old))
        session.clear()
        XCTAssertFalse(session.beginReconnect(target.id))
    }

    func testReconnectBudgetResetsOnlyWithFreshApproval() {
        var session = LinkSession()
        let target = device()
        for _ in 0..<2 {
            session.start()
            XCTAssertTrue(session.ready())
            session.discover(target)
            let scan = session.generation
            XCTAssertTrue(session.authorize(target, scan: scan))
            XCTAssertTrue(session.connected(target.id))
            XCTAssertTrue(session.beginReconnect(target.id))
            XCTAssertTrue(session.connected(target.id))
            XCTAssertFalse(session.beginReconnect(target.id))
            session.clear()
            XCTAssertFalse(session.authorize(target, scan: scan))
        }
    }

    func testUntrustedNamesAndUnavailableSignal() {
        XCTAssertEqual(device(name: nil).name, "Unnamed accessory")
        XCTAssertEqual(device(name: "  \n\t\u{202E} ").name, "Unnamed accessory")
        XCTAssertEqual(device(name: "  A\u{202E}B\r\nC\u{0} ").name, "ABC")
        let prefix = String(repeating: "é", count: 40)
        XCTAssertEqual(device(name: prefix + "…").name, prefix)
        for rssi in [-127, -70, 0, 20] { XCTAssertEqual(device(rssi: rssi).rssi, rssi) }
        for rssi in [-128, 21, 127] { XCTAssertNil(device(rssi: rssi).rssi) }
    }
}
