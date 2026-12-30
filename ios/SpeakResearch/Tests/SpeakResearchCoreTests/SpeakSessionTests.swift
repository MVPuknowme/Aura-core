import Foundation
import XCTest
@testable import SpeakResearchCore

final class SpeakSessionTests: XCTestCase {
    private let start = Date(timeIntervalSince1970: 1_800_000_000)
    private let peripheralID = UUID(uuidString: "11111111-2222-3333-4444-555555555555")!

    private func active(_ source: SpeakSource = .demo) -> SpeakSession {
        var session = SpeakSession()
        session.selectSource(source)
        XCTAssertTrue(session.beginSession(consent: true, now: start))
        if source == .bluetooth { session.updateBluetoothState(.poweredOn) }
        return session
    }

    private func observation(_ id: UUID? = nil) -> PeripheralObservation {
        PeripheralObservation(
            id: id ?? peripheralID, name: "User-selected sensor", rssi: -52,
            advertisedServiceUUIDs: ["180D"], isConnectable: true, lastSeen: start
        )
    }

    private func selectedSession() throws -> SpeakSession {
        var session = active(.bluetooth)
        let token = try XCTUnwrap(session.beginScan(now: start))
        XCTAssertTrue(session.receiveDiscovery(observation(), token: token, now: start))
        XCTAssertTrue(session.selectPeripheral(peripheralID))
        return session
    }

    private func candidateSession() throws -> SpeakSession {
        var session = active()
        let token = try XCTUnwrap(session.beginDemoReplay(now: start))
        XCTAssertTrue(session.receiveDemoSample(.water, token: token, now: start.addingTimeInterval(1)))
        return session
    }

    func testStartupIsOffWithNoConsentAcquisitionCandidateOrConnection() {
        let session = SpeakSession()
        XCTAssertEqual(session.phase, .off)
        XCTAssertFalse(session.isOn)
        XCTAssertFalse(session.hasConsent)
        XCTAssertNil(session.activeToken)
        XCTAssertNil(session.selectedPeripheralID)
        XCTAssertNil(session.connectedPeripheralID)
        XCTAssertNil(session.candidate)
        XCTAssertNil(session.confirmedText)
        XCTAssertTrue(session.discoveries.isEmpty)
    }

    func testLocalConsentIsRequiredAndDoesNotAuthorizeLiveOperations() {
        var session = SpeakSession()
        XCTAssertFalse(session.beginSession(consent: false, now: start))
        XCTAssertFalse(session.isOn)
        XCTAssertNil(session.beginDemoReplay(now: start))
        XCTAssertTrue(session.beginSession(consent: true, now: start))
        for action in LiveAction.allCases {
            XCTAssertEqual(session.requestLive(action), .denied(.trustedAuthorityAndDecoderUnavailable))
        }
    }

    func testExplicitScanRequiresBluetoothSourceSessionAndPoweredOnRadio() {
        var session = SpeakSession()
        XCTAssertNil(session.beginScan(now: start))
        XCTAssertTrue(session.beginSession(consent: true, now: start))
        session.updateBluetoothState(.poweredOn)
        XCTAssertNil(session.beginScan(now: start))
        session.selectSource(.bluetooth)
        XCTAssertFalse(session.hasConsent)
        XCTAssertNil(session.beginScan(now: start))
        XCTAssertTrue(session.beginSession(consent: true, now: start))
        session.updateBluetoothState(.unauthorized)
        XCTAssertNil(session.beginScan(now: start))
        session.updateBluetoothState(.poweredOn)
        XCTAssertNil(session.beginScan(now: start), "Restored permission must not revive consent.")
        XCTAssertTrue(session.beginSession(consent: true, now: start))
        XCTAssertNotNil(session.beginScan(now: start))
    }

