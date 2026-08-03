import Foundation
import CoreImage
import CoreVideo
import UIKit

/// Turns capture frames into small JPEGs for the event list.
///
/// Holds one `CIContext` because building them is expensive. Confined to the
/// capture queue.
final class Thumbnailer {
    private lazy var context = CIContext(options: [.useSoftwareRenderer: false])

    /// Longest edge of the generated thumbnail, in pixels.
    private let targetSize: CGFloat = 480
    private let compressionQuality: CGFloat = 0.7

    /// Writes a JPEG for the frame and returns the data, or nil on failure.
    func jpeg(from pixelBuffer: CVPixelBuffer) -> Data? {
        let image = CIImage(cvPixelBuffer: pixelBuffer)
        let extent = image.extent
        guard extent.width > 0, extent.height > 0 else { return nil }

        let scale = min(1, targetSize / max(extent.width, extent.height))
        let scaled = scale < 1
            ? image.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
            : image

        guard let cgImage = context.createCGImage(scaled, from: scaled.extent) else { return nil }
        return UIImage(cgImage: cgImage).jpegData(compressionQuality: compressionQuality)
    }

    /// Convenience that writes straight to disk. Returns false if either step failed.
    @discardableResult
    func write(_ pixelBuffer: CVPixelBuffer, to url: URL) -> Bool {
        guard let data = jpeg(from: pixelBuffer) else { return false }
        do {
            try data.write(to: url, options: .atomic)
            return true
        } catch {
            return false
        }
    }
}
