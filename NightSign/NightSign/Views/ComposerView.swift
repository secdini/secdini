import SwiftUI

/// Where the message gets written and dressed.
///
/// The preview at the top is a live `SignCanvas`, not an approximation, so the
/// flash rate and colours can be settled before the phone goes up in the air —
/// which matters, because nobody wants to be tuning a slider with an arm raised
/// in the middle of a dancefloor.
struct ComposerView: View {
    @EnvironmentObject private var settingsStore: SettingsStore
    @EnvironmentObject private var messageStore: MessageStore
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var text = ""
    @State private var showingSign = false
    @State private var showingRecents = false
    @State private var showingNotice = false
    @FocusState private var editing: Bool

    /// Past this a message stops being readable at range anyway.
    private static let characterLimit = 120

    private var style: Binding<SignStyle> { $settingsStore.settings.style }
    private var current: SignStyle { settingsStore.settings.style }
    private var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 24) {
                    preview
                    editor
                    modeSection
                    paletteSection
                    timingSection
                    layoutSection
                }
                .padding(.horizontal, 20)
                .padding(.top, 8)
                .padding(.bottom, 28)
            }
            .background(Theme.background.ignoresSafeArea())
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle("NightSign")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        showingRecents = true
                    } label: {
                        Image(systemName: "clock.arrow.circlepath")
                    }
                    .disabled(messageStore.messages.isEmpty)
                    .accessibilityLabel("Recent messages")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        showingNotice = true
                    } label: {
                        Image(systemName: "exclamationmark.shield")
                    }
                    .accessibilityLabel("Safety notice")
                }
            }
            .safeAreaInset(edge: .bottom) { showBar }
        }
        .tint(Theme.accent)
        .onAppear {
            if text.isEmpty { text = settingsStore.settings.lastText }
        }
        .fullScreenCover(isPresented: $showingSign) {
            SignView(text: trimmed, style: current)
        }
        .sheet(isPresented: $showingRecents) {
            RecentMessagesView(onSelect: load)
        }
        .sheet(isPresented: $showingNotice) {
            NavigationStack {
                SafetyNoticeView()
                    .toolbar {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("Done") { showingNotice = false }
                        }
                    }
            }
        }
    }

    // MARK: - Preview

    /// Phone-shaped on purpose. A wide tile would show sideways text running
    /// bottom-to-top, which is not what the sign does on a phone held upright —
    /// and "Sideways text" is the one setting whose effect is impossible to
    /// picture from its name alone.
    private var preview: some View {
        SignCanvas(text: trimmed.isEmpty ? "YOUR MESSAGE" : trimmed, style: current)
            .frame(width: 100, height: 216)
            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .strokeBorder(Color.white.opacity(0.12), lineWidth: 2)
            }
            .opacity(trimmed.isEmpty ? 0.65 : 1)
            .frame(maxWidth: .infinity)
    }

    // MARK: - Editor

    private var editor: some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField("What do you want to say?", text: $text, axis: .vertical)
                .font(.title3.weight(.semibold))
                .lineLimit(1...4)
                .focused($editing)
                .submitLabel(.done)
                .padding(14)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .onChange(of: text) { _, new in
                    if new.count > Self.characterLimit {
                        text = String(new.prefix(Self.characterLimit))
                    }
                }

            HStack {
                Text("A few words read further than a sentence.")
                Spacer()
                Text("\(text.count)/\(Self.characterLimit)")
                    .monospacedDigit()
            }
            .font(.caption)
            .foregroundStyle(.secondary)
        }
    }

    // MARK: - Sections

    private var modeSection: some View {
        section("Movement") {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 10) {
                    ForEach(SignMode.allCases) { mode in
                        Button {
                            style.wrappedValue.mode = mode
                        } label: {
                            modeChip(mode)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.vertical, 2)
            }
            .scrollClipDisabled()

            Text(current.mode.detail)
                .font(.caption)
                .foregroundStyle(.secondary)

            if reduceMotion && current.mode.isFlashing {
                callout("Reduce Motion is on, so this will show as a slow Pulse rather than a flash.")
            }
        }
    }

    private func modeChip(_ mode: SignMode) -> some View {
        let selected = current.mode == mode
        return VStack(spacing: 6) {
            Image(systemName: mode.symbol)
                .font(.system(size: 17))
            Text(mode.title)
                .font(.caption.weight(.medium))
        }
        .foregroundStyle(selected ? Color.black : Color.primary)
        .frame(width: 74, height: 62)
        .background(selected ? Theme.accent : Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private var paletteSection: some View {
        section("Colours") {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 12) {
                    ForEach(SignPalette.all) { palette in
                        Button {
                            style.wrappedValue.paletteID = palette.id
                        } label: {
                            paletteSwatch(palette)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(palette.name)
                    }
                }
                .padding(.vertical, 2)
            }
            .scrollClipDisabled()
        }
    }

    private func paletteSwatch(_ palette: SignPalette) -> some View {
        let selected = current.paletteID == palette.id
        return ZStack {
            Circle().fill(palette.background.color)
            Text("A")
                .font(.system(size: 22, weight: .heavy, design: .rounded))
                .foregroundStyle(palette.foreground.color)
        }
        .frame(width: 52, height: 52)
        .overlay {
            Circle().strokeBorder(selected ? Theme.accent : Color.white.opacity(0.15), lineWidth: selected ? 3 : 1)
        }
    }

    @ViewBuilder
    private var timingSection: some View {
        if current.mode.usesRate {
            section("Rate") {
                slider(
                    value: style.flashRate,
                    range: SignStyle.rateRange,
                    step: 0.25,
                    label: current.mode == .pulse ? "Fade rate" : "Flashes per second",
                    reading: String(format: "%g/s", current.flashesPerSecond)
                )
                Text("The slider stops at three per second. Above that, flashing light starts to carry a real seizure risk — see the safety notice.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        } else if current.mode == .scroll {
            section("Speed") {
                slider(
                    value: style.scrollSpeed,
                    range: SignStyle.speedRange,
                    step: 0.05,
                    label: "Scroll speed",
                    reading: String(format: "%g screens/s", current.scrollWidthsPerSecond)
                )
            }
        }
    }

    private var layoutSection: some View {
        section("Layout") {
            VStack(spacing: 0) {
                Picker("Weight", selection: style.weight) {
                    ForEach(SignWeight.allCases) { weight in
                        Text(weight.title).tag(weight)
                    }
                }
                .pickerStyle(.segmented)
                .padding(14)

                Divider().overlay(Color.white.opacity(0.08))

                toggleRow("Sideways text", subtitle: "Runs along the long edge, for a phone held upright.", isOn: style.rotated)
                Divider().overlay(Color.white.opacity(0.08))
                toggleRow("Capitals", subtitle: "Blockier, and easier to catch out of the corner of an eye.", isOn: style.uppercase)
                Divider().overlay(Color.white.opacity(0.08))
                toggleRow("Full brightness", subtitle: "Restored when you close the sign.", isOn: $settingsStore.settings.boostBrightness)
            }
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
    }

    // MARK: - Bottom bar

    private var showBar: some View {
        Button {
            show()
        } label: {
            Label("Show sign", systemImage: "bolt.fill")
                .font(.headline)
                .foregroundStyle(.black)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
                .background(Theme.accent.opacity(trimmed.isEmpty ? 0.3 : 1), in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(trimmed.isEmpty)
        .padding(.horizontal, 20)
        .padding(.top, 10)
        .padding(.bottom, 8)
        .background(.ultraThinMaterial)
    }

    // MARK: - Building blocks

    @ViewBuilder
    private func section<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title.uppercased())
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
                .kerning(0.6)
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func slider(
        value: Binding<Double>,
        range: ClosedRange<Double>,
        step: Double,
        label: String,
        reading: String
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(label).font(.subheadline)
                Spacer()
                Text(reading)
                    .font(.subheadline.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(Theme.accent)
            }
            Slider(value: value, in: range, step: step) {
                Text(label)
            }
        }
        .padding(14)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private func toggleRow(_ title: String, subtitle: String, isOn: Binding<Bool>) -> some View {
        Toggle(isOn: isOn) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.subheadline)
                Text(subtitle).font(.caption).foregroundStyle(.secondary)
            }
        }
        .tint(Theme.accent)
        .padding(14)
    }

    private func callout(_ message: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "figure.walk.motion")
                .font(.caption)
                .foregroundStyle(Theme.warning)
            Text(message)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    // MARK: - Actions

    private func show() {
        editing = false
        settingsStore.settings.lastText = trimmed
        messageStore.record(text: trimmed, style: current)
        showingSign = true
    }

    private func load(_ message: SignMessage) {
        text = message.text
        settingsStore.settings.style = message.style
        showingRecents = false
    }
}
