import SwiftUI

@main
struct NightSignApp: App {
    @StateObject private var settingsStore: SettingsStore
    @StateObject private var messageStore: MessageStore

    init() {
        // Build the graph once, then hand each object to SwiftUI. Constructing
        // them inline in the property initialisers would create duplicates.
        let settings = SettingsStore()
        let messages = MessageStore()

        _settingsStore = StateObject(wrappedValue: settings)
        _messageStore = StateObject(wrappedValue: messages)
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(settingsStore)
                .environmentObject(messageStore)
        }
    }
}