    func testScanUsesDefaultTenSecondsAndRejectsCallbacksAtDeadline() throws {
        var session = active(.bluetooth)
        let token = try XCTUnwrap(session.beginScan(now: start))
        XCTAssertEqual(session.phase, .scanning)
        XCTAssertEqual(session.scanDeadline, start.addingTimeInterval(10))
        XCTAssertTrue(session.receiveDiscovery(observation(), token: token, now: start.addingTimeInterval(9)))
        XCTAssertFalse(session.receiveDiscovery(observation(UUID()), token: token, now: start.addingTimeInterval(10)))
        session.tick(now: start.addingTimeInterval(10))
        XCTAssertEqual(session.phase, .ready)
        XCTAssertNil(session.activeToken)
        XCTAssertEqual(session.discoveries.count, 1)
    }

    func testScanCannotExceedSixtySecondsAndRejectsInvalidDurations() throws {
        var session = active(.bluetooth)
        XCTAssertNotNil(session.beginScan(now: start, duration: 999))
        XCTAssertEqual(session.scanDeadline, start.addingTimeInterval(60))
        session.finishScan(token: try XCTUnwrap(session.activeToken))
        for duration in [0.0, -1, .nan, .infinity, -.infinity] {
            XCTAssertNil(session.beginScan(now: start, duration: duration))
        }
    }

    func testInventoryAcceptsAllAdvertisingIdentifiersWithoutServiceFilterAndDeduplicates() throws {
        var session = active(.bluetooth)
        let token = try XCTUnwrap(session.beginScan(now: start))
        let unnamedID = UUID()
        let unnamed = PeripheralObservation(id: unnamedID, name: nil, rssi: 127,
            advertisedServiceUUIDs: [], isConnectable: false, lastSeen: start)
        XCTAssertTrue(session.receiveDiscovery(unnamed, token: token, now: start))
        XCTAssertTrue(session.receiveDiscovery(observation(), token: token, now: start))
        XCTAssertTrue(session.receiveDiscovery(observation(), token: token, now: start.addingTimeInterval(1)))
        XCTAssertEqual(session.discoveries.count, 2)
        XCTAssertNil(session.discoveries.first(where: { $0.id == unnamedID })?.rssi)
        XCTAssertNil(session.candidate, "Advertising metadata must never become language.")
        XCTAssertNil(session.connectedPeripheralID, "Discovery must never connect automatically.")
    }

    func testSelectingRequiresObservedConnectableDeviceAndInvalidatesScanToken() throws {
        var session = active(.bluetooth)
        XCTAssertFalse(session.selectPeripheral(peripheralID))
        let token = try XCTUnwrap(session.beginScan(now: start))
        let blockedID = UUID()
        XCTAssertTrue(session.receiveDiscovery(PeripheralObservation(id: blockedID, name: "Beacon", rssi: -60,
            advertisedServiceUUIDs: [], isConnectable: false, lastSeen: start), token: token, now: start))
        XCTAssertFalse(session.selectPeripheral(blockedID))
        XCTAssertTrue(session.receiveDiscovery(observation(), token: token, now: start))
        XCTAssertTrue(session.selectPeripheral(peripheralID))
        XCTAssertEqual(session.selectedPeripheralID, peripheralID)
        XCTAssertEqual(session.phase, .ready)
        XCTAssertNil(session.connectedPeripheralID)
        XCTAssertFalse(session.receiveDiscovery(observation(UUID()), token: token, now: start))
    }

    func testConnectionRequiresExplicitRequestAndMatchingPeripheralToken() throws {
        var session = try selectedSession()
        XCTAssertNil(session.connectedPeripheralID)
        let token = try XCTUnwrap(session.beginConnection(now: start))
        XCTAssertEqual(token.peripheralID, peripheralID)
        XCTAssertEqual(session.phase, .connecting)
        let wrong = OperationToken(sessionID: token.sessionID, epoch: token.epoch,
            source: token.source, peripheralID: UUID())
        XCTAssertFalse(session.receiveConnected(token: wrong, now: start))
        XCTAssertTrue(session.receiveConnected(token: token, now: start))
        XCTAssertEqual(session.connectedPeripheralID, peripheralID)
        XCTAssertEqual(session.phase, .connected)
        XCTAssertEqual(session.requestLive(.subscribe), .denied(.trustedAuthorityAndDecoderUnavailable))
    }

