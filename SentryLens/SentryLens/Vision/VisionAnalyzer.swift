import Foundation
import Vision
import CoreVideo
import CoreGraphics
import os

/// One thing recognised in one frame.
struct VisionDetection: Identifiable, Equatable {
    let id: UUID
    let kind: DetectionKind
    let confidence: Float
    /// Normalised, Vision coordinate space (origin bottom-left).
    let boundingBox: CGRect
    let label: String?

    init(
        id: UUID = UUID(),
        kind: DetectionKind,
        confidence: Float,
        boundingBox: CGRect,
        label: String? = nil
    ) {
        self.id = id
        self.kind = kind
        self.confidence = confidence
        self.boundingBox = boundingBox
        self.label = label
    }
}

/// Runs the Vision requests the user has switched on.
///
/// Everything happens on-device. Not thread-safe: instances are confined to the
/// capture queue, which is also why the requests are reused rather than rebuilt.
final class VisionAnalyzer {
    struct Options {
        var detectPeople: Bool
        var detectFaces: Bool
        var detectAnimals: Bool
        var minimumConfidence: Float
    }

    private let log = Logger(subsystem: "com.secdini.sentrylens", category: "vision")

    private lazy var humanRequest: VNDetectHumanRectanglesRequest = {
        let request = VNDetectHumanRectanglesRequest()
        request.upperBodyOnly = false
        return request
    }()

    private lazy var faceRequest = VNDetectFaceRectanglesRequest()
    private lazy var animalRequest = VNRecognizeAnimalsRequest()
    private lazy var classifyRequest = VNClassifyImageRequest()

    /// Detects subjects in a frame. Returns an empty array rather than throwing
    /// so a single bad frame never interrupts monitoring.
    func detect(in pixelBuffer: CVPixelBuffer, options: Options) -> [VisionDetection] {
        var requests: [VNRequest] = []
        if options.detectPeople { requests.append(humanRequest) }
        if options.detectFaces { requests.append(faceRequest) }
        if options.detectAnimals { requests.append(animalRequest) }
        guard !requests.isEmpty else { return [] }

        // Frames arrive upright because the capture connection applies the
        // rotation, so Vision can treat them as .up.
        let handler = VNImageRequestHandler(cvPixelBuffer: pixelBuffer, orientation: .up, options: [:])
        do {
            try handler.perform(requests)
        } catch {
            log.error("Vision request failed: \(error.localizedDescription, privacy: .public)")
            return []
        }

        var detections: [VisionDetection] = []

        if options.detectPeople {
            for observation in humanRequest.results ?? [] {
                guard observation.confidence >= options.minimumConfidence else { continue }
                detections.append(
                    VisionDetection(
                        kind: .person,
                        confidence: observation.confidence,
                        boundingBox: observation.boundingBox
                    )
                )
            }
        }

        if options.detectFaces {
            for observation in faceRequest.results ?? [] {
                guard observation.confidence >= options.minimumConfidence else { continue }
                detections.append(
                    VisionDetection(
                        kind: .face,
                        confidence: observation.confidence,
                        boundingBox: observation.boundingBox
                    )
                )
            }
        }

        if options.detectAnimals {
            for observation in animalRequest.results ?? [] {
                guard let top = observation.labels.first,
                      top.confidence >= options.minimumConfidence else { continue }
                detections.append(
                    VisionDetection(
                        kind: .animal,
                        confidence: top.confidence,
                        boundingBox: observation.boundingBox,
                        label: top.identifier.capitalized
                    )
                )
            }
        }

        return detections
    }

    /// Whole-frame scene labels. Much heavier than detection, so the pipeline
    /// only calls this every couple of seconds while an event is open.
    func classify(_ pixelBuffer: CVPixelBuffer, limit: Int = 3) -> [String] {
        let handler = VNImageRequestHandler(cvPixelBuffer: pixelBuffer, orientation: .up, options: [:])
        do {
            try handler.perform([classifyRequest])
        } catch {
            log.error("Classification failed: \(error.localizedDescription, privacy: .public)")
            return []
        }

        guard let results = classifyRequest.results else { return [] }
        return results
            .filter { $0.confidence >= 0.25 && $0.hasMinimumRecall(0.01, forPrecision: 0.7) }
            .sorted { $0.confidence > $1.confidence }
            .prefix(limit)
            .map { $0.identifier.replacingOccurrences(of: "_", with: " ") }
    }
}
