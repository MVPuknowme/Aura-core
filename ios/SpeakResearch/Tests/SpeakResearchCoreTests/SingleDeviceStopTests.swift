import Foundation
import XCTest
@testable import SpeakResearchCore

final class SingleDeviceStopTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private let first = UUID()
    private let second = UUID()

    private func makeSession() throws -> SpeakSession {
        var session = SpeakSession()
        session.selectSource(.bluetooth)
        XCTAssertTrue(session.beginSession(consent: true, now: now))
        session.updateBluetoothState(.poweredOn)
        let scan = try XCTUnwrap(session.beginScan(now: now))
        for id in [first, second] {
            let device = PeripheralObservation(id: id, name: nil, rssi: nil,
                advertisedServiceUUIDs: [], isConnectable: true, lastSeen: now)
            XCTAssertTrue(session.receiveDiscovery(device, token: scan, now: now))
        }
        XCTAssertTrue(session.selectPeripheral(first))
        return session
    }

    func testStopSelectedDeviceBeforeConnectingPreservesConsentAndInventory() throws {
        var session = try makeSession()
        let inventory = session.discoveries
        let sessionID = session.sessionID

        XCTAssertFalse(session.stopDevice(second))
        XCTAssertEqual(session.selectedPeripheralID, first)
        XCTAssertTrue(session.stopDevice(first))
        XCTAssertNil(session.selectedPeripheralID)
        XCTAssertNil(session.beginConnection(now: now))
        XCTAssertEqual(session.discoveries, inventory)
        XCTAssertEqual(session.sessionID, sessionID)
        XCTAssertTrue(session.hasConsent)
        XCTAssertEqual(session.phase, .ready)
        XCTAssertFalse(session.stopDevice(first))
    }

    func testStopPendingDeviceRejectsLateCallbacksAfterExplicitReselection() throws {
        var session = try makeSession()
        let pending = try XCTUnwrap(session.beginConnection(now: now))
        XCTAssertFalse(session.stopDevice(second))
        XCTAssertEqual(session.activeToken, pending)
        XCTAssertTrue(session.stopDevice(first))
        XCTAssertNil(session.connectionDeadline)
        XCTAssertNil(session.activeToken)

        XCTAssertTrue(session.selectPeripheral(first))
        let retry = try XCTUnwrap(session.beginConnection(now: now))
        XCTAssertNotEqual(retry, pending)
        XCTAssertFalse(session.receiveConnected(token: pending, now: now))
        XCTAssertFalse(session.receiveDisconnected(token: pending))
        XCTAssertEqual(session.activeToken, retry)
        XCTAssertTrue(session.receiveConnected(token: retry, now: now))
    }

    func testConnectedStopCannotStopAnotherPeripheral() throws {
        var session = try makeSession()
        let original = try XCTUnwrap(session.beginConnection(now: now))
        XCTAssertTrue(session.receiveConnected(token: original, now: now))
        XCTAssertFalse(session.stopDevice(second))
        XCTAssertEqual(session.connectedPeripheralID, first)
        XCTAssertTrue(session.stopDevice(first))
        XCTAssertNil(session.connectedPeripheralID)

        XCTAssertTrue(session.selectPeripheral(second))
        let next = try XCTUnwrap(session.beginConnection(now: now))
        XCTAssertTrue(session.receiveConnected(token: next, now: now))
        XCTAssertFalse(session.receiveDisconnected(token: original))
        XCTAssertFalse(session.stopDevice(first))
        XCTAssertEqual(session.connectedPeripheralID, second)
        XCTAssertEqual(session.activeToken, next)
        XCTAssertEqual(session.phase, .connected)
    }
}