    func testConnectionTimeoutInvalidatesLateSuccess() throws {
        var session = try selectedSession()
        let token = try XCTUnwrap(session.beginConnection(now: start))
        session.tick(now: start.addingTimeInterval(30))
        XCTAssertFalse(session.receiveConnected(token: token, now: start.addingTimeInterval(31)))
        XCTAssertFalse(session.linkParticipant(UUID(), to: token, now: start.addingTimeInterval(31)))
        XCTAssertNil(session.connectedPeripheralID)
        XCTAssertNil(session.activeToken)
        XCTAssertEqual(session.phase, .off)
    }

    func testParticipantLinkRequiresExplicitChoiceForTheConfirmedConnection() throws {
        let participant = UUID()
        var session = try selectedSession()
        let token = try XCTUnwrap(session.beginConnection(now: start))
        XCTAssertFalse(session.linkParticipant(participant, to: token, now: start))
        let connectedAt = start.addingTimeInterval(1)
        XCTAssertTrue(session.receiveConnected(token: token, now: connectedAt))
        XCTAssertNil(session.linkedParticipantID)
        let wrongDevice = OperationToken(sessionID: token.sessionID, epoch: token.epoch,
                                         source: .bluetooth, peripheralID: UUID())
        XCTAssertFalse(session.linkParticipant(participant, to: wrongDevice, now: connectedAt))
        XCTAssertFalse(session.linkParticipant(participant, to: token, now: start))
        XCTAssertFalse(session.linkParticipant(participant, to: token, now: Date(timeIntervalSince1970: .nan)))
        XCTAssertTrue(session.linkParticipant(participant, to: token, now: connectedAt))
        XCTAssertFalse(session.linkParticipant(UUID(), to: token, now: connectedAt))
        XCTAssertEqual(session.linkedParticipantID, participant)
        for action in LiveAction.allCases {
            XCTAssertEqual(session.requestLive(action), .denied(.trustedAuthorityAndDecoderUnavailable))
        }
        let metadata = try XCTUnwrap(session.metadataJSON(now: connectedAt))
        let exported = String(decoding: metadata, as: UTF8.self).lowercased()
        XCTAssertFalse(exported.contains(participant.uuidString.lowercased()))
        XCTAssertFalse(exported.contains(peripheralID.uuidString.lowercased()))
        session.unlinkParticipant()
        XCTAssertNil(session.linkedParticipantID)
        XCTAssertEqual(session.phase, .connected)
        XCTAssertTrue(session.linkParticipant(UUID(), to: token, now: connectedAt))
    }

    func testSamePeripheralInFreshSessionRequiresFreshParticipantConfirmation() throws {
        let participant = UUID()
        var session = try selectedSession()
        let first = try XCTUnwrap(session.beginConnection(now: start))
        XCTAssertTrue(session.receiveConnected(token: first, now: start))
        XCTAssertTrue(session.linkParticipant(participant, to: first, now: start))
        XCTAssertTrue(session.receiveDisconnected(token: first))
        XCTAssertNil(session.linkedParticipantID)

        XCTAssertTrue(session.beginSession(consent: true, now: start))
        let scan = try XCTUnwrap(session.beginScan(now: start))
        XCTAssertTrue(session.receiveDiscovery(observation(), token: scan, now: start))
        XCTAssertTrue(session.selectPeripheral(peripheralID))
        let second = try XCTUnwrap(session.beginConnection(now: start))
        XCTAssertTrue(session.receiveConnected(token: second, now: start))
        XCTAssertFalse(session.linkParticipant(participant, to: first, now: start))
        XCTAssertNil(session.linkedParticipantID)
        XCTAssertTrue(session.linkParticipant(participant, to: second, now: start))
        XCTAssertFalse(session.receiveDisconnected(token: first))
        XCTAssertEqual(session.linkedParticipantID, participant)
    }

