import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

private extension Sequence where Element == UInt8 {
    var hex: String { map { String(format: "%02x", $0) }.joined() }
}

/// A single advisory observation. No device object, name, UUID, service list,
/// location or radio measurement is accepted by this interface.
struct LinkReport {
    // SHA-256 of bridge/skygrid-emergency-onramp.pnpk with LF line endings.
    // Review policy changes before updating the pin. Drift fails closed.
    static let policy = "b133684a507be56caa4008f123e23cde455a4f83362c82b16cba0ee628f96329"

    let request: URLRequest
    let receiptID: String
    private let expectedReply: Data
    private let expires: Date

    static func endpoint(host: String) -> URL? {
        // The build supplies only a DNS hostname. No URL, path, port or userinfo.
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        guard host.utf8.count <= 253, labels.count >= 2,
              labels.allSatisfy({ label in
                  (1...63).contains(label.utf8.count) && label.first != "-" && label.last != "-" &&
                  label.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }
              }), labels.last?.first?.isLetter == true else { return nil }
        return URL(string: "https://\(host)/api/agent/signals")
    }

    static func validKey(_ value: String) -> Bool {
        value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    init?(host: String, secret: String, now: Date = Date()) {
        guard let url = Self.endpoint(host: host), Self.validKey(secret) else { return nil }
        let key = SymmetricKey(data: Data(secret.utf8))
        func sign(_ message: String) -> String {
            HMAC<SHA256>.authenticationCode(for: Data(message.utf8), using: key).hex
        }
        let stamp = Int64(now.timeIntervalSince1970 * 1000)
        let start = Date(timeIntervalSince1970: Double(stamp) / 1000)
        let end = start.addingTimeInterval(30)
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let at = iso.string(from: start)
        let nonce = UUID().uuidString.lowercased()
        let id = SHA256.hash(data: Data("ios_ble.\(nonce).\(stamp)".utf8)).hex
        let body = [
            "source": "skygrid-network-integrity", "type": "network.integrity.v1",
            "mode": "ios_ble", "status": "OK", "at": at,
            "consentFrom": at, "consentUntil": iso.string(from: end),
            "policyDigest": Self.policy, "receiptId": id
        ]
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        guard let raw = try? encoder.encode(body) else { return nil }
        let signature = sign("\(stamp).\(nonce)." + String(decoding: raw, as: UTF8.self))
        var post = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
        post.httpMethod = "POST"
        post.httpBody = raw
        post.httpShouldHandleCookies = false
        post.setValue("application/json", forHTTPHeaderField: "Content-Type")
        post.setValue(String(stamp), forHTTPHeaderField: "X-Skygrid-Timestamp")
        post.setValue(nonce, forHTTPHeaderField: "X-Skygrid-Nonce")
        post.setValue(signature, forHTTPHeaderField: "X-Skygrid-Signature")

        // Match the receiver's ordered MAC input exactly. Every value here is
        // a fixed literal or locally computed hex. Never trust response fields.
        let hash = SHA256.hash(data: raw).hex
        let fields = [
            "\"accepted\":true", "\"advisoryOnly\":true", "\"execution\":false",
            "\"stored\":false", "\"decision\":\"OBSERVE\"", "\"receiptId\":\"\(id)\"",
            "\"payloadSha256\":\"\(hash)\""
        ]
        let unsigned = "{" + fields.joined(separator: ",") + "}"
        let mac = sign("network-integrity.ack.\(nonce)." + unsigned)
        let signed = fields + ["\"mac\":\"\(mac)\""]
        expectedReply = Data(("{" + signed.joined(separator: ",") + "}").utf8)
        request = post
        receiptID = id
        expires = end
    }

    func confirms(_ body: Data, status: Int, security: String?, now: Date = Date()) -> Bool {
        guard status == 202, security == "fail-closed-v1", body.count <= 2048,
              now < expires, now >= expires.addingTimeInterval(-30),
              (try? JSONSerialization.jsonObject(with: body)) != nil else { return false }
        // Node formats replies with indentation. Ignore only JSON whitespace
        // outside strings, preserving extra keys, duplicate keys and all values.
        // The expected reply contains no escapes, so reject them outright.
        var quoted = false
        var compact = Data()
        for byte in body {
            if byte == 92 { return false }
            if byte == 34 { quoted.toggle() }
            if quoted || ![9, 10, 13, 32].contains(byte) { compact.append(byte) }
        }
        return compact == expectedReply
    }
}
