import Foundation
import UserNotifications
import os

/// Local-only alerts. There is no server and no push token; notifications are
/// scheduled by the app on the same device that saw the event.
final class NotificationService {
    static let shared = NotificationService()

    private let log = Logger(subsystem: "com.secdini.sentrylens", category: "notify")
    private let center = UNUserNotificationCenter.current()

    private init() {}

    @discardableResult
    func requestAuthorization() async -> Bool {
        do {
            return try await center.requestAuthorization(options: [.alert, .sound, .badge])
        } catch {
            log.error("Notification authorization failed: \(error.localizedDescription, privacy: .public)")
            return false
        }
    }

    func authorizationStatus() async -> UNAuthorizationStatus {
        await center.notificationSettings().authorizationStatus
    }

    /// Posts an alert for a newly opened event, attaching the thumbnail when one
    /// has already been written.
    func postAlert(for event: DetectionEvent, thumbnailURL: URL?, withSound: Bool) {
        let content = UNMutableNotificationContent()
        content.title = "\(event.title) detected"
        content.body = Self.body(for: event)
        content.sound = withSound ? .default : nil
        content.interruptionLevel = .timeSensitive
        content.threadIdentifier = "sentrylens.events"

        if let thumbnailURL, let attachment = Self.attachment(from: thumbnailURL, id: event.id) {
            content.attachments = [attachment]
        }

        let request = UNNotificationRequest(
            identifier: event.id.uuidString,
            content: content,
            trigger: nil  // deliver immediately
        )

        center.add(request) { [log] error in
            if let error {
                log.error("Could not post alert: \(error.localizedDescription, privacy: .public)")
            }
        }
    }

    private static func body(for event: DetectionEvent) -> String {
        let time = event.startedAt.formatted(date: .omitted, time: .shortened)
        if event.sceneLabels.isEmpty {
            return "Spotted at \(time)."
        }
        return "Spotted at \(time) — \(event.sceneLabels.prefix(2).joined(separator: ", "))."
    }

    /// `UNNotificationAttachment` takes ownership of the file it is given, so the
    /// thumbnail is copied to a temporary location first.
    private static func attachment(from url: URL, id: UUID) -> UNNotificationAttachment? {
        let temp = FileManager.default.temporaryDirectory
            .appendingPathComponent("alert-\(id.uuidString).jpg")
        do {
            try? FileManager.default.removeItem(at: temp)
            try FileManager.default.copyItem(at: url, to: temp)
            return try UNNotificationAttachment(identifier: id.uuidString, url: temp, options: nil)
        } catch {
            return nil
        }
    }
}
