import Foundation

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

enum SKYGRIDClient {
    static let host = Bundle.main.object(forInfoDictionaryKey: "SKYGRIDBLEHost") as? String ?? ""

    static func send(_ report: LinkReport) async throws -> String? {
        try Task.checkCancellation()
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForResource = 5
        config.waitsForConnectivity = false
        let session = URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let (stream, response) = try await session.bytes(for: report.request)
        guard let http = response as? HTTPURLResponse, http.url == report.request.url,
              http.statusCode == 202, http.mimeType == "application/json" else { return nil }
        var bytes = Data()
        for try await byte in stream {
            try Task.checkCancellation()
            guard bytes.count < 2048 else { return nil }
            bytes.append(byte)
        }
        let security = http.value(forHTTPHeaderField: "X-Skygrid-Security")
        return report.confirms(bytes, status: http.statusCode, security: security) ? report.receiptID : nil
    }
}
