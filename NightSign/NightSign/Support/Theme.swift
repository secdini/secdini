import SwiftUI

/// Colours for the composer UI — deliberately dark, because it is used in a
/// dark room and every stray lumen is one more thing between the user and the
/// message they are trying to type.
///
/// Nothing here touches the sign itself; that is entirely `SignPalette`.
enum Theme {
    static let background = Color(red: 0.04, green: 0.04, blue: 0.06)
    static let surface = Color(red: 0.10, green: 0.10, blue: 0.13)
    static let surfaceRaised = Color(red: 0.16, green: 0.16, blue: 0.20)
    static let accent = Color(red: 1.00, green: 0.29, blue: 0.62)
    static let warning = Color(red: 0.98, green: 0.72, blue: 0.20)
}

extension Date {
    /// "just now", "12m ago" — enough for a recents list, no more.
    var shortRelativeText: String {
        let seconds = Date().timeIntervalSince(self)
        guard seconds >= 60 else { return "just now" }
        let formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .abbreviated
        return formatter.localizedString(for: self, relativeTo: Date())
    }
}