    func testSessionInvalidationClearsAssociationAndRejectsOldConfirmation() throws {
        let participant = UUID()
        let terminate: [(inout SpeakSession) -> Void] = [
            { $0.stop() }, { $0.stop(reason: .backgrounded) }, { $0.revokeConsent() },
            { $0.updateBluetoothState(.unauthorized) }, { $0.selectSource(.demo) },
            { $0.deleteLocalData() }, { _ = $0.beginSession(consent: false, now: self.start) },
            { $0.tick(now: self.start.addingTimeInterval(-1)) }
        ]
        for invalidate in terminate {
            var session = try selectedSession()
            let token = try XCTUnwrap(session.beginConnection(now: start))
            XCTAssertTrue(session.receiveConnected(token: token, now: start))
            XCTAssertTrue(session.linkParticipant(participant, to: token, now: start))
            invalidate(&session)
            XCTAssertNil(session.linkedParticipantID)
            XCTAssertFalse(session.linkParticipant(participant, to: token, now: start))
        }
    }

    func testStopRejectsLateDiscoveryConnectionReplayAndConfirmation() throws {
        var scan = active(.bluetooth)
        let scanToken = try XCTUnwrap(scan.beginScan(now: start))
        scan.stop()
        XCTAssertFalse(scan.receiveDiscovery(observation(), token: scanToken, now: start))
        XCTAssertFalse(scan.hasConsent)

        var connection = try selectedSession()
        let connectionToken = try XCTUnwrap(connection.beginConnection(now: start))
        connection.stop()
        XCTAssertFalse(connection.receiveConnected(token: connectionToken, now: start))

        var replay = active()
        let replayToken = try XCTUnwrap(replay.beginDemoReplay(now: start))
        replay.stop()
        XCTAssertFalse(replay.receiveDemoSample(.water, token: replayToken, now: start))

        var candidate = try candidateSession()
        let id = try XCTUnwrap(candidate.candidate?.id)
        candidate.stop()
        XCTAssertFalse(candidate.confirmCandidate(id: id, userText: "Water please", now: start))
        XCTAssertNil(candidate.candidate)
        XCTAssertNil(candidate.confirmedText)
    }

    func testRevokeAndBackgroundAlwaysStopAndInvalidateCallbacks() throws {
        for reason in [StopReason.revoked, .backgrounded, .userStop] {
            var session = active()
            let token = try XCTUnwrap(session.beginDemoReplay(now: start))
            session.stop(reason: reason)
            XCTAssertFalse(session.isOn)
            XCTAssertFalse(session.hasConsent)
            XCTAssertFalse(session.receiveDemoSample(.hello, token: token, now: start))
            XCTAssertEqual(session.lastStopReason, reason)
        }
        var session = try candidateSession()
        session.revokeConsent()
        XCTAssertNil(session.candidate)
        XCTAssertFalse(session.hasConsent)
        XCTAssertEqual(session.lastStopReason, .revoked)
    }

    func testDisconnectedAndPermissionLostSessionsDoNotReconnect() throws {
        var session = try selectedSession()
        let token = try XCTUnwrap(session.beginConnection(now: start))
        XCTAssertTrue(session.receiveConnected(token: token, now: start))
        XCTAssertTrue(session.receiveDisconnected(token: token))
        XCTAssertFalse(session.receiveConnected(token: token, now: start))
        XCTAssertNil(session.beginConnection(now: start))
        XCTAssertEqual(session.phase, .off)
        XCTAssertNil(session.selectedPeripheralID)

        session = try selectedSession()
        let next = try XCTUnwrap(session.beginConnection(now: start))
        session.updateBluetoothState(.poweredOff)
        session.updateBluetoothState(.poweredOn)
        XCTAssertFalse(session.receiveConnected(token: next, now: start))
        XCTAssertFalse(session.hasConsent)
        XCTAssertNil(session.beginConnection(now: start))
    }

    func testStaleDisconnectCannotTerminateNewSession() throws {
        var session = try selectedSession()
        let token = try XCTUnwrap(session.beginConnection(now: start))
        session.stop()
        session.selectSource(.demo)
        XCTAssertTrue(session.beginSession(consent: true, now: start))
        XCTAssertFalse(session.receiveDisconnected(token: token))
        XCTAssertTrue(session.isOn)
        XCTAssertEqual(session.source, .demo)
    }

