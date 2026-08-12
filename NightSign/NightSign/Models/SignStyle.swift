import SwiftUI
import UIKit

/// How the message behaves once it is on screen.
enum SignMode: String, Codable, CaseIterable, Identifiable, Sendable {
    /// No animation. Just a very large, very bright message.
    case steady
    /// The message appears and disappears against the background.
    case flash
    /// Foreground and background swap, so the screen is never dark.
    case alternate
    /// A smooth fade up and down, with no abrupt transition.
    case pulse
    /// The message runs across the screen like an LED ticker.
    case scroll

    var id: String { rawValue }

    var title: String {
        switch self {
        case .steady: return "Steady"
        case .flash: return "Flash"
        case .alternate: return "Invert"
        case .pulse: return "Pulse"
        case .scroll: return "Scroll"
        }
    }

    var symbol: String {
        switch self {
        case .steady: return "rectangle.fill"
        case .flash: return "bolt.fill"
        case .alternate: return "circle.lefthalf.filled"
        case .pulse: return "waveform"
        case .scroll: return "arrow.left.to.line"
        }
    }

    var detail: String {
        switch self {
        case .steady:
            return "Bright and still. Easiest to read, and the only mode that photographs cleanly."
        case .flash:
            return "The message blinks on and off. Loudest option, and the one to be careful with."
        case .alternate:
            return "The colours swap. Nearly as eye-catching as Flash, and the screen never goes dark."
        case .pulse:
            return "A slow fade up and down. Calm, and what the app falls back to under Reduce Motion."
        case .scroll:
            return "Runs across the screen, so a long message can still be full height."
        }
    }

    /// True for the modes that change the whole screen abruptly at the flash rate.
    var isFlashing: Bool {
        self == .flash || self == .alternate
    }

    /// Modes where the rate control does anything.
    var usesRate: Bool {
        self != .steady && self != .scroll
    }
}

/// Stroke weight of the lettering. Heavier reads further.
enum SignWeight: String, Codable, CaseIterable, Identifiable, Sendable {
    case regular, bold, heavy

    var id: String { rawValue }

    var title: String {
        switch self {
        case .regular: return "Regular"
        case .bold: return "Bold"
        case .heavy: return "Heavy"
        }
    }

    var font: Font.Weight {
        switch self {
        case .regular: return .regular
        case .bold: return .bold
        case .heavy: return .heavy
        }
    }

    /// The UIKit equivalent, used when measuring text to fit.
    var uiWeight: UIFont.Weight {
        switch self {
        case .regular: return .regular
        case .bold: return .bold
        case .heavy: return .heavy
        }
    }
}

/// Everything about how a message looks, as a plain value.
///
/// Styles are stored alongside each saved message, so recalling "SEE YOU BY THE
/// BAR" brings back the colours and timing it was shown with.
struct SignStyle: Codable, Equatable, Sendable {
    var mode: SignMode = .flash
    var paletteID: String = SignPalette.default.id
    /// Flashes per second. Always read through `flashesPerSecond`, never raw.
    var flashRate: Double = 2
    /// Screen widths per second in `.scroll`.
    var scrollSpeed: Double = 0.5
    /// Turn the message sideways so it runs along the long edge of the phone.
    var rotated: Bool = true
    var uppercase: Bool = true
    var weight: SignWeight = .heavy

    /// Hard ceiling on flashes per second.
    ///
    /// Published guidance on photosensitive seizures — WCAG 2.3.1, and the
    /// broadcast rules that follow the same research — puts the risk boundary at
    /// three flashes per second. The slider stops here, and every read of the
    /// rate is clamped as well, so a value decoded from another build cannot get
    /// past it either.
    static let rateRange: ClosedRange<Double> = 0.5...3.0
    static let speedRange: ClosedRange<Double> = 0.15...1.5

    /// Pulse never fades below this, so its swing stays well short of a flash.
    static let pulseFloor: Double = 0.22

    var palette: SignPalette { .named(paletteID) }

    var flashesPerSecond: Double {
        min(max(flashRate, Self.rateRange.lowerBound), Self.rateRange.upperBound)
    }

    var scrollWidthsPerSecond: Double {
        min(max(scrollSpeed, Self.speedRange.lowerBound), Self.speedRange.upperBound)
    }

    /// Length of one on-or-off step, so a full cycle is twice this.
    var flashInterval: TimeInterval { 0.5 / flashesPerSecond }

    /// Pulse deliberately runs at half the chosen rate: a fade reads as slower
    /// than a blink at the same frequency, and halving it keeps the mode gentle
    /// even at the top of the slider.
    var pulseCyclesPerSecond: Double { flashesPerSecond / 2 }

    /// The mode actually rendered, which is not always the mode chosen.
    ///
    /// Someone who has asked the system to reduce motion has already said what
    /// they think of a blinking screen, so the flashing modes fade instead.
    func resolvedMode(reduceMotion: Bool) -> SignMode {
        reduceMotion && mode.isFlashing ? .pulse : mode
    }

    func rendered(_ text: String) -> String {
        uppercase ? text.uppercased() : text
    }
}
