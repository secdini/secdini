import SwiftUI
import AVFoundation

struct SettingsView: View {
    @EnvironmentObject private var settingsStore: SettingsStore
    @EnvironmentObject private var eventStore: EventStore
    @EnvironmentObject private var pipeline: DetectionPipeline

    @State private var showingResetConfirmation = false

    private var settings: Binding<MonitorSettings> { $settingsStore.settings }

    var body: some View {
        NavigationStack {
            Form {
                detectionSection
                sensitivitySection
                recordingSection
                alertsSection
                cameraSection
                storageSection
                aboutSection
            }
            .scrollContentBackground(.hidden)
            .background(Theme.background)
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .confirmationDialog(
                "Reset all settings?",
                isPresented: $showingResetConfirmation,
                titleVisibility: .visible
            ) {
                Button("Reset", role: .destructive) { settingsStore.resetToDefaults() }
                Button("Cancel", role: .cancel) {}
            }
        }
    }

    // MARK: - Sections

    private var detectionSection: some View {
        Section {
            Toggle("People", isOn: settings.detectPeople)
            Toggle("Faces", isOn: settings.detectFaces)
            Toggle("Animals", isOn: settings.detectAnimals)
            Toggle("Any motion", isOn: settings.detectMotion)
            Toggle("Tag scenes with labels", isOn: settings.classifyScene)
        } header: {
            Text("Detect")
        } footer: {
            if settingsStore.settings.isInert {
                Label(
                    "Nothing is selected, so monitoring will never trigger.",
                    systemImage: "exclamationmark.triangle.fill"
                )
                .foregroundStyle(Theme.arming)
            } else {
                Text("All recognition runs on this device. Frames are never uploaded anywhere.")
            }
        }
        .listRowBackground(Theme.surface)
    }

    private var sensitivitySection: some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text("Motion sensitivity")
                    Spacer()
                    Text(sensitivityLabel)
                        .foregroundStyle(.secondary)
                }
                Slider(value: settings.motionSensitivity, in: 0...1)
                Text("Live reading: \(String(format: "%.1f%%", pipeline.motionScore * 100)) · triggers above \(String(format: "%.1f%%", settingsStore.settings.motionThreshold * 100))")
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(.secondary)
            }

            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text("Minimum confidence")
                    Spacer()
                    Text("\(Int(settingsStore.settings.minimumConfidence * 100))%")
                        .foregroundStyle(.secondary)
                }
                Slider(value: settings.minimumConfidence, in: 0.1...0.9)
            }

            Stepper(
                "End event after \(Int(settingsStore.settings.eventCooldown))s of quiet",
                value: settings.eventCooldown,
                in: 1...30,
                step: 1
            )
        } header: {
            Text("Thresholds")
        } footer: {
            Text("Watch the live reading on the monitor screen while the scene is empty, then set the trigger just above it.")
        }
        .listRowBackground(Theme.surface)
    }

    private var recordingSection: some View {
        Section {
            Toggle("Record clips", isOn: settings.recordClips)

            if settingsStore.settings.recordClips {
                Toggle("Include audio", isOn: settings.recordAudio)

                Stepper(
                    "Pre-roll \(Int(settingsStore.settings.prerollDuration))s",
                    value: settings.prerollDuration,
                    in: 0...10,
                    step: 1
                )

                Stepper(
                    "Max clip \(Int(settingsStore.settings.maxClipDuration))s",
                    value: settings.maxClipDuration,
                    in: 10...300,
                    step: 10
                )
            }
        } header: {
            Text("Recording")
        } footer: {
            if settingsStore.settings.recordClips {
                Text("Pre-roll keeps the seconds before each trigger, so clips start with the approach rather than mid-event. Long events are split at the maximum clip length.")
            } else {
                Text("With clips off, events are still logged with a thumbnail.")
            }
        }
        .listRowBackground(Theme.surface)
    }

    private var alertsSection: some View {
        Section {
            Toggle("Notify on detection", isOn: settings.notificationsEnabled)
            if settingsStore.settings.notificationsEnabled {
                Toggle("Alert sound", isOn: settings.alertSoundEnabled)
            }
        } header: {
            Text("Alerts")
        } footer: {
            Text("Notifications are scheduled locally on this device. There is no account and no server.")
        }
        .listRowBackground(Theme.surface)
    }

    private var cameraSection: some View {
        Section {
            Picker("Camera", selection: settings.useFrontCamera) {
                Text("Back").tag(false)
                Text("Front").tag(true)
            }
            .pickerStyle(.segmented)
            .disabled(pipeline.armState.isArmed)

            Stepper(
                settingsStore.settings.armDelay > 0
                    ? "Arming delay \(Int(settingsStore.settings.armDelay))s"
                    : "Arm immediately",
                value: settings.armDelay,
                in: 0...60,
                step: 5
            )

            Toggle("Dim preview while armed", isOn: settings.dimPreviewWhenArmed)
        } header: {
            Text("Camera")
        } footer: {
            Text("The arming delay gives you time to leave the frame. Dimming saves the panel and battery — the status and recording indicators stay visible.")
        }
        .listRowBackground(Theme.surface)
    }

    private var storageSection: some View {
        Section {
            HStack {
                Text("Used on device")
                Spacer()
                Text(eventStore.storageBytes.byteSizeText)
                    .foregroundStyle(.secondary)
            }

            Picker("Keep events for", selection: settings.retentionDays) {
                Text("3 days").tag(3)
                Text("7 days").tag(7)
                Text("14 days").tag(14)
                Text("30 days").tag(30)
                Text("Forever").tag(0)
            }
        } header: {
            Text("Storage")
        } footer: {
            Text("Old events are cleared when the app launches. Recordings stay in the app's own container and are excluded from backups.")
        }
        .listRowBackground(Theme.surface)
    }

    private var aboutSection: some View {
        Section {
            NavigationLink {
                ResponsibleUseView()
            } label: {
                Label("Responsible use", systemImage: "checkmark.shield")
            }

            Button("Reset settings", role: .destructive) {
                showingResetConfirmation = true
            }
        } header: {
            Text("About")
        } footer: {
            Text("SentryLens \(Bundle.appVersion) · everything stays on this device.")
        }
        .listRowBackground(Theme.surface)
    }

    private var sensitivityLabel: String {
        switch settingsStore.settings.motionSensitivity {
        case ..<0.25: return "Low"
        case ..<0.6: return "Medium"
        case ..<0.85: return "High"
        default: return "Very high"
        }
    }
}

extension Bundle {
    static var appVersion: String {
        let version = main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0"
        let build = main.infoDictionary?["CFBundleVersion"] as? String ?? "1"
        return "\(version) (\(build))"
    }
}
