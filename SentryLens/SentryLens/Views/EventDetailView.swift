import SwiftUI
import AVKit

/// Full record of one event: its clip, when it happened, and what triggered it.
struct EventDetailView: View {
    let event: DetectionEvent

    @EnvironmentObject private var eventStore: EventStore
    @Environment(\.dismiss) private var dismiss

    @State private var player: AVPlayer?
    @State private var showingDeleteConfirmation = false

    /// Re-read from the store so a clip that finished writing after the row was
    /// tapped still shows up.
    private var current: DetectionEvent {
        eventStore.events.first { $0.id == event.id } ?? event
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 20) {
                media
                details
                actions
            }
            .padding(20)
        }
        .background(Theme.background)
        .navigationTitle(current.title)
        .navigationBarTitleDisplayMode(.inline)
        // Keyed on the filename, so a clip that finishes writing while this
        // screen is open still gets picked up.
        .task(id: current.clipFilename) { preparePlayer() }
        .onDisappear { player?.pause() }
        .confirmationDialog(
            "Delete this event?",
            isPresented: $showingDeleteConfirmation,
            titleVisibility: .visible
        ) {
            Button("Delete", role: .destructive) {
                eventStore.delete(current)
                dismiss()
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("The clip and thumbnail are removed from this device.")
        }
    }

    // MARK: - Media

    @ViewBuilder
    private var media: some View {
        if let player {
            VideoPlayer(player: player)
                .aspectRatio(16.0 / 9.0, contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: 12))
        } else if let thumbnailURL = eventStore.thumbnailURL(for: current) {
            ThumbnailImage(url: thumbnailURL, kind: current.headlineKind)
                .aspectRatio(16.0 / 9.0, contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: 12))
                .overlay(alignment: .bottom) {
                    Text(current.isOngoing ? "Clip still recording" : "No clip for this event")
                        .font(.caption2)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(.black.opacity(0.6), in: Capsule())
                        .padding(8)
                }
        } else {
            RoundedRectangle(cornerRadius: 12)
                .fill(Theme.surface)
                .aspectRatio(16.0 / 9.0, contentMode: .fit)
                .overlay {
                    Text("No media")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
        }
    }

    // MARK: - Details

    private var details: some View {
        VStack(spacing: 0) {
            detailRow("Started", current.startedAt.formatted(date: .complete, time: .standard))
            Divider().overlay(Theme.surfaceRaised)
            detailRow("Duration", current.isOngoing ? "Ongoing" : current.duration.eventDurationText)
            Divider().overlay(Theme.surfaceRaised)
            detailRow("Triggers", current.kinds.sorted { $0.priority > $1.priority }
                .map(\.displayName).joined(separator: ", "))
            Divider().overlay(Theme.surfaceRaised)
            detailRow("Peak confidence", "\(Int(current.peakConfidence * 100))%")
            Divider().overlay(Theme.surfaceRaised)
            detailRow("Peak motion", String(format: "%.1f%%", current.peakMotionScore * 100))

            if !current.sceneLabels.isEmpty {
                Divider().overlay(Theme.surfaceRaised)
                detailRow("Scene", current.sceneLabels.joined(separator: ", ").capitalized)
            }
        }
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 12))
    }

    private func detailRow(_ label: String, _ value: String) -> some View {
        HStack(alignment: .top) {
            Text(label)
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Spacer(minLength: 16)
            Text(value)
                .font(.subheadline)
                .multilineTextAlignment(.trailing)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
    }

    // MARK: - Actions

    private var actions: some View {
        VStack(spacing: 12) {
            if let clipURL = eventStore.clipURL(for: current) {
                ShareLink(item: clipURL) {
                    Label("Export clip", systemImage: "square.and.arrow.up")
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: 10))
                }
            }

            Button(role: .destructive) {
                showingDeleteConfirmation = true
            } label: {
                Label("Delete event", systemImage: "trash")
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 12)
                    .background(Theme.recording.opacity(0.2), in: RoundedRectangle(cornerRadius: 10))
            }
        }
    }

    private func preparePlayer() {
        guard player == nil, let url = eventStore.clipURL(for: current) else { return }
        player = AVPlayer(url: url)
    }
}