    func testSourceAndNewSessionInvalidateOldWorkAndRequireFreshConsent() throws {
        var session = try candidateSession()
        let oldID = session.sessionID
        let candidateID = try XCTUnwrap(session.candidate?.id)
        let oldToken = try XCTUnwrap(session.activeToken)
        session.selectSource(.bluetooth)
        XCTAssertFalse(session.isOn)
        XCTAssertFalse(session.hasConsent)
        XCTAssertNil(session.candidate)
        XCTAssertFalse(session.confirmCandidate(id: candidateID, userText: "hello", now: start))
        XCTAssertFalse(session.receiveDemoSample(.hello, token: oldToken, now: start))
        XCTAssertTrue(session.beginSession(consent: true, now: start))
        XCTAssertNotEqual(session.sessionID, oldID)
        XCTAssertEqual(session.requestLive(.decode), .denied(.trustedAuthorityAndDecoderUnavailable))
    }

    func testNewReplayInvalidatesPreviousReplayAndCandidateIDs() throws {
        var session = active()
        let old = try XCTUnwrap(session.beginDemoReplay(now: start))
        let current = try XCTUnwrap(session.beginDemoReplay(now: start))
        XCTAssertFalse(session.receiveDemoSample(.hello, token: old, now: start))
        XCTAssertTrue(session.receiveDemoSample(.water, token: current, now: start))
        let previousID = try XCTUnwrap(session.candidate?.id)
        XCTAssertNotNil(session.beginDemoReplay(now: start))
        XCTAssertFalse(session.confirmCandidate(id: previousID, userText: "stale", now: start))
    }

    func testDemoPreservesSyntheticSignalAssistanceAndUserTextSeparately() throws {
        var session = try candidateSession()
        let candidate = try XCTUnwrap(session.candidate)
        XCTAssertEqual(candidate.origin, .syntheticReplay)
        XCTAssertEqual(candidate.source, .demo)
        XCTAssertEqual(candidate.signalText, "water")
        XCTAssertEqual(candidate.assistedText, "I would like some water.")
        XCTAssertEqual(candidate.sessionID, session.sessionID)
        XCTAssertEqual(session.phase, .awaitingConfirmation)
        XCTAssertNil(session.confirmedText)
        XCTAssertTrue(session.confirmCandidate(id: candidate.id, userText: " A glass of water, please. ", now: start.addingTimeInterval(2)))
        XCTAssertEqual(session.candidate, candidate)
        XCTAssertEqual(session.confirmedText?.text, "A glass of water, please.")
        XCTAssertEqual(session.confirmedText?.candidateID, candidate.id)
        XCTAssertEqual(session.confirmedText?.origin, .syntheticReplay)
        XCTAssertEqual(session.phase, .confirmed)
        XCTAssertEqual(session.requestLive(.speech), .denied(.trustedAuthorityAndDecoderUnavailable))
    }

    func testBluetoothTokenAndFabricatedSourceCannotInjectDemoLanguage() throws {
        var session = active(.bluetooth)
        let token = try XCTUnwrap(session.beginScan(now: start))
        XCTAssertFalse(session.receiveDemoSample(.hello, token: token, now: start))
        let forged = OperationToken(sessionID: token.sessionID, epoch: token.epoch, source: .demo, peripheralID: nil)
        XCTAssertFalse(session.receiveDemoSample(.hello, token: forged, now: start))
        XCTAssertNil(session.candidate)
    }

    func testExpiredOrUnknownCandidateCannotBeConfirmed() throws {
        var session = try candidateSession()
        let candidate = try XCTUnwrap(session.candidate)
        XCTAssertFalse(session.confirmCandidate(id: UUID(), userText: "hello", now: start))
        XCTAssertFalse(session.confirmCandidate(id: candidate.id, userText: "hello", now: candidate.expiresAt))
        session.tick(now: candidate.expiresAt)
        XCTAssertNil(session.candidate)
        XCTAssertNil(session.confirmedText)
        XCTAssertEqual(session.phase, .ready)
    }

