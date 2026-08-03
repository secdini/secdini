import SwiftUI

@main
struct SentryLensApp: App {
    @StateObject private var settingsStore: SettingsStore
    @StateObject private var eventStore: EventStore
    @StateObject private var pipeline: DetectionPipeline

    init() {
        // Build the graph once, then hand each object to SwiftUI. Constructing
        // them inline in the property initialisers would create duplicates.
        let settings = SettingsStore()
        let events = EventStore()
        let pipeline = DetectionPipeline(settings: settings, eventStore: events)

        _settingsStore = StateObject(wrappedValue: settings)
        _eventStore = StateObject(wrappedValue: events)
        _pipeline = StateObject(wrappedValue: pipeline)
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(settingsStore)
                .environmentObject(eventStore)
                .environmentObject(pipeline)
                .task {
                    // Housekeeping at launch, before the user starts filling the
                    // log up again.
                    eventStore.purge(olderThanDays: settingsStore.settings.retentionDays)
                    eventStore.removeOrphanedMedia()
                }
        }
    }
}
