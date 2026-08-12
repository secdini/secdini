import UIKit

/// Works out how big the lettering can be.
///
/// SwiftUI can shrink text to fit (`minimumScaleFactor`) but it cannot grow it,
/// and a sign that does not fill the glass is a sign nobody reads across a room.
/// So the point size is found here instead: binary-search the largest size whose
/// wrapped layout still fits the space available.
///
/// Everything is measured with the same rounded system font the sign renders
/// with, because rounded metrics are wider than the default and measuring one
/// while drawing the other overflows on long words.
@MainActor
enum TextFitter {
    static let minimumSize: CGFloat = 10
    static let maximumSize: CGFloat = 900

    /// Trimmed off the fitted size. UIKit's line breaking and SwiftUI's are
    /// close but not identical, and this covers the difference; the renderer
    /// also keeps `minimumScaleFactor` on as a backstop for the cases it does
    /// not, such as a single word longer than the screen.
    private static let headroom: CGFloat = 0.97

    private struct Key: Hashable {
        let text: String
        let width: CGFloat
        let height: CGFloat
        let weight: CGFloat
        let singleLine: Bool
    }

    /// Fitting is pure, but it is called from a view body that re-runs on every
    /// flash — up to six times a second — so results are memoised.
    private static var cache: [Key: CGFloat] = [:]
    private static let cacheLimit = 64

    static func font(size: CGFloat, weight: UIFont.Weight) -> UIFont {
        let base = UIFont.systemFont(ofSize: size, weight: weight)
        guard let descriptor = base.fontDescriptor.withDesign(.rounded) else { return base }
        return UIFont(descriptor: descriptor, size: size)
    }

    /// Largest point size whose laid-out text still fits `container`.
    ///
    /// With `singleLine` the width is left unconstrained and only the height
    /// binds, which is what the scrolling ticker wants — it needs the text as
    /// tall as the screen and as wide as it turns out to be.
    static func fittedSize(
        for text: String,
        in container: CGSize,
        weight: UIFont.Weight,
        singleLine: Bool = false
    ) -> CGFloat {
        guard !text.isEmpty, container.height > 1, container.width > 1 else { return minimumSize }

        let key = Key(
            text: text,
            width: singleLine ? -1 : container.width.rounded(),
            height: container.height.rounded(),
            weight: CGFloat(weight.rawValue),
            singleLine: singleLine
        )
        if let cached = cache[key] { return cached }

        // A line box is always taller than its point size, so nothing above
        // 1.4x the container height can fit — that makes it a safe upper bound
        // for the search regardless of how short the message is.
        var low = minimumSize
        var high = min(maximumSize, max(container.height * 1.4, minimumSize + 1))

        let result: CGFloat
        if !fits(text, size: low, weight: weight, container: container, singleLine: singleLine) {
            // Too much text for the space even at the floor. Draw at the floor
            // and let minimumScaleFactor take it from here.
            result = minimumSize
        } else {
            for _ in 0..<14 {
                let mid = (low + high) / 2
                if fits(text, size: mid, weight: weight, container: container, singleLine: singleLine) {
                    low = mid
                } else {
                    high = mid
                }
            }
            result = max(minimumSize, (low * headroom).rounded(.down))
        }

        if cache.count >= cacheLimit { cache.removeAll(keepingCapacity: true) }
        cache[key] = result
        return result
    }

    /// Laid-out size of a single line, used to space the ticker's repeats.
    static func lineWidth(of text: String, size: CGFloat, weight: UIFont.Weight) -> CGFloat {
        measure(text, size: size, weight: weight, maxWidth: .greatestFiniteMagnitude).width
    }

    // MARK: - Measurement

    private static func fits(
        _ text: String,
        size: CGFloat,
        weight: UIFont.Weight,
        container: CGSize,
        singleLine: Bool
    ) -> Bool {
        let maxWidth = singleLine ? CGFloat.greatestFiniteMagnitude : container.width
        let laid = measure(text, size: size, weight: weight, maxWidth: maxWidth)
        guard laid.height <= container.height else { return false }
        return singleLine || laid.width <= container.width + 0.5
    }

    private static func measure(
        _ text: String,
        size: CGFloat,
        weight: UIFont.Weight,
        maxWidth: CGFloat
    ) -> CGSize {
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = .center
        paragraph.lineBreakMode = .byWordWrapping

        let attributes: [NSAttributedString.Key: Any] = [
            .font: font(size: size, weight: weight),
            .paragraphStyle: paragraph,
        ]

        let constraint = CGSize(width: maxWidth, height: .greatestFiniteMagnitude)
        let rect = (text as NSString).boundingRect(
            with: constraint,
            options: [.usesLineFragmentOrigin, .usesFontLeading],
            attributes: attributes,
            context: nil
        )
        return CGSize(width: rect.width.rounded(.up), height: rect.height.rounded(.up))
    }
}
