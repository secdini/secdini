import SwiftUI
import UIKit

/// The sign, full screen.
///
/// Everything here exists to keep the glass lit and unobstructed: the status bar
/// and home indicator are hidden, the idle timer is off, the panel is pushed to
/// full brightness, and the only chrome is a Done button that takes itself away
/// after a few seconds.
struct SignView: View {
    let text: String
    let style: SignStyle

    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @EnvironmentObject private var settingsStore: SettingsStore

    @State private var brightness = ScreenBrightness()
    @State private var showingControls = true
    @State private var hideTask: Task<Void, Never>?

    /// Long enough to find the button, short enough not to sit in the message.
    private static let controlLinger: Duration = .seconds(4)

    var body: some View {
        ZStack(alignment: .topTrailing) {
            SignCanvas(text: text, style: style)
                .ignoresSafeArea()

            if showingControls {
                controls
                    .transition(.opacity)
            }
        }
        .contentShape(Rectangle())
        .onTapGesture { toggleControls() }
        .statusBarHidden()
        .persistentSystemOverlays(.hidden)
        .onAppear {
            engage()
            scheduleHide()
        }
        .onDisappear {
            hideTask?.cancel()
            release()
        }
        .onChange(of: scenePhase) { _, phase in
            // Leaving the app must hand the brightness back; coming back to a
            // sign that is still up should take it again.
            if phase == .active { engage() } else { release() }
        }
    }

    private var controls: some View {
        VStack(alignment: .trailing, spacing: 10) {
            Button {
                dismiss()
            } label: {
                Label("Done", systemImage: "xmark")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(chromeTint)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(chromeBackdrop, in: Capsule())
            }
            .buttonStyle(.plain)

            Text("Tap anywhere to hide this")
                .font(.caption2)
                .foregroundStyle(chromeTint.opacity(0.75))
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(chromeBackdrop, in: Capsule())
        }
        .padding(.top, 12)
        .padding(.trailing, 16)
    }

    // MARK: - Chrome contrast

    /// The controls sit on top of a field the user chose, which might be white.
    /// Pick the ink from the background's luminance, and keep the backdrop
    /// near-opaque so the pairing survives Invert swapping the field mid-blink.
    private var chromeTint: Color {
        style.palette.background.luminance > 0.35 ? .black : .white
    }

    private var chromeBackdrop: Color {
        style.palette.background.luminance > 0.35
            ? Color.white.opacity(0.85)
            : Color.black.opacity(0.75)
    }

    // MARK: - Screen

    private func engage() {
        UIApplication.shared.isIdleTimerDisabled = true
        if settingsStore.settings.boostBrightness { brightness.boost() }
    }

    private func release() {
        UIApplication.shared.isIdleTimerDisabled = false
        brightness.restore()
    }

    private func toggleControls() {
        withAnimation(.easeInOut(duration: 0.2)) { showingControls.toggle() }
        if showingControls { scheduleHide() } else { hideTask?.cancel() }
    }

    private func scheduleHide() {
        hideTask?.cancel()
        hideTask = Task { @MainActor in
            try? await Task.sleep(for: Self.controlLinger)
            guard !Task.isCancelled else { return }
            withAnimation(.easeOut(duration: 0.3)) { showingControls = false }
        }
    }
}
