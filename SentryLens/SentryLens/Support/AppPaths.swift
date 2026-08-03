import Foundation

/// Single source of truth for where the app keeps its data.
///
/// Both `EventStore` (main actor) and the capture pipeline (capture queue) need
/// these locations, so they live here rather than behind an actor boundary.
enum AppPaths {
    static let root: URL = {
        let base = (try? FileManager.default.url(
            for: .applicationSupportDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: true
        )) ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("SentryLens", isDirectory: true)
    }()

    static let mediaDirectory: URL = root.appendingPathComponent("Media", isDirectory: true)
    static let index: URL = root.appendingPathComponent("events.json")

    static func media(_ filename: String) -> URL {
        mediaDirectory.appendingPathComponent(filename)
    }

    /// Creates the directories and marks them as not-for-backup — event footage
    /// is bulky and replaceable, and it should not sync off the device.
    static func prepare() {
        try? FileManager.default.createDirectory(at: mediaDirectory, withIntermediateDirectories: true)
        var mutable = root
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? mutable.setResourceValues(values)
    }
}
