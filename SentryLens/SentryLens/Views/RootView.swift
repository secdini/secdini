import SwiftUI
import UIKit

struct RootView: View {
    @EnvironmentObject private var settingsStore: SettingsStore
    @EnvironmentObject private var eventStore: EventStore
    @EnvironmentObject private var pipeline: DetectionPipeline

    @Environment(\.scenePhase) private var scenePhase

    @State private var selectedTab = Tab.monitor

    enum Tab: Hashable {
        case monitor, events, settings
    }

    var body: some View {
        Group {
            if settingsStore.consentAcknowledged {
                mainInterface
            } else {
                ConsentGateView()
            }
        }
        .preferredColorScheme(.dark)
        .task(id: settingsStore.consentAcknowledged) {
            guard settingsStore.consentAcknowledged else { return }
            await pipeline.requestPermissions()
            pipeline.startSession()
        }
        .onChange(of: scenePhase) { _, phase in
            handle(phase)
        }
        .onChange(of: pipeline.armState) { _, state in
            // A camera whose screen has locked is a camera that sees nothing.
            UIApplication.shared.isIdleTimerDisabled = state != .disarmed
        }
    }

    private var mainInterface: some View {
        TabView(selection: $selectedTab) {
            MonitorView()
                .tag(Tab.monitor)
                .tabItem { Label("Monitor", systemImage: "video.fill") }

            EventsView()
                .tag(Tab.events)
                .tabItem { Label("Events", systemImage: "list.bullet.rectangle") }

            SettingsView()
                .tag(Tab.settings)
                .tabItem { Label("Settings", systemImage: "gearshape.fill") }
        }
        .tint(Theme.armed)
    }

    private func handle(_ phase: ScenePhase) {
        switch phase {
        case .active:
            // Keep the display awake only while actually monitoring; the camera
            // cannot run in the background, so a sleeping screen means a blind
            // camera.
            UIApplication.shared.isIdleTimerDisabled = pipeline.armState.isArmed
            if settingsStore.consentAcknowledged {
                pipeline.startSession()
            }
        case .inactive:
            break
        case .background:
            UIApplication.shared.isIdleTimerDisabled = false
            // iOS suspends capture in the background regardless, so close out
            // cleanly rather than leaving a half-written clip behind.
            pipeline.stopSession()
        @unknown default:
            break
        }
    }
}
