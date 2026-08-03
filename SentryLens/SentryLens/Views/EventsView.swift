import SwiftUI
import UIKit

/// Reverse-chronological log of everything the pipeline flagged.
struct EventsView: View {
    @EnvironmentObject private var eventStore: EventStore

    @State private var filter: DetectionKind?
    @State private var showingClearConfirmation = false

    private var filteredEvents: [DetectionEvent] {
        guard let filter else { return eventStore.events }
        return eventStore.events.filter { $0.kinds.contains(filter) }
    }

    var body: some View {
        NavigationStack {
            Group {
                if eventStore.events.isEmpty {
                    emptyState
                } else {
                    eventList
                }
            }
            .background(Theme.background)
            .navigationTitle("Events")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button("Delete all events…", role: .destructive) {
                            showingClearConfirmation = true
                        }
                        .disabled(eventStore.events.isEmpty)
                    } label: {
                        Image(systemName: "ellipsis.circle")
                    }
                }
            }
            .confirmationDialog(
                "Delete all \(eventStore.events.count) events?",
                isPresented: $showingClearConfirmation,
                titleVisibility: .visible
            ) {
                Button("Delete all", role: .destructive) { eventStore.deleteAll() }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Their clips and thumbnails are removed from this device too. This cannot be undone.")
            }
        }
    }

    private var eventList: some View {
        List {
            Section {
                filterBar
                    .listRowInsets(EdgeInsets(top: 4, leading: 12, bottom: 8, trailing: 12))
                    .listRowBackground(Color.clear)
            }

            Section {
                ForEach(filteredEvents) { event in
                    NavigationLink(value: event) {
                        EventRow(event: event, thumbnailURL: eventStore.thumbnailURL(for: event))
                    }
                    .listRowBackground(Theme.surface)
                }
                .onDelete(perform: deleteFiltered)
            } footer: {
                Text("\(eventStore.events.count) events · \(eventStore.storageBytes.byteSizeText) on device")
                    .font(.caption2)
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .navigationDestination(for: DetectionEvent.self) { event in
            EventDetailView(event: event)
        }
    }

    private var filterBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                filterChip(title: "All", kind: nil)
                ForEach(DetectionKind.allCases) { kind in
                    filterChip(title: kind.displayName, kind: kind)
                }
            }
        }
    }

    private func filterChip(title: String, kind: DetectionKind?) -> some View {
        let isSelected = filter == kind
        return Button {
            filter = isSelected ? nil : kind
        } label: {
            Text(title)
                .font(.caption.weight(.medium))
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(
                    isSelected ? Theme.armed.opacity(0.25) : Theme.surfaceRaised,
                    in: Capsule()
                )
                .foregroundStyle(isSelected ? Theme.armed : .secondary)
        }
        .buttonStyle(.plain)
    }

    /// Maps offsets within the filtered list back onto the store's own indices.
    private func deleteFiltered(at offsets: IndexSet) {
        let doomed = offsets.map { filteredEvents[$0] }
        for event in doomed {
            eventStore.delete(event)
        }
    }

    private var emptyState: some View {
        VStack(spacing: 12) {
            Image(systemName: "shield.lefthalf.filled")
                .font(.system(size: 44))
                .foregroundStyle(Theme.idle)
            Text("No events yet")
                .font(.headline)
            Text("Anything the camera flags while monitoring shows up here, with a clip and a thumbnail.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 40)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// One row in the event log.
struct EventRow: View {
    let event: DetectionEvent
    let thumbnailURL: URL?

    var body: some View {
        HStack(spacing: 12) {
            ThumbnailImage(url: thumbnailURL, kind: event.headlineKind)
                .frame(width: 64, height: 64)
                .clipShape(RoundedRectangle(cornerRadius: 8))

            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Image(systemName: event.headlineKind.symbolName)
                        .font(.caption)
                        .foregroundStyle(Theme.color(for: event.headlineKind))
                    Text(event.title)
                        .font(.subheadline.weight(.semibold))
                }

                Text(event.startedAt.formatted(date: .abbreviated, time: .standard))
                    .font(.caption)
                    .foregroundStyle(.secondary)

                HStack(spacing: 8) {
                    Label(event.duration.eventDurationText, systemImage: "clock")
                    if event.clipFilename != nil {
                        Label("Clip", systemImage: "film")
                    }
                    if event.isOngoing {
                        Text("Live")
                            .foregroundStyle(Theme.recording)
                    }
                }
                .font(.caption2)
                .foregroundStyle(.secondary)
            }

            Spacer(minLength: 0)
        }
        .padding(.vertical, 4)
    }
}

/// Loads an event thumbnail off the main thread, with a placeholder in the gap.
struct ThumbnailImage: View {
    let url: URL?
    let kind: DetectionKind

    @State private var image: UIImage?

    var body: some View {
        ZStack {
            Theme.surfaceRaised
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFill()
            } else {
                Image(systemName: kind.symbolName)
                    .font(.title3)
                    .foregroundStyle(Theme.idle)
            }
        }
        .task(id: url) {
            await load()
        }
    }

    private func load() async {
        guard let url else {
            image = nil
            return
        }
        let loaded = await Task.detached(priority: .utility) { () -> UIImage? in
            guard let data = try? Data(contentsOf: url) else { return nil }
            return UIImage(data: data)
        }.value
        image = loaded
    }
}
