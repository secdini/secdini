import SwiftUI

struct RootView: View {
    @EnvironmentObject private var settingsStore: SettingsStore

    var body: some View {
        Group {
            if settingsStore.noticeAcknowledged {
                ComposerView()
            } else {
                SafetyGateView()
            }
        }
        // The composer is a dark-room tool; a light appearance would be a
        // flashbang every time the app opens.
        .preferredColorScheme(.dark)
    }
}
