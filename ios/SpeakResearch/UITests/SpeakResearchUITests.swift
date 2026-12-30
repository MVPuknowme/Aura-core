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

        app.buttons["dash-done"].tap()

        // Select the source on the launch dashboard before opening its device controls.
        func openBluetoothControls() {
            let bluetooth = app.segmentedControls["dash-source"].buttons["Bluetooth"]
            XCTAssertTrue(bluetooth.waitForExistence(timeout: 8))
            bluetooth.tap()
            XCTAssertTrue(bluetooth.isSelected)
            app.buttons["dash-details"].tap()
            let selectedSource = app.segmentedControls["source-picker"].buttons["Bluetooth inventory"]
            XCTAssertTrue(selectedSource.waitForExistence(timeout: 8))
            XCTAssertTrue(selectedSource.isSelected)
            XCTAssertFalse(app.buttons["confirm-participant"].exists)
        }

        func enroll() -> String {
            let create = app.buttons["create-participant"]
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
        app.launch()
        openBluetoothControls()
        let saved = app.staticTexts["participant-code"]
        scrollTo(saved, in: app)
        XCTAssertEqual(saved.label, first)
        XCTAssertEqual(app.staticTexts["participant-link-status"].label, "No participant linked")

        let forget = app.buttons["forget-participant"]
        scrollTo(forget, in: app)
        forget.tap()
        XCTAssertTrue(app.buttons["create-participant"].waitForExistence(timeout: 5))
        app.terminate()
        app.launch()
        openBluetoothControls()
        XCTAssertNotEqual(enroll(), first)

        app.buttons["delete-local-data"].tap()
        app.terminate()
        app.launch()
        openBluetoothControls()
        scrollTo(app.buttons["create-participant"], in: app)
        XCTAssertFalse(app.staticTexts["participant-code"].exists)
    }

    private func scrollTo(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<8 where !element.isHittable { app.swipeUp() }
        XCTAssertTrue(element.isHittable)
    }
}
