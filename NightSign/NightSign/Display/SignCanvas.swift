import Foundation
import SwiftUI

/// Draws the sign. The full-screen display and the composer's preview tile are
/// the same view at different sizes, so what you tweak is exactly what you get.
///
/// Timing comes from `TimelineView` rather than a `Timer` or an implicit
/// animation. Two schedules, chosen per mode:
///
/// - the flashing modes use `.periodic`, which wakes only on the transitions
///   themselves — two redraws per cycle instead of one per display refresh;
/// - the continuous modes use `.animation`, which is frame-synced, because a
///   fade or a scroll stepping at 4 Hz would look like a stutter.
///
/// `.steady` has no schedule at all and never redraws.
struct SignCanvas: View {
    let text: String
    let style: SignStyle
    /// Draw the colours and lettering but hold still. The recents list uses this
    /// so a screen of thumbnails does not turn into forty blinking squares.
    var still: Bool = false

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// Fixed at first render so the phase is stable across redraws.
    @State private var start = Date()

    var body: some View {
        GeometryReader { proxy in
            let outer = proxy.size
            // Sideways signs are laid out in a swapped box and then turned, so
            // fitting and scrolling can work in message space and ignore how the
            // phone is being held.
            let inner = style.rotated ? CGSize(width: outer.height, height: outer.width) : outer

            content(mode: still ? .steady : style.resolvedMode(reduceMotion: reduceMotion), size: inner)
                .frame(width: inner.width, height: inner.height)
                .rotationEffect(.degrees(style.rotated ? 90 : 0))
                .frame(width: outer.width, height: outer.height)
                .clipped()
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(text.isEmpty ? "Empty sign" : "Sign reading \(text)"))
    }

    private var palette: SignPalette { style.palette }

    @ViewBuilder
    private func content(mode: SignMode, size: CGSize) -> some View {
        switch mode {
        case .steady:
            field(background: palette.background, foreground: palette.foreground, opacity: 1, size: size)

        case .flash, .alternate:
            TimelineView(.periodic(from: start, by: style.flashInterval)) { context in
                let elapsed = max(0, context.date.timeIntervalSince(start))
                let lit = Int(elapsed / style.flashInterval) % 2 == 0

                if mode == .flash {
                    field(
                        background: palette.background,
                        foreground: palette.foreground,
                        opacity: lit ? 1 : 0,
                        size: size
                    )
                } else {
                    field(
                        background: lit ? palette.background : palette.foreground,
                        foreground: lit ? palette.foreground : palette.background,
                        opacity: 1,
                        size: size
                    )
                }
            }

        case .pulse:
            TimelineView(.animation) { context in
                let phase = max(0, context.date.timeIntervalSince(start)) * style.pulseCyclesPerSecond
                let wave = (cos(phase * 2 * .pi) + 1) / 2
                let opacity = SignStyle.pulseFloor + (1 - SignStyle.pulseFloor) * wave
                field(background: palette.background, foreground: palette.foreground, opacity: opacity, size: size)
            }

        case .scroll:
            TimelineView(.animation) { context in
                ticker(size: size, elapsed: max(0, context.date.timeIntervalSince(start)))
            }
        }
    }

    // MARK: - Static field

    private func field(background: SignColor, foreground: SignColor, opacity: Double, size: CGSize) -> some View {
        let inset = min(size.width, size.height) * 0.06
        let box = CGSize(width: size.width - inset * 2, height: size.height - inset * 2)
        let message = style.rendered(text)
        let fitted = TextFitter.fittedSize(for: message, in: box, weight: style.weight.uiWeight)

        return ZStack {
            background.color
            Text(message)
                .font(.system(size: fitted, weight: style.weight.font, design: .rounded))
                .foregroundStyle(foreground.color)
                .multilineTextAlignment(.center)
                .minimumScaleFactor(0.4)
                .frame(width: box.width, height: box.height)
                .opacity(opacity)
        }
        .frame(width: size.width, height: size.height)
    }

    // MARK: - Ticker

    /// Repeats of the message march left at a constant speed.
    ///
    /// Positions come straight from elapsed time rather than from an
    /// accumulating offset, so a dropped frame shifts nothing: the sign is
    /// wherever the clock says it should be. Enough repeats are drawn to cover
    /// the screen no matter how short the message is.
    private func ticker(size: CGSize, elapsed: TimeInterval) -> some View {
        let message = style.rendered(text).replacingOccurrences(of: "\n", with: " ")
        let inset = size.height * 0.08
        let box = CGSize(width: .greatestFiniteMagnitude, height: size.height - inset * 2)
        let fitted = TextFitter.fittedSize(for: message, in: box, weight: style.weight.uiWeight, singleLine: true)
        let textWidth = TextFitter.lineWidth(of: message, size: fitted, weight: style.weight.uiWeight)

        let gap = size.width * 0.3
        let period = max(textWidth + gap, 1)
        let travelled = CGFloat(elapsed) * CGFloat(style.scrollWidthsPerSecond) * size.width
        let lead = size.width - travelled.truncatingRemainder(dividingBy: period)
        let repeats = max(Int((size.width / period).rounded(.up)) + 1, 2)

        // The repeats are wider than the screen, and a ZStack sized by an
        // oversized child would centre them — which would drag every position
        // left by half the overflow. An overlay pins the left edges instead, so
        // x = 0 really is the left edge of the sign.
        return palette.background.color
            .frame(width: size.width, height: size.height)
            .overlay(alignment: .leading) {
                ZStack(alignment: .leading) {
                    ForEach(0..<repeats, id: \.self) { index in
                        Text(message)
                            .font(.system(size: fitted, weight: style.weight.font, design: .rounded))
                            .foregroundStyle(palette.foreground.color)
                            .lineLimit(1)
                            .fixedSize()
                            .offset(x: lead - CGFloat(index) * period)
                    }
                }
            }
    }
}