    func testConfirmationRejectsBlankAndOversizedTextWithoutDiscardingOriginal() throws {
        var session = try candidateSession()
        let candidate = try XCTUnwrap(session.candidate)
        XCTAssertFalse(session.confirmCandidate(id: candidate.id, userText: " \n ", now: start.addingTimeInterval(2)))
        XCTAssertFalse(session.confirmCandidate(id: candidate.id,
            userText: String(repeating: "x", count: SpeakSession.maximumConfirmedTextLength + 1), now: start.addingTimeInterval(2)))
        XCTAssertEqual(session.candidate, candidate)
        XCTAssertNil(session.confirmedText)
    }

    func testVolumeClampsAndNonfiniteInputsBecomeSilent() {
        var session = SpeakSession()
        session.setVolume(0.25)
        XCTAssertEqual(session.volume, 0.25)
        session.setVolume(2)
        XCTAssertEqual(session.volume, 1)
        session.setVolume(-1)
        XCTAssertEqual(session.volume, 0)
        for value in [Double.nan, .infinity, -.infinity] {
            session.setVolume(value)
            XCTAssertEqual(session.volume, 0)
        }
    }

    func testInvalidTimestampsFailClosed() throws {
        var session = SpeakSession()
        XCTAssertFalse(session.beginSession(consent: true, now: Date(timeIntervalSince1970: .nan)))
        session = active(.bluetooth)
        XCTAssertNil(session.beginScan(now: Date(timeIntervalSince1970: .infinity)))
        let token = try XCTUnwrap(session.beginScan(now: start))
        XCTAssertFalse(session.receiveDiscovery(observation(), token: token, now: Date(timeIntervalSince1970: .nan)))
        session.tick(now: Date(timeIntervalSince1970: .nan))
        XCTAssertFalse(session.isOn)
        XCTAssertNil(session.activeToken)
    }

    func testMetadataExportOmitsTextNamesIdentifiersAndAdvertisedServices() throws {
        var session = try candidateSession()
        let id = try XCTUnwrap(session.candidate?.id)
        XCTAssertTrue(session.confirmCandidate(id: id, userText: "Private confirmed wording", now: start.addingTimeInterval(2)))
        let data = try XCTUnwrap(session.metadataJSON(now: start.addingTimeInterval(3)))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(json["workspace"] as? String, "SpeakResearch")
        XCTAssertEqual(json["source"] as? String, "demo")
        XCTAssertEqual(json["recordKind"] as? String, "unsigned-local-metadata")
        XCTAssertEqual(json["speechAuthorized"] as? Bool, false)
        let text = String(decoding: data, as: UTF8.self)
        for excluded in ["water", "Private confirmed wording", "User-selected sensor", peripheralID.uuidString, "180D"] {
            XCTAssertFalse(text.contains(excluded))
        }
    }

    func testDeleteLocalDataIsAlwaysAvailableAndClearsEverythingExceptRadioState() throws {
        var session = try candidateSession()
        let token = try XCTUnwrap(session.activeToken)
        let oldSession = session.sessionID
        session.setVolume(0.9)
        session.configureProfile(BLEProfile(serviceUUID: "180D", notifyCharacteristicUUID: "2A37"))
        session.deleteLocalData()
        XCTAssertEqual(session.phase, .off)
        XCTAssertFalse(session.hasConsent)
        XCTAssertNil(session.candidate)
        XCTAssertNil(session.confirmedText)
        XCTAssertNil(session.profile)
        XCTAssertNil(session.selectedPeripheralID)
        XCTAssertNil(session.connectedPeripheralID)
        XCTAssertTrue(session.discoveries.isEmpty)
        XCTAssertEqual(session.volume, 0.5)
        XCTAssertNotEqual(session.sessionID, oldSession)
        XCTAssertFalse(session.receiveDemoSample(.hello, token: token, now: start))
        session.revokeConsent()
        session.stop()
        session.deleteLocalData()
        XCTAssertEqual(session.phase, .off)
    }

