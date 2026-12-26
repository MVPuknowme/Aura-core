import XCTest
@testable import SpeakResearchCore

final class DashboardMeterTests: XCTestCase {
    func testRadioUsesDefinedReferenceLevelsAndRejectsMissingValues() {
        XCTAssertEqual(DashboardMeter.radioLevel(rssi: -127), 0)
        XCTAssertEqual(DashboardMeter.radioLevel(rssi: -70), 0.5)
        XCTAssertEqual(DashboardMeter.radioLevel(rssi: -40), 1)
        XCTAssertEqual(DashboardMeter.radioLevel(rssi: 20), 1)
        for invalid: Int? in [nil, -128, 21, 127] {
            XCTAssertNil(DashboardMeter.radioLevel(rssi: invalid))
        }
    }

    func testGainActsOnlyOnTheDisplayRange() {
        XCTAssertEqual(DashboardMeter.displayLevel(input: 0.25, gain: 2), 0.5)
        XCTAssertEqual(DashboardMeter.displayLevel(input: 0.5, gain: 4), 1)
        XCTAssertEqual(DashboardMeter.displayLevel(input: -1, gain: 2), 0)
        XCTAssertEqual(DashboardMeter.displayLevel(input: .nan, gain: 1), 0)
        XCTAssertEqual(DashboardMeter.displayLevel(input: 0.5, gain: .infinity), 0)
    }

    func testDemoIsRepeatableAndRunsWithoutLiveInput() {
        XCTAssertEqual(DashboardMeter.demoLevel(elapsed: 0), 0.4, accuracy: 0.0001)
        XCTAssertEqual(DashboardMeter.demoLevel(elapsed: 2), 0.65, accuracy: 0.0001)
        XCTAssertEqual(DashboardMeter.demoLevel(elapsed: 10), DashboardMeter.demoLevel(elapsed: 2))
        XCTAssertEqual(DashboardMeter.demoLevel(elapsed: .nan), 0)
    }
}
