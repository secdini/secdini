import Foundation

/// A message the user has shown at least once, kept so it can be brought back
/// without retyping it in the dark.
struct SignMessage: Codable, Equatable, Identifiable, Sendable {
    var id: UUID = UUID()
    var text: String
    var style: SignStyle
    var createdAt: Date = Date()
    var lastShownAt: Date = Date()

    /// Single-line form for the recents list.
    var preview: String {
        text
            .replacingOccurrences(of: "\n", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
