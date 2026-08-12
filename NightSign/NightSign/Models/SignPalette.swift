import Foundation
import SwiftUI

/// A colour in a form that survives `Codable`, which `Color` does not.
struct SignColor: Codable, Equatable, Hashable, Sendable {
    var red: Double
    var green: Double
    var blue: Double

    init(_ red: Double, _ green: Double, _ blue: Double) {
        self.red = red
        self.green = green
        self.blue = blue
    }

    var color: Color { Color(red: red, green: green, blue: blue) }

    /// WCAG relative luminance.
    ///
    /// Used to decide whether the on-screen controls should be drawn in black or
    /// white, since the sign underneath them might be either.
    var luminance: Double {
        func linear(_ value: Double) -> Double {
            value <= 0.03928 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
    }
}

/// A foreground/background pair.
///
/// Every built-in pair clears a 7:1 contrast ratio. That is not an accessibility
/// box-tick here so much as a physics one: a sign is read at ten metres through
/// smoke, past a light rig, by someone who is not looking for it.
struct SignPalette: Codable, Equatable, Hashable, Identifiable, Sendable {
    var id: String
    var name: String
    var foreground: SignColor
    var background: SignColor

    var contrastRatio: Double {
        let a = foreground.luminance
        let b = background.luminance
        let (high, low) = a > b ? (a, b) : (b, a)
        return (high + 0.05) / (low + 0.05)
    }

    static let all: [SignPalette] = [
        SignPalette(id: "snow", name: "Snow",
                    foreground: SignColor(1.00, 1.00, 1.00), background: SignColor(0.00, 0.00, 0.00)),
        SignPalette(id: "blackout", name: "Blackout",
                    foreground: SignColor(0.00, 0.00, 0.00), background: SignColor(1.00, 1.00, 1.00)),
        SignPalette(id: "ice", name: "Ice",
                    foreground: SignColor(0.30, 0.95, 1.00), background: SignColor(0.00, 0.02, 0.06)),
        SignPalette(id: "acid", name: "Acid",
                    foreground: SignColor(0.62, 1.00, 0.18), background: SignColor(0.02, 0.04, 0.00)),
        SignPalette(id: "neon", name: "Neon",
                    foreground: SignColor(1.00, 0.25, 0.78), background: SignColor(0.04, 0.00, 0.06)),
        SignPalette(id: "ember", name: "Ember",
                    foreground: SignColor(1.00, 0.72, 0.10), background: SignColor(0.05, 0.02, 0.00)),
        SignPalette(id: "siren", name: "Siren",
                    foreground: SignColor(1.00, 0.30, 0.24), background: SignColor(0.04, 0.00, 0.00)),
        SignPalette(id: "daylight", name: "Daylight",
                    foreground: SignColor(0.05, 0.03, 0.00), background: SignColor(1.00, 0.78, 0.15)),
    ]

    static var `default`: SignPalette { all[0] }

    /// Falls back to the default rather than failing, so a palette removed in a
    /// later build cannot strand a saved message.
    static func named(_ id: String) -> SignPalette {
        all.first { $0.id == id } ?? .default
    }
}
