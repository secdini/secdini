import SwiftUI

/// The responsible-use notice, shown once at first launch and available
/// afterwards from Settings.
struct ResponsibleUseView: View {
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                ForEach(ResponsibleUsePoint.all) { point in
                    HStack(alignment: .top, spacing: 12) {
                        Image(systemName: point.symbol)
                            .font(.system(size: 18))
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
            .padding(20)
        }
        .background(Theme.background)
        .navigationTitle("Responsible use")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// First-run gate. Monitoring stays unavailable until this is acknowledged.
struct ConsentGateView: View {
    @EnvironmentObject private var settingsStore: SettingsStore

    var body: some View {
        VStack(spacing: 0) {
            VStack(spacing: 10) {
                Image(systemName: "shield.lefthalf.filled")
                    .font(.system(size: 44))
                    .foregroundStyle(Theme.armed)
                Text("Before you start")
                    .font(.title2.weight(.semibold))
                Text("SentryLens turns this iPhone into a security camera for a space you control.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            .padding(.top, 40)
            .padding(.horizontal, 32)

            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    ForEach(ResponsibleUsePoint.all) { point in
                        HStack(alignment: .top, spacing: 12) {
                            Image(systemName: point.symbol)
                                .font(.system(size: 17))
                                .foregroundStyle(point.tint)
                                .frame(width: 24)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(point.title)
                                    .font(.subheadline.weight(.semibold))
                                Text(point.detail)
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                .padding(24)
            }

            Button {
                settingsStore.consentAcknowledged = true
            } label: {
                Text("I understand")
                    .font(.headline)
                    .foregroundStyle(.black)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 15)
                    .background(Theme.armed, in: RoundedRectangle(cornerRadius: 12))
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 24)
            .padding(.bottom, 24)
        }
        .background(Theme.background.ignoresSafeArea())
    }
}

/// Content for both the gate and the Settings entry, kept in one place so the
/// two can never drift apart.
struct ResponsibleUsePoint: Identifiable {
    let id = UUID()
    let symbol: String
    let tint: Color
    let title: String
    let detail: String

    static let all: [ResponsibleUsePoint] = [
        ResponsibleUsePoint(
            symbol: "house.fill",
            tint: Theme.armed,
            title: "Only monitor spaces you control",
            detail: "Your own home, room, office, or property. Pointing a camera into someone else's space, or into a shared space without telling the people who use it, is not what this app is for."
        ),
        ResponsibleUsePoint(
            symbol: "person.2.fill",
            tint: Theme.arming,
            title: "Tell the people who will be recorded",
            detail: "Housemates, guests, cleaners, childcare, and staff should know the camera is there. Many places require notice, and some require consent from everyone recorded."
        ),
        ResponsibleUsePoint(
            symbol: "waveform",
            tint: Theme.arming,
            title: "Audio has stricter rules than video",
            detail: "Recording conversations is regulated separately from video in most places, and in some it needs every participant's consent. Audio is off by default for that reason."
        ),
        ResponsibleUsePoint(
            symbol: "scalemass.fill",
            tint: Theme.idle,
            title: "The law is on you",
            detail: "Recording rules vary by country, state, and even by room — bathrooms and bedrooms are usually off limits regardless. Check what applies where you are before you arm the camera."
        ),
        ResponsibleUsePoint(
            symbol: "eye.fill",
            tint: Theme.recording,
            title: "This app does not hide itself",
            detail: "The screen shows a status indicator whenever monitoring is on and a REC badge whenever a clip is being written. There is no covert or disguised mode, by design."
        ),
        ResponsibleUsePoint(
            symbol: "iphone.and.arrow.forward",
            tint: Theme.armed,
            title: "Nothing leaves this device",
            detail: "Detection runs on-device with Apple's Vision framework. Clips, thumbnails, and settings stay in this app's container. There is no account, no server, and no upload."
        )
    ]
}
