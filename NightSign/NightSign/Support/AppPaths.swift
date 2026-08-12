import Foundation

/// Single source of truth for where the app keeps its data.
enum AppPaths {
    static let root: URL = {
        let base = (try? FileManager.default.url(
            for: .applicationSupportDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: true
        )) ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("NightSign", isDirectory: true)
    }()

    static let messages: URL = root.appendingPathComponent("messages.json")

    /// Saved messages are small and are the user's own words, so unlike bulky
    /// generated media they are left in the backup set.
    static func prepare() {
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }
}
