import SwiftUI

/// The safety notice, shown once at first launch and available afterwards from
/// the composer's toolbar.
struct SafetyNoticeView: View {
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                ForEach(SafetyPoint.all) { point in
                    SafetyPointRow(point: point, symbolSize: 18)
                }
            }
            .padding(20)
        }
        .background(Theme.background)
        .navigationTitle("Before you flash it")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// First-run gate. The composer stays out of reach until this is acknowledged.
struct SafetyGateView: View {
    @EnvironmentObject private var settingsStore: SettingsStore

    var body: some View {
        VStack(spacing: 0) {
            VStack(spacing: 10) {
                Image(systemName: "bolt.fill")
                    .font(.system(size: 44))
                    .foregroundStyle(Theme.accent)
                Text("Before you flash it")
                    .font(.title2.weight(.semibold))
                Text("NightSign turns this phone into a message board bright enough to read across a dark room.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            .padding(.top, 40)
            .padding(.horizontal, 32)

            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    ForEach(SafetyPoint.all) { point in
                        SafetyPointRow(point: point, symbolSize: 17)
                    }
                }
                .padding(24)
            }

            Button {
                settingsStore.noticeAcknowledged = true
            } label: {
                Text("I understand")
                    .font(.headline)
                    .foregroundStyle(.black)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 15)
                    .background(Theme.accent, in: RoundedRectangle(cornerRadius: 12))
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 24)
            .padding(.bottom, 24)
        }
        .background(Theme.background.ignoresSafeArea())
    }
}

private struct SafetyPointRow: View {
    let point: SafetyPoint
    let symbolSize: CGFloat

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: point.symbol)
                .font(.system(size: symbolSize))
                .foregroundStyle(point.tint)
                .frame(width: 26)
            VStack(alignment: .leading, spacing: 4) {
                Text(point.title)
                    .font(.subheadline.weight(.semibold))
                Text(point.detail)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
    }
}

/// Content for both the gate and the notice screen, kept in one place so the two
/// can never drift apart.
struct SafetyPoint: Identifiable {
    let id = UUID()
    let symbol: String
    let tint: Color
    let title: String
    let detail: String

    static let all: [SafetyPoint] = [
        SafetyPoint(
            symbol: "bolt.trianglebadge.exclamationmark.fill",
            tint: Theme.warning,
            title: "Flashing light can trigger seizures",
            detail: "Photosensitive epilepsy is uncommon but real, and a club is exactly where it gets provoked. The flash rate here stops at three per second — the boundary published guidance treats as the risk threshold — and Pulse fades instead of blinking. If anyone asks you to put it away, put it away."
        ),
        SafetyPoint(
            symbol: "eye.trianglebadge.exclamationmark.fill",
            tint: Theme.warning,
            title: "Don't aim it at someone's face",
            detail: "At full brightness in a dark room this is genuinely dazzling from a metre away, and eyes adapted to the dark take a while to come back. Hold it up, not up close."
        ),
        SafetyPoint(
            symbol: "hand.wave.fill",
            tint: Theme.accent,
            title: "It's a hello, not a hook",
            detail: "This is for finding your friends and saying something across a room too loud to talk in. Someone who has read it, looked away, and kept walking has already replied."
        ),
        SafetyPoint(
            symbol: "music.note.house.fill",
            tint: Theme.accent,
            title: "The venue's rules win",
            detail: "Plenty of clubs don't want phones out on the floor at all, and some have lighting rules of their own. Staff have the final word, and it isn't worth arguing at 2am."
        ),
        SafetyPoint(
            symbol: "battery.25percent",
            tint: Theme.warning,
            title: "It eats battery",
            detail: "A screen at full brightness that also refuses to sleep is close to the most power a phone can draw. Expect to watch the percentage move, and keep enough left to get home."
        ),
        SafetyPoint(
            symbol: "iphone.and.arrow.forward",
            tint: Theme.accent,
            title: "Nothing leaves this device",
            detail: "Messages are kept in this app's own container. There is no account, no server, no upload, and no analytics."
        ),
    ]
}
