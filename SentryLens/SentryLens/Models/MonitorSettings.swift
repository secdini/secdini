import Foundation
import Combine

/// Plain-value configuration for the detection pipeline.
///
/// This is a value type on purpose: the frame-processing queue keeps its own
/// immutable snapshot so it never reads state that the UI is mutating.
struct MonitorSettings: Codable, Equatable, Sendable {
    // MARK: What to look for

    var detectPeople: Bool = true
    var detectFaces: Bool = false
    var detectAnimals: Bool = true
    /// Fire on raw frame-difference motion even when no subject is recognised.
    var detectMotion: Bool = true
    /// Low-frequency scene classification that tags events with labels.
    var classifyScene: Bool = true

    // MARK: Thresholds

    /// 0 = only large, obvious changes. 1 = hair-trigger.
    var motionSensitivity: Double = 0.55
    /// Minimum Vision confidence before a subject counts.
    var minimumConfidence: Double = 0.4
    /// An event stays open until this many seconds pass with nothing detected.
    var eventCooldown: TimeInterval = 4

    // MARK: Recording

    var recordClips: Bool = true
    var recordAudio: Bool = false
    /// Seconds of already-buffered video prepended to each clip.
    var prerollDuration: TimeInterval = 3
    /// Hard cap so one long event cannot fill the disk.
    var maxClipDuration: TimeInterval = 60

    // MARK: Alerts and housekeeping

    var notificationsEnabled: Bool = true
    var alertSoundEnabled: Bool = true
    /// Events older than this are purged on launch. 0 disables purging.
    var retentionDays: Int = 14

    // MARK: Camera

    var useFrontCamera: Bool = false
    /// Seconds between tapping "Arm" and the pipeline going live.
    var armDelay: TimeInterval = 10
    /// Dim the preview to save the panel while still showing status.
    var dimPreviewWhenArmed: Bool = false

    /// Maps the 0...1 sensitivity slider onto a fraction-of-frame-changed threshold.
    var motionThreshold: Float {
        let clamped = min(max(motionSensitivity, 0), 1)
        return Float(0.002 + (1 - clamped) * 0.048)
    }

    var enabledKinds: Set<DetectionKind> {
        var kinds: Set<DetectionKind> = []
        if detectPeople { kinds.insert(.person) }
        if detectFaces { kinds.insert(.face) }
        if detectAnimals { kinds.insert(.animal) }
        if detectMotion { kinds.insert(.motion) }
        return kinds
    }

    /// True when nothing at all would ever trigger, which the UI warns about.
    var isInert: Bool { enabledKinds.isEmpty }
}

/// Observable wrapper that persists settings to `UserDefaults` on every change.
@MainActor
final class SettingsStore: ObservableObject {
    private static let defaultsKey = "com.secdini.sentrylens.settings"
    private static let consentKey = "com.secdini.sentrylens.consentAcknowledged"

    @Published var settings: MonitorSettings {
        didSet { persist() }
    }

    /// Set once the user has read and accepted the responsible-use notice.
    @Published var consentAcknowledged: Bool {
        didSet { UserDefaults.standard.set(consentAcknowledged, forKey: Self.consentKey) }
    }

    init() {
        let defaults = UserDefaults.standard
        if let data = defaults.data(forKey: Self.defaultsKey),
           let decoded = try? JSONDecoder().decode(MonitorSettings.self, from: data) {
            settings = decoded
        } else {
            settings = MonitorSettings()
        }
        consentAcknowledged = defaults.bool(forKey: Self.consentKey)
    }

    func resetToDefaults() {
        settings = MonitorSettings()
    }

    private func persist() {
        guard let data = try? JSONEncoder().encode(settings) else { return }
        UserDefaults.standard.set(data, forKey: Self.defaultsKey)
    }
}
