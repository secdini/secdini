import UIKit

/// Drives the panel to full brightness while a sign is up, and puts it back
/// afterwards.
///
/// Restoring is the part that matters. A phone left at 100% after the sign is
/// dismissed is blinding to its owner and is the fastest way to lose the rest of
/// the night's battery, so the previous level is captured once on the way in and
/// written back on every exit path: dismissal, backgrounding, and app switch.
@MainActor
final class ScreenBrightness {
    private var saved: CGFloat?

    func boost() {
        guard let screen else { return }
        if saved == nil { saved = screen.brightness }
        screen.brightness = 1
    }

    func restore() {
        defer { saved = nil }
        guard let saved, let screen else { return }
        screen.brightness = saved
    }

    /// `UIScreen.main` is deprecated, so the screen is found through the
    /// foreground scene, falling back to whatever scene exists during a
    /// transition.
    private var screen: UIScreen? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let active = scenes.first { $0.activationState == .foregroundActive }
        return (active ?? scenes.first)?.screen
    }
}