    func testProfileValidationNormalizesOnlyValidUserSuppliedUUIDsAndDoesNotAuthorize() throws {
        XCTAssertEqual(BLEProfile(serviceUUID: " 180d ", notifyCharacteristicUUID: "2a37")?.serviceUUID, "180D")
        XCTAssertNotNil(BLEProfile(serviceUUID: "12345678", notifyCharacteristicUUID: "0000180D-0000-1000-8000-00805F9B34FB"))
        for invalid in ["", "heart rate", "GGGG", "123", "12345", "0000180D00001000800000805F9B34FB", "../180D", String(repeating: "A", count: 500)] {
            XCTAssertNil(BLEProfile(serviceUUID: invalid, notifyCharacteristicUUID: "2A37"))
            XCTAssertNil(BLEProfile(serviceUUID: "180D", notifyCharacteristicUUID: invalid))
        }
        var session = try selectedSession()
        let token = try XCTUnwrap(session.beginConnection(now: start))
        session.configureProfile(BLEProfile(serviceUUID: "180D", notifyCharacteristicUUID: "2A37"))
        XCTAssertFalse(session.receiveConnected(token: token, now: start))
        XCTAssertEqual(session.requestLive(.subscribe), .denied(.trustedAuthorityAndDecoderUnavailable))
        XCTAssertEqual(session.requestLive(.speech), .denied(.trustedAuthorityAndDecoderUnavailable))
    }

    func testObservationBoundsDoNotInferIdentityFromRSSI() {
        let value = PeripheralObservation(id: peripheralID, name: String(repeating: "n", count: 500), rssi: 127,
            advertisedServiceUUIDs: ["180d", "invalid", "180D"], isConnectable: true, lastSeen: start)
        XCTAssertEqual(value.name?.count, PeripheralObservation.maximumNameLength)
        XCTAssertNil(value.rssi)
        XCTAssertEqual(value.advertisedServiceUUIDs, ["180D"])
        XCTAssertEqual(value.id, peripheralID)
    }

    func testBackwardClockJumpAfterAValidTickInvalidatesCandidate() throws {
        var session = try candidateSession()
        let id = try XCTUnwrap(session.candidate?.id)
        session.tick(now: start.addingTimeInterval(20))
        XCTAssertNotNil(session.candidate)
        session.tick(now: start.addingTimeInterval(5))
        XCTAssertFalse(session.isOn, "A clock rollback must not extend the confirmation window.")
        XCTAssertEqual(session.lastStopReason, .invalidTime)
        XCTAssertNil(session.candidate)
        XCTAssertFalse(session.confirmCandidate(id: id, userText: "late", now: start.addingTimeInterval(6)))
    }

    func testMonotonicExpiryRequiresExactCandidateAndTokenThenClearsConfirmation() throws {
        var session = try candidateSession()
        let candidate = try XCTUnwrap(session.candidate)
        let token = try XCTUnwrap(session.activeToken)
        XCTAssertTrue(session.confirmCandidate(id: candidate.id, userText: "Water please", now: start.addingTimeInterval(2)))
        XCTAssertFalse(session.expireCandidate(id: UUID(), token: token))
        let wrongSource = OperationToken(sessionID: token.sessionID, epoch: token.epoch, source: .bluetooth, peripheralID: nil)
        XCTAssertFalse(session.expireCandidate(id: candidate.id, token: wrongSource))
        XCTAssertNotNil(session.confirmedText)
        XCTAssertTrue(session.expireCandidate(id: candidate.id, token: token))
        XCTAssertEqual(session.phase, .ready)
        XCTAssertNil(session.candidate)
        XCTAssertNil(session.confirmedText)
        XCTAssertNil(session.activeToken)
    }

