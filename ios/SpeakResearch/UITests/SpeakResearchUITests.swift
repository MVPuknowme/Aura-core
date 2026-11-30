import XCTest

final class SpeakResearchUITests: XCTestCase {
    func testStartsOffAndStopRevokeDeleteRemainAvailable() {
        let app = XCUIApplication()
        app.launch()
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
        app.launch()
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

    private func scrollTo(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<8 where !element.isHittable { app.swipeUp() }
        XCTAssertTrue(element.isHittable)
    }
}
