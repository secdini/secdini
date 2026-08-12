import Foundation
import os

/// Keeps the messages that have been shown, most recent first.
///
/// The file is a few kilobytes at most, so it is written synchronously on the
/// main actor — an app that is about to blast the screen white has no need of a
/// background I/O queue for four hundred bytes of JSON.
@MainActor
final class MessageStore: ObservableObject {
    /// Beyond this the list stops being a memory aid and starts being a chore.
    static let limit = 40

    @Published private(set) var messages: [SignMessage] = []

    private let log = Logger(subsystem: "com.secdini.nightsign", category: "store")
    private let fileURL = AppPaths.messages

    init() {
        AppPaths.prepare()
        messages = load()
    }

    /// Records a message that is about to be shown.
    ///
    /// Re-showing something already in the list moves it to the top with its new
    /// styling rather than adding a near-duplicate row.
    @discardableResult
    func record(text: String, style: SignStyle) -> SignMessage? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }

        var message: SignMessage
        if let index = messages.firstIndex(where: { $0.text.caseInsensitiveCompare(trimmed) == .orderedSame }) {
            message = messages.remove(at: index)
            message.text = trimmed
            message.style = style
            message.lastShownAt = Date()
        } else {
            message = SignMessage(text: trimmed, style: style)
        }

        messages.insert(message, at: 0)
        if messages.count > Self.limit {
            messages.removeLast(messages.count - Self.limit)
        }
        persist()
        return message
    }

    func delete(_ message: SignMessage) {
        messages.removeAll { $0.id == message.id }
        persist()
    }

    /// Removes by list position, for swipe-to-delete. Written out rather than
    /// using SwiftUI's `remove(atOffsets:)` so the store stays clear of the UI
    /// framework.
    func delete(at offsets: IndexSet) {
        for index in offsets.sorted(by: >) where messages.indices.contains(index) {
            messages.remove(at: index)
        }
        persist()
    }

    func deleteAll() {
        messages.removeAll()
        persist()
    }

    // MARK: - Disk

    private func load() -> [SignMessage] {
        guard let data = try? Data(contentsOf: fileURL) else { return [] }
        do {
            return try JSONDecoder().decode([SignMessage].self, from: data)
        } catch {
            log.error("Could not read saved messages: \(error.localizedDescription, privacy: .public)")
            return []
        }
    }

    private func persist() {
        do {
            let data = try JSONEncoder().encode(messages)
            try data.write(to: fileURL, options: .atomic)
        } catch {
            log.error("Could not save messages: \(error.localizedDescription, privacy: .public)")
        }
    }
}
