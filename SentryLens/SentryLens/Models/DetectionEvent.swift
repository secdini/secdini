import Foundation

/// A category of thing the vision pipeline can flag in a frame.
enum DetectionKind: String, Codable, CaseIterable, Identifiable, Sendable {
    case person
    case face
    case animal
    case motion

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .person: return "Person"
        case .face: return "Face"
        case .animal: return "Animal"
        case .motion: return "Motion"
        }
    }

    var symbolName: String {
        switch self {
        case .person: return "figure.walk"
        case .face: return "face.smiling"
        case .animal: return "pawprint.fill"
        case .motion: return "waveform.path"
        }
    }

    /// Ranking used when an event matched several kinds and we need one headline.
    var priority: Int {
        switch self {
        case .person: return 3
        case .face: return 2
        case .animal: return 1
        case .motion: return 0
        }
    }
}

/// One recorded incident: a contiguous stretch of time during which the pipeline
/// kept seeing something the user asked to be told about.
/// `Hashable` so SwiftUI navigation can route on the value directly.
struct DetectionEvent: Identifiable, Codable, Hashable, Sendable {
    let id: UUID
    var startedAt: Date
    var endedAt: Date?
    var kinds: Set<DetectionKind>
    var peakConfidence: Double
    var peakMotionScore: Double
    var frameCount: Int
    /// Scene labels from the low-frequency image classifier ("dog", "car", "package"...).
    var sceneLabels: [String]
    var thumbnailFilename: String?
    var clipFilename: String?

    init(
        id: UUID = UUID(),
        startedAt: Date = Date(),
        endedAt: Date? = nil,
        kinds: Set<DetectionKind> = [],
        peakConfidence: Double = 0,
        peakMotionScore: Double = 0,
        frameCount: Int = 0,
        sceneLabels: [String] = [],
        thumbnailFilename: String? = nil,
        clipFilename: String? = nil
    ) {
        self.id = id
        self.startedAt = startedAt
        self.endedAt = endedAt
        self.kinds = kinds
        self.peakConfidence = peakConfidence
        self.peakMotionScore = peakMotionScore
        self.frameCount = frameCount
        self.sceneLabels = sceneLabels
        self.thumbnailFilename = thumbnailFilename
        self.clipFilename = clipFilename
    }

    var duration: TimeInterval {
        guard let endedAt else { return Date().timeIntervalSince(startedAt) }
        return endedAt.timeIntervalSince(startedAt)
    }

    var isOngoing: Bool { endedAt == nil }

    /// The single kind worth showing in a compact list row.
    var headlineKind: DetectionKind {
        kinds.max(by: { $0.priority < $1.priority }) ?? .motion
    }

    var title: String {
        let ranked = kinds.sorted { $0.priority > $1.priority }
        guard !ranked.isEmpty else { return "Activity" }
        if ranked.count == 1 { return ranked[0].displayName }
        return ranked.map(\.displayName).joined(separator: " + ")
    }
}