    func testStaleMonotonicExpiryCannotClearNewReplayOrNewSession() throws {
        var session = try candidateSession()
        let oldCandidate = try XCTUnwrap(session.candidate)
        let oldToken = try XCTUnwrap(session.activeToken)
        let nextToken = try XCTUnwrap(session.beginDemoReplay(now: start.addingTimeInterval(2)))
        XCTAssertTrue(session.receiveDemoSample(.hello, token: nextToken, now: start.addingTimeInterval(3)))
        let nextCandidate = try XCTUnwrap(session.candidate)
        XCTAssertFalse(session.expireCandidate(id: oldCandidate.id, token: oldToken))
        XCTAssertEqual(session.candidate, nextCandidate)
        session.stop()
        XCTAssertTrue(session.beginSession(consent: true, now: start.addingTimeInterval(4)))
        let freshToken = try XCTUnwrap(session.beginDemoReplay(now: start.addingTimeInterval(4)))
        XCTAssertTrue(session.receiveDemoSample(.pause, token: freshToken, now: start.addingTimeInterval(5)))
        let freshCandidate = try XCTUnwrap(session.candidate)
        XCTAssertFalse(session.expireCandidate(id: nextCandidate.id, token: nextToken))
        XCTAssertEqual(session.candidate, freshCandidate)
        XCTAssertTrue(session.isOn)
    }

    func testConfirmationLeaseRejectsOverdueActionBeforeCleanupRuns() throws {
        let session = try candidateSession()
        let candidate = try XCTUnwrap(session.candidate)
        let token = try XCTUnwrap(session.activeToken)
        let lease = try XCTUnwrap(CandidateConfirmationLease(candidateID: candidate.id, token: token, startedAtUptime: 1_000))
        XCTAssertTrue(lease.allowsConfirmation(of: candidate, activeToken: token, nowUptime: 1_029.999))
        XCTAssertFalse(lease.allowsConfirmation(of: candidate, activeToken: token, nowUptime: 1_030))
        XCTAssertFalse(lease.allowsConfirmation(of: candidate, activeToken: token, nowUptime: 1_040))
        XCTAssertEqual(session.phase, .awaitingConfirmation, "The action must be denied even before queued cleanup changes model state.")
        XCTAssertNotNil(session.candidate)
    }

    func testConfirmationLeaseRejectsReplacementCandidateAndStaleToken() throws {
        var session = try candidateSession()
        let original = try XCTUnwrap(session.candidate)
        let originalToken = try XCTUnwrap(session.activeToken)
        let lease = try XCTUnwrap(CandidateConfirmationLease(candidateID: original.id, token: originalToken, startedAtUptime: 100))
        let replacementToken = try XCTUnwrap(session.beginDemoReplay(now: start.addingTimeInterval(2)))
        XCTAssertTrue(session.receiveDemoSample(.hello, token: replacementToken, now: start.addingTimeInterval(3)))
        let replacement = try XCTUnwrap(session.candidate)
        XCTAssertFalse(lease.allowsConfirmation(of: replacement, activeToken: replacementToken, nowUptime: 101))
        XCTAssertFalse(lease.allowsConfirmation(of: original, activeToken: replacementToken, nowUptime: 101))
        XCTAssertFalse(lease.allowsConfirmation(of: replacement, activeToken: originalToken, nowUptime: 101))
        XCTAssertFalse(session.expireCandidate(id: lease.candidateID, token: lease.token))
        XCTAssertEqual(session.candidate, replacement)
    }

    func testConfirmationLeaseRejectsInvalidMonotonicInputsAndNonDemoTokens() throws {
        let session = try candidateSession()
        let candidate = try XCTUnwrap(session.candidate)
        let token = try XCTUnwrap(session.activeToken)
        for value in [Double.nan, .infinity, -.infinity, -1, .greatestFiniteMagnitude] {
            XCTAssertNil(CandidateConfirmationLease(candidateID: candidate.id, token: token, startedAtUptime: value))
        }
        let lease = try XCTUnwrap(CandidateConfirmationLease(candidateID: candidate.id, token: token, startedAtUptime: 100))
        for value in [Double.nan, .infinity, -.infinity, 99] {
            XCTAssertFalse(lease.allowsConfirmation(of: candidate, activeToken: token, nowUptime: value))
        }
        let bluetoothToken = OperationToken(sessionID: token.sessionID, epoch: token.epoch, source: .bluetooth, peripheralID: UUID())
        XCTAssertNil(CandidateConfirmationLease(candidateID: candidate.id, token: bluetoothToken, startedAtUptime: 100))
    }
}
