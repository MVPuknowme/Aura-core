import Foundation

/// Only the optional participant UUID is persistent. Connection state belongs to SpeakSession.
struct ParticipantCodeStore {
    private var directory: URL {
        URL.applicationSupportDirectory.appending(path: "SpeakParticipant", directoryHint: .isDirectory)
    }

    private var file: URL { directory.appending(path: "participant-code") }

    func read() throws -> UUID? {
        do {
            let data = try Data(contentsOf: file)
            guard let value = String(data: data, encoding: .utf8), let code = UUID(uuidString: value) else {
                throw CocoaError(.fileReadCorruptFile)
            }
            return code
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
            return nil
        }
    }

    func enroll() throws -> UUID {
        if let existing = try read() { return existing }
        var folder = directory
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                attributes: [.protectionKey: FileProtectionType.complete])
        var attributes = URLResourceValues()
        attributes.isExcludedFromBackup = true
        try folder.setResourceValues(attributes)
        let code = UUID()
        try Data(code.uuidString.utf8).write(to: file, options: [.completeFileProtection, .atomic])
        return code
    }

    func remove() throws {
        do {
            try FileManager.default.removeItem(at: file)
        } catch let error as CocoaError where error.code == .fileNoSuchFile || error.code == .fileReadNoSuchFile {
            return
        }
    }
}
