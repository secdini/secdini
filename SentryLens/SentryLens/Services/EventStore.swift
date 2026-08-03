import Foundation
import os

/// Persists events and their media to the app container.
///
/// Nothing here leaves the device. The index is a small JSON file; thumbnails
/// and clips live beside it and are removed with their event.
@MainActor
final class EventStore: ObservableObject {
    @Published private(set) var events: [DetectionEvent] = []
    @Published private(set) var storageBytes: Int64 = 0

    private let log = Logger(subsystem: "com.secdini.sentrylens", category: "store")
    private let fileManager = FileManager.default
    private let ioQueue = DispatchQueue(label: "com.secdini.sentrylens.store", qos: .utility)

    private let mediaURL = AppPaths.mediaDirectory
    private let indexURL = AppPaths.index

    init() {
        AppPaths.prepare()
        events = loadIndex()
        recalculateStorage()
    }

    // MARK: - Paths

    func url(forMedia filename: String) -> URL {
        AppPaths.media(filename)
    }

    func clipURL(for event: DetectionEvent) -> URL? {
        guard let name = event.clipFilename else { return nil }
        let url = url(forMedia: name)
        return fileManager.fileExists(atPath: url.path) ? url : nil
    }

    func thumbnailURL(for event: DetectionEvent) -> URL? {
        guard let name = event.thumbnailFilename else { return nil }
        let url = url(forMedia: name)
        return fileManager.fileExists(atPath: url.path) ? url : nil
    }

    // MARK: - Mutation

    func add(_ event: DetectionEvent) {
        events.insert(event, at: 0)
        saveIndex()
    }

    /// Applies an in-place edit to a stored event, if it still exists.
    func update(id: UUID, _ transform: (inout DetectionEvent) -> Void) {
        guard let index = events.firstIndex(where: { $0.id == id }) else { return }
        transform(&events[index])
        saveIndex()
        recalculateStorage()
    }

    func delete(_ event: DetectionEvent) {
        events.removeAll { $0.id == event.id }
        removeMedia(for: event)
        saveIndex()
        recalculateStorage()
    }

    func deleteAll() {
        let doomed = events
        events.removeAll()
        saveIndex()
        ioQueue.async { [mediaURL, fileManager] in
            for event in doomed {
                if let name = event.thumbnailFilename {
                    try? fileManager.removeItem(at: mediaURL.appendingPathComponent(name))
                }
                if let name = event.clipFilename {
                    try? fileManager.removeItem(at: mediaURL.appendingPathComponent(name))
                }
            }
        }
        recalculateStorage()
    }

    /// Drops events older than the retention window. Called at launch.
    func purge(olderThanDays days: Int) {
        guard days > 0 else { return }
        let cutoff = Date().addingTimeInterval(-Double(days) * 86_400)
        let doomed = events.filter { $0.startedAt < cutoff }
        guard !doomed.isEmpty else { return }

        events.removeAll { $0.startedAt < cutoff }
        for event in doomed { removeMedia(for: event) }
        saveIndex()
        recalculateStorage()
        log.info("Purged \(doomed.count) events past the retention window.")
    }

    /// Deletes media files with no owning event — leftovers from a crash
    /// mid-recording.
    func removeOrphanedMedia() {
        let known = Set(events.flatMap { [$0.thumbnailFilename, $0.clipFilename].compactMap { $0 } })
        ioQueue.async { [mediaURL, fileManager, log] in
            guard let contents = try? fileManager.contentsOfDirectory(
                at: mediaURL,
                includingPropertiesForKeys: nil
            ) else { return }
            var removed = 0
            for url in contents where !known.contains(url.lastPathComponent) {
                try? fileManager.removeItem(at: url)
                removed += 1
            }
            if removed > 0 {
                log.info("Removed \(removed) orphaned media files.")
            }
        }
    }

    // MARK: - Storage accounting

    func recalculateStorage() {
        ioQueue.async { [mediaURL, fileManager] in
            var total: Int64 = 0
            if let enumerator = fileManager.enumerator(
                at: mediaURL,
                includingPropertiesForKeys: [.fileSizeKey]
            ) {
                for case let url as URL in enumerator {
                    let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
                    total += Int64(size)
                }
            }
            Task { @MainActor [weak self] in
                self?.storageBytes = total
            }
        }
    }

    // MARK: - Persistence

    private func loadIndex() -> [DetectionEvent] {
        guard let data = try? Data(contentsOf: indexURL) else { return [] }
        do {
            let decoded = try JSONDecoder().decode([DetectionEvent].self, from: data)
            return decoded.sorted { $0.startedAt > $1.startedAt }
        } catch {
            log.error("Event index unreadable: \(error.localizedDescription, privacy: .public)")
            return []
        }
    }

    private func saveIndex() {
        let snapshot = events
        ioQueue.async { [indexURL, log] in
            do {
                let data = try JSONEncoder().encode(snapshot)
                try data.write(to: indexURL, options: .atomic)
            } catch {
                log.error("Could not save event index: \(error.localizedDescription, privacy: .public)")
            }
        }
    }

    private func removeMedia(for event: DetectionEvent) {
        let names = [event.thumbnailFilename, event.clipFilename].compactMap { $0 }
        guard !names.isEmpty else { return }
        ioQueue.async { [mediaURL, fileManager] in
            for name in names {
                try? fileManager.removeItem(at: mediaURL.appendingPathComponent(name))
            }
        }
    }
}
