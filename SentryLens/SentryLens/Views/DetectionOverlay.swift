import SwiftUI

/// Draws bounding boxes over the live preview.
///
/// Vision reports normalised rects with the origin at the bottom-left; SwiftUI
/// draws from the top-left, hence the y flip. The preview uses
/// `.resizeAspectFill`, so the boxes are mapped through the same aspect-fill
/// maths to stay glued to their subjects.
struct DetectionOverlay: View {
    let detections: [VisionDetection]
    /// Pixel dimensions of the frames Vision analysed.
    let sourceAspectRatio: CGFloat

    var body: some View {
        GeometryReader { geometry in
            ZStack(alignment: .topLeading) {
                ForEach(detections) { detection in
                    box(
                        for: detection,
                        frame: rect(for: detection.boundingBox, in: geometry.size)
                    )
                }
            }
            .animation(.easeOut(duration: 0.12), value: detections.map(\.id))
        }
        .allowsHitTesting(false)
    }

    @ViewBuilder
    private func box(for detection: VisionDetection, frame: CGRect) -> some View {
        let color = Theme.color(for: detection.kind)
        RoundedRectangle(cornerRadius: 6)
            .stroke(color, lineWidth: 2)
            .frame(width: frame.width, height: frame.height)
            .overlay(alignment: .topLeading) {
                Text(label(for: detection))
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.black)
                    .padding(.horizontal, 5)
                    .padding(.vertical, 2)
                    .background(color, in: RoundedRectangle(cornerRadius: 4))
                    .fixedSize()
                    .offset(y: -18)
            }
            .offset(x: frame.minX, y: frame.minY)
    }

    private func label(for detection: VisionDetection) -> String {
        let name = detection.label ?? detection.kind.displayName
        return "\(name) \(Int(detection.confidence * 100))%"
    }

    /// Converts a normalised Vision rect into view coordinates, accounting for
    /// the crop that `.resizeAspectFill` applies.
    private func rect(for normalized: CGRect, in size: CGSize) -> CGRect {
        guard size.width > 0, size.height > 0, sourceAspectRatio > 0 else { return .zero }

        let viewAspect = size.width / size.height
        // Aspect-fill scales to cover, so one axis overflows and gets cropped.
        let scale = viewAspect > sourceAspectRatio
            ? size.width / sourceAspectRatio   // width-limited: height overflows
            : size.height * sourceAspectRatio  // height-limited: width overflows
        let contentWidth = viewAspect > sourceAspectRatio ? size.width : scale
        let contentHeight = viewAspect > sourceAspectRatio ? scale : size.height
        let xOffset = (size.width - contentWidth) / 2
        let yOffset = (size.height - contentHeight) / 2

        return CGRect(
            x: normalized.minX * contentWidth + xOffset,
            // Flip: Vision's origin is bottom-left, SwiftUI's is top-left.
            y: (1 - normalized.maxY) * contentHeight + yOffset,
            width: normalized.width * contentWidth,
            height: normalized.height * contentHeight
        )
    }
}
