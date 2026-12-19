import Foundation
import XCTest
@testable import SKYGRIDLinkCore

final class LinkReportTests: XCTestCase {
    private let key = String(repeating: "ab", count: 32) // Synthetic, process-local test key.
    private let host = "pilot.example.org"

    func testBuildRequiresAnExplicitHostAndASeparateKey() {
        for value in ["", "example", "https://x.example", "a..example", "x.example/path",
                      "x.example:8080", "-x.example", "x.example@other.com", "x.example?",
                      "x.example#frag", "x.example.", "127.0.0.1", "$(SKYGRID_BLE_HOST)"] {
            XCTAssertNil(LinkReport(host: value, secret: key))
        }
        for value in ["", key.uppercased(), key + "\n", String(key.dropLast()), key + "0"] {
            XCTAssertNil(LinkReport(host: host, secret: value))
        }
    }

    func testOnlyLinkStatusAndConsentLeaveThePhone() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000.125)
        let report = try XCTUnwrap(LinkReport(host: host, secret: key, now: now))
        let another = try XCTUnwrap(LinkReport(host: host, secret: key, now: now))
        XCTAssertNotEqual(another.receiptID, report.receiptID)
        let post = report.request
        XCTAssertEqual(post.url?.absoluteString, "https://pilot.example.org/api/agent/signals")
        XCTAssertEqual(post.httpMethod, "POST")
        XCTAssertFalse(post.httpShouldHandleCookies)
        XCTAssertEqual(post.value(forHTTPHeaderField: "X-Skygrid-Timestamp"), "1800000000125")
        let body = try XCTUnwrap(post.httpBody)
        let fields = try JSONDecoder().decode([String: String].self, from: body)
        XCTAssertEqual(fields, [
            "mode": "ios_ble", "status": "OK", "source": "skygrid-network-integrity",
            "type": "network.integrity.v1", "receiptId": report.receiptID,
            "policyDigest": LinkReport.policy, "at": "2027-01-15T08:00:00.125Z",
            "consentFrom": "2027-01-15T08:00:00.125Z", "consentUntil": "2027-01-15T08:00:30.125Z"
        ])
        XCTAssertFalse(String(decoding: body, as: UTF8.self).contains(key))
        XCTAssertFalse((post.allHTTPHeaderFields ?? [:]).values.contains(key))
    }

    // Exercise the actual repository handler over IPv4 loopback. The synthetic
    // fixture passes over stdin. There is no outbound connection or real key.
    func testSwiftRequestAndNodeReceiptInteroperate() throws {
        let now = Date()
        let report = try XCTUnwrap(LinkReport(host: host, secret: key, now: now))
        let request = report.request
        let envelope = try JSONSerialization.data(withJSONObject: [
            "headers": request.allHTTPHeaderFields ?? [:],
            "body": String(decoding: try XCTUnwrap(request.httpBody), as: UTF8.self),
            "path": try XCTUnwrap(request.url?.path), "secret": key
        ])
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Interop/receiver.mjs")
        process.arguments = ["node", fixture.path]
        let input = Pipe(), output = Pipe()
        process.standardInput = input
        process.standardOutput = output
        try process.run()
        input.fileHandleForWriting.write(envelope)
        try input.fileHandleForWriting.close()
        let reply = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        XCTAssertEqual(process.terminationStatus, 0)
        let marker = "fail-closed-v1"
        XCTAssertTrue(report.confirms(reply, status: 202, security: marker))
        XCTAssertFalse(report.confirms(reply, status: 200, security: marker))
        XCTAssertFalse(report.confirms(reply, status: 202, security: nil))
        XCTAssertFalse(report.confirms(reply, status: 202, security: marker, now: now.addingTimeInterval(31)))
        let another = try XCTUnwrap(LinkReport(host: host, secret: key))
        XCTAssertFalse(another.confirms(reply, status: 202, security: marker))
        let original = String(decoding: reply, as: UTF8.self)
        for invalid in [
            original.replacingOccurrences(of: "OBSERVE", with: "OB SERVE"),
            original.replacingOccurrences(of: "false", with: "true"),
            original.replacingOccurrences(of: "true", with: "tru e"),
            original.replacingOccurrences(of: "{", with: "{\"stored\":false,"),
            original.replacingOccurrences(of: "\"mac\": \"", with: "\"mac\": \"0"),
            original + String(repeating: " ", count: 2049)
        ] {
            XCTAssertFalse(report.confirms(Data(invalid.utf8), status: 202, security: marker))
        }
    }
}
