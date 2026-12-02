import XCTest

final class SpeakResearchUITests: XCTestCase {
    func testDashboardStartsSilentAndRequiresAnInputForTheTone() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let power = app.switches["dash-power"]
        let tone = app.buttons["dash-tone"]
        XCTAssertTrue(power.waitForExistence(timeout: 8))
        XCTAssertEqual(power.value as? String, "0")
        XCTAssertFalse(tone.isEnabled)
        power.tap()
        XCTAssertTrue(tone.isEnabled)
        let gain = app.sliders["dash-gain"]
        gain.adjust(toNormalizedSliderPosition: 0.75)
        XCTAssertTrue(tone.isEnabled)
        tone.tap()
        power.tap()
        XCTAssertFalse(tone.isEnabled)
        app.segmentedControls["dash-source"].buttons["Bluetooth"].tap()
        power.tap()
        XCTAssertFalse(tone.isEnabled)
        XCTAssertTrue(app.staticTexts["dash-level"].exists)
        app.terminate()
        app.launch()
        XCTAssertEqual(power.value as? String, "0")
        XCTAssertFalse(tone.isEnabled)
    }

    private func launchControls(_ app: XCUIApplication) {
        app.launch()
        let details = app.buttons["dash-details"]
        XCTAssertTrue(details.waitForExistence(timeout: 8))
        details.tap()
    }

    func testStartsOffAndStopRevokeDeleteRemainAvailable() {
        let app = XCUIApplication()
        launchControls(app)
        let power = app.staticTexts["session-power"]
        XCTAssertTrue(power.waitForExistence(timeout: 3))
        XCTAssertEqual(power.label, "Speak status: OFF")
        XCTAssertFalse(app.buttons["begin-session"].isEnabled)
        for identifier in ["stop-session", "revoke-consent", "delete-local-data"] {
            let button = app.buttons[identifier]
            XCTAssertTrue(button.isEnabled)
            button.tap()
            XCTAssertEqual(power.label, "Speak status: OFF")
        }
    }

    func testSyntheticReplayRequiresConfirmationAndStopClearsIt() {
        let app = XCUIApplication()
        launchControls(app)
        let consent = app.switches["local-consent"]
        scrollTo(consent, in: app)
        consent.tap()
        let begin = app.buttons["begin-session"]
        scrollTo(begin, in: app)
        XCTAssertTrue(begin.isEnabled)
        begin.tap()
        let replay = app.buttons["replay-sample"]
        scrollTo(replay, in: app)
        replay.tap()
        let confirm = app.buttons["confirm-candidate"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 3))
        scrollTo(confirm, in: app)
        XCTAssertFalse(app.staticTexts["confirmed-text"].exists)
        confirm.tap()
        XCTAssertTrue(app.staticTexts["confirmed-text"].waitForExistence(timeout: 2))
        app.buttons["stop-session"].tap()
        XCTAssertFalse(app.staticTexts["confirmed-text"].exists)
        XCTAssertFalse(app.buttons["confirm-candidate"].exists)
        let disabledSpeech = app.buttons["live-speech-disabled"]
        scrollTo(disabledSpeech, in: app)
        XCTAssertFalse(disabledSpeech.isEnabled)
        XCTAssertTrue(app.buttons["stop-session"].isEnabled)
        XCTAssertTrue(app.buttons["revoke-consent"].isEnabled)
    }

    func testOptionalParticipantCodeSurvivesRelaunchUnlinkedAndCanBeForgottenOrDeleted() {
        continueAfterFailure = false
        let app = XCUIApplication()
        launchControls(app)
        app.buttons["delete-local-data"].tap()

        func openBluetoothControls() {
            let picker = app.segmentedControls["source-picker"]
            let bluetooth = picker.buttons["Bluetooth inventory"]
            XCTAssertTrue(picker.waitForExistence(timeout: 10))
            // Keep both segments above the persistent bottom controls before tapping.
            let window = app.windows.firstMatch
            let scroll = app.scrollViews.firstMatch
            for _ in 0..<6 {
                let frame = picker.frame
                if frame.minY >= window.frame.minY + 100 && frame.maxY <= window.frame.maxY - 170 { break }
                let up = frame.midY > window.frame.midY
                let from = scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: up ? 0.64 : 0.34))
                let to = scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: up ? 0.34 : 0.64))
                from.press(forDuration: 0.10, thenDragTo: to)
            }
            bluetooth.tap()
            XCTAssertTrue(app.buttons["prepare-bluetooth"].waitForExistence(timeout: 8), "Bluetooth workspace must be visible")
            XCTAssertFalse(app.buttons["confirm-participant"].exists)
        }

        func enroll() -> String {
            let create = app.buttons["create-participant"]
            XCTAssertTrue(create.waitForExistence(timeout: 3))
            scrollTo(create, in: app)
            create.tap()
            let code = app.staticTexts["participant-code"]
            XCTAssertTrue(code.waitForExistence(timeout: 3))
            XCTAssertNotNil(UUID(uuidString: code.label))
            XCTAssertEqual(app.staticTexts["participant-link-status"].label, "No participant linked")
            return code.label
        }

        openBluetoothControls()
        let first = enroll()
        app.terminate()
        launchControls(app)
        openBluetoothControls()
        let saved = app.staticTexts["participant-code"]
        XCTAssertTrue(saved.waitForExistence(timeout: 3))
        XCTAssertEqual(saved.label, first)
        XCTAssertEqual(app.staticTexts["participant-link-status"].label, "No participant linked")

        let forget = app.buttons["forget-participant"]
        scrollTo(forget, in: app)
        forget.tap()
        XCTAssertTrue(app.buttons["create-participant"].waitForExistence(timeout: 5))
        app.terminate()
        launchControls(app)
        openBluetoothControls()
        XCTAssertNotEqual(enroll(), first)

        app.buttons["delete-local-data"].tap()
        app.terminate()
        launchControls(app)
        openBluetoothControls()
        XCTAssertTrue(app.buttons["create-participant"].waitForExistence(timeout: 3))
        XCTAssertFalse(app.staticTexts["participant-code"].exists)
    }

    private func scrollTo(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<8 where !element.isHittable { app.swipeUp() }
        XCTAssertTrue(element.isHittable)
    }
}
