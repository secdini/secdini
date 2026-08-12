import SwiftUI

/// The messages already shown, newest first. Tapping one puts both the words and
/// the styling back in the composer.
struct RecentMessagesView: View {
    @EnvironmentObject private var messageStore: MessageStore
    @Environment(\.dismiss) private var dismiss

    let onSelect: (SignMessage) -> Void

    var body: some View {
        NavigationStack {
            Group {
                if messageStore.messages.isEmpty {
                    empty
                } else {
                    list
                }
            }
            .background(Theme.background.ignoresSafeArea())
            .navigationTitle("Recent")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Close") { dismiss() }
                }
                if !messageStore.messages.isEmpty {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Clear", role: .destructive) { messageStore.deleteAll() }
                    }
                }
            }
        }
        .tint(Theme.accent)
    }

    private var list: some View {
        List {
            ForEach(messageStore.messages) { message in
                Button {
                    onSelect(message)
                } label: {
                    row(message)
                }
                .buttonStyle(.plain)
                .listRowBackground(Theme.surface)
            }
            .onDelete { messageStore.delete(at: $0) }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
    }

    private func row(_ message: SignMessage) -> some View {
        HStack(spacing: 12) {
            SignCanvas(text: message.preview, style: message.style, still: true)
                .frame(width: 34, height: 52)
                .clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
                .allowsHitTesting(false)

            VStack(alignment: .leading, spacing: 3) {
                Text(message.preview)
                    .font(.subheadline.weight(.medium))
                    .lineLimit(2)
                Text("\(message.style.mode.title) · \(message.style.palette.name) · \(message.lastShownAt.shortRelativeText)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Spacer(minLength: 0)
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
    }

    private var empty: some View {
        VStack(spacing: 10) {
            Image(systemName: "text.bubble")
                .font(.system(size: 34))
                .foregroundStyle(.secondary)
            Text("Nothing shown yet")
                .font(.headline)
            Text("Messages land here once you've put them on screen.")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
