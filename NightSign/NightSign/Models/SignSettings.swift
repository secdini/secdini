import Foundation
import Combine

/// App-level preferences: the look the composer opens with, plus the couple of
/// switches that are not part of a message's own style.
struct SignSettings: Codable, Equatable, Sendable {
    /// Whatever was used last, so the app opens where it was left.
    var style = SignStyle()
    /// Push the panel to full brightness while a sign is on screen.
    var boostBrightness = true
    /// The last message typed, restored on launch.
    var lastText = ""
}

/// Observable wrapper that persists settings to `UserDefaults` on every change.
@MainActor
final class SettingsStore: ObservableObject {
    private static let defaultsKey = "com.secdini.nightsign.settings"
    private static let noticeKey = "com.secdini.nightsign.noticeAcknowledged"

    @Published var settings: SignSettings {
        didSet { persist() }
    }

    /// Set once the user has read and accepted the safety notice.
    @Published var noticeAcknowledged: Bool {
        didSet { UserDefaults.standard.set(noticeAcknowledged, forKey: Self.noticeKey) }
    }

    init() {
        let defaults = UserDefaults.standard
        if let data = defaults.data(forKey: Self.defaultsKey),
           let decoded = try? JSONDecoder().decode(SignSettings.self, from: data) {
            settings = decoded
        } else {
            settings = SignSettings()
        }
        noticeAcknowledged = defaults.bool(forKey: Self.noticeKey)
    }

    private func persist() {
        guard let data = try? JSONEncoder().encode(settings) else { return }
        UserDefaults.standard.set(data, forKey: Self.defaultsKey)
    }
}
