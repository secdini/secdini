import Foundation
import CoreVideo
import CoreGraphics

/// Cheap frame-difference motion detector.
///
/// Downsamples every frame to a coarse luma grid and compares it against the
/// previous frame. This runs on every single frame (Vision does not), so it has
/// to stay allocation-free and branch-light.
///
/// Not thread-safe: instances are confined to the capture queue.
final class MotionDetector {
    struct Result {
        /// Fraction of grid cells that changed, 0...1.
        let score: Float
        /// Normalised bounds of the changed region in Vision coordinates
        /// (origin bottom-left), or nil when nothing moved.
        let boundingBox: CGRect?
        /// True when the whole frame shifted at once — lights switching on,
        /// autoexposure hunting, someone picking the phone up.
        let isGlobalChange: Bool
    }

    private let columns = 32
    private let rows = 24
    /// Per-cell luma delta (0...1) that counts as "this cell changed".
    private let cellDelta: Float = 0.055
    /// Above this changed-fraction we assume a lighting change, not a subject.
    private let globalChangeFraction: Float = 0.8

    private var previous: [Float]
    private var current: [Float]
    private var hasPrevious = false

    init() {
        previous = [Float](repeating: 0, count: columns * rows)
        current = [Float](repeating: 0, count: columns * rows)
    }

    /// Discards history so the next frame establishes a fresh baseline.
    func reset() {
        hasPrevious = false
    }

    func process(pixelBuffer: CVPixelBuffer) -> Result {
        guard sampleGrid(from: pixelBuffer, into: &current) else {
            return Result(score: 0, boundingBox: nil, isGlobalChange: false)
        }

        guard hasPrevious else {
            swap(&previous, &current)
            hasPrevious = true
            return Result(score: 0, boundingBox: nil, isGlobalChange: false)
        }

        var changedCells = 0
        var minCol = columns, maxCol = -1
        var minRow = rows, maxRow = -1

        for row in 0..<rows {
            let rowOffset = row * columns
            for col in 0..<columns {
                let index = rowOffset + col
                if abs(current[index] - previous[index]) > cellDelta {
                    changedCells += 1
                    if col < minCol { minCol = col }
                    if col > maxCol { maxCol = col }
                    if row < minRow { minRow = row }
                    if row > maxRow { maxRow = row }
                }
            }
        }

        swap(&previous, &current)

        let total = Float(columns * rows)
        let score = Float(changedCells) / total

        if score >= globalChangeFraction {
            // A global shift tells us nothing about subjects. Rebaseline and
            // report zero so we do not open an event for the lights coming on.
            return Result(score: 0, boundingBox: nil, isGlobalChange: true)
        }

        guard maxCol >= minCol, maxRow >= minRow else {
            return Result(score: score, boundingBox: nil, isGlobalChange: false)
        }

        // Grid rows run top-down; Vision's normalised space is bottom-up.
        let x = CGFloat(minCol) / CGFloat(columns)
        let width = CGFloat(maxCol - minCol + 1) / CGFloat(columns)
        let height = CGFloat(maxRow - minRow + 1) / CGFloat(rows)
        let y = 1.0 - (CGFloat(maxRow + 1) / CGFloat(rows))

        return Result(
            score: score,
            boundingBox: CGRect(x: x, y: y, width: width, height: height),
            isGlobalChange: false
        )
    }

    // MARK: - Sampling

    /// Averages a handful of pixels per cell into `grid`, normalised to 0...1.
    private func sampleGrid(from pixelBuffer: CVPixelBuffer, into grid: inout [Float]) -> Bool {
        CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }

        let planeCount = CVPixelBufferGetPlaneCount(pixelBuffer)
        // Planar YUV: plane 0 is luma, one byte per pixel.
        // Packed BGRA: no planes, four bytes per pixel — sample the green channel
        // as a luma stand-in, which is close enough for a change detector.
        let isPlanar = planeCount > 0
        let bytesPerPixel = isPlanar ? 1 : 4
        let channelOffset = isPlanar ? 0 : 1

        guard let base = isPlanar
            ? CVPixelBufferGetBaseAddressOfPlane(pixelBuffer, 0)
            : CVPixelBufferGetBaseAddress(pixelBuffer)
        else { return false }

        let width = isPlanar
            ? CVPixelBufferGetWidthOfPlane(pixelBuffer, 0)
            : CVPixelBufferGetWidth(pixelBuffer)
        let height = isPlanar
            ? CVPixelBufferGetHeightOfPlane(pixelBuffer, 0)
            : CVPixelBufferGetHeight(pixelBuffer)
        let bytesPerRow = isPlanar
            ? CVPixelBufferGetBytesPerRowOfPlane(pixelBuffer, 0)
            : CVPixelBufferGetBytesPerRow(pixelBuffer)

        guard width >= columns, height >= rows else { return false }

        let pointer = base.assumingMemoryBound(to: UInt8.self)
        let cellWidth = width / columns
        let cellHeight = height / rows
        let samplesPerAxis = 3
        let sampleCount = Float(samplesPerAxis * samplesPerAxis)

        for row in 0..<rows {
            let cellTop = row * cellHeight
            for col in 0..<columns {
                let cellLeft = col * cellWidth
                var sum: Int = 0
                for sy in 0..<samplesPerAxis {
                    // Sample at cell fractions 1/4, 2/4, 3/4 to avoid cell edges.
                    let y = cellTop + (cellHeight * (sy + 1)) / (samplesPerAxis + 1)
                    let rowBase = y * bytesPerRow
                    for sx in 0..<samplesPerAxis {
                        let x = cellLeft + (cellWidth * (sx + 1)) / (samplesPerAxis + 1)
                        sum += Int(pointer[rowBase + x * bytesPerPixel + channelOffset])
                    }
                }
                grid[row * columns + col] = Float(sum) / sampleCount / 255.0
            }
        }

        return true
    }
}
