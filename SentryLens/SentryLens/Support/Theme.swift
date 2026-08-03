import SwiftUI

/// Colours and formatters shared across the UI.
///
/// The palette is deliberately dark and low-chroma: this app spends most of its
/// life as a lit screen in a dim room, and a bright UI would both distract and
/// waste battery. Accent colours carry status, never decoration.
enum Theme {
    static let background = Color(red: 0.05, green: 0.06, blue: 0.08)
    static let surface = Color(red: 0.10, green: 0.11, blue: 0.14)
    static let surfaceRaised = Color(red: 0.15, green: 0.16, blue: 0.20)

    /// Armed and watching.
    static let armed = Color(red: 0.20, green: 0.80, blue: 0.55)
    /// Counting down to armed.
    static let arming = Color(red: 0.98, green: 0.72, blue: 0.20)
    /// Recording an event right now.
    static let recording = Color(red: 0.95, green: 0.30, blue: 0.32)
    /// Idle.
    static let idle = Color(red: 0.55, green: 0.58, blue: 0.65)

    static func color(for kind: DetectionKind) -> Color {
        switch kind {
        case .person: return recording
        case .face: return Color(red: 0.98, green: 0.55, blue: 0.25)
        case .animal: return Color(red: 0.55, green: 0.65, blue: 0.98)
        case .motion: return arming
        }
    }
}

extension TimeInterval {
    /// "8s", "1m 12s" — compact enough for a list row.
    var eventDurationText: String {
        let total = Int(rounded())
        guard total >= 60 else { return "\(max(total, 1))s" }
        return "\(total / 60)m \(total % 60)s"
    }
}

extension Int64 {
    var byteSizeText: String {
        ByteCountFormatter.string(fromByteCount: self, countStyle: .file)
    }
}
