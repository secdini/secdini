import SwiftUI

/// The live camera screen: preview, detection overlay, status, and the arm control.
struct MonitorView: View {
    @EnvironmentObject private var pipeline: DetectionPipeline
    @EnvironmentObject private var settings: SettingsStore

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()

            CameraPreviewView(previewLayer: pipeline.camera.previewLayer)
                .ignoresSafeArea()
                .overlay {
                    DetectionOverlay(
                        detections: pipeline.liveDetections,
                        sourceAspectRatio: pipeline.previewAspectRatio
                    )
                    .ignoresSafeArea()
                }
                // Dimming is a screen-burn and battery measure only — it never
                // hides the fact that the camera is on. The status bar and the
                // recording indicator stay at full opacity above it.
                .overlay {
                    if settings.settings.dimPreviewWhenArmed && pipeline.armState.isArmed {
                        Color.black.opacity(0.75).ignoresSafeArea()
                    }
                }

            VStack(spacing: 0) {
                statusBar
                Spacer()
                if let message = pipeline.errorMessage {
                    errorBanner(message)
                }
                controls
            }
        }
        .animation(.easeInOut(duration: 0.2), value: pipeline.armState)
        .animation(.easeInOut(duration: 0.2), value: pipeline.isRecordingClip)
    }

    // MARK: - Status

    private var statusBar: some View {
        HStack(alignment: .top) {
            statusPill

            Spacer()

            VStack(alignment: .trailing, spacing: 6) {
                // Always visible while a clip is being written. This is the app's
                // honest signal that footage is being kept, and it is not
                // suppressible from anywhere in the UI.
                if pipeline.isRecordingClip {
                    recordingIndicator
                }
                if !pipeline.liveSceneLabels.isEmpty {
                    Text(pipeline.liveSceneLabels.prefix(2).joined(separator: " · "))
                        .font(.caption2)
                        .foregroundStyle(.white.opacity(0.75))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(.black.opacity(0.45), in: Capsule())
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
    }

    private var statusPill: some View {
        HStack(spacing: 8) {
            Circle()
                .fill(statusColor)
                .frame(width: 9, height: 9)
                .shadow(color: statusColor.opacity(0.8), radius: 4)
            Text(statusText)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.white)
                .monospacedDigit()
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.black.opacity(0.5), in: Capsule())
    }

    private var recordingIndicator: some View {
        HStack(spacing: 6) {
            Circle()
                .fill(Theme.recording)
                .frame(width: 9, height: 9)
            Text("REC")
                .font(.caption.weight(.bold))
                .foregroundStyle(.white)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(.black.opacity(0.5), in: Capsule())
        .accessibilityLabel("Recording in progress")
    }

    private var statusColor: Color {
        if pipeline.isRecordingClip { return Theme.recording }
        switch pipeline.armState {
        case .armed: return Theme.armed
        case .arming: return Theme.arming
        case .disarmed: return Theme.idle
        }
    }

    private var statusText: String {
        switch pipeline.armState {
        case .armed:
            return pipeline.isRecordingClip ? "RECORDING" : "WATCHING"
        case .arming(let seconds):
            return "ARMING \(seconds)"
        case .disarmed:
            return "STANDBY"
        }
    }

    // MARK: - Controls

    private var controls: some View {
        VStack(spacing: 16) {
            motionMeter

            HStack(spacing: 28) {
                secondaryButton(
                    systemName: "arrow.triangle.2.circlepath.camera",
                    label: "Flip camera",
                    isEnabled: !pipeline.armState.isArmed
                ) {
                    settings.settings.useFrontCamera.toggle()
                }

                armButton

                secondaryButton(
                    systemName: pipeline.torchOn ? "flashlight.on.fill" : "flashlight.off.fill",
                    label: pipeline.torchOn ? "Turn off light" : "Turn on light",
                    isEnabled: pipeline.hasTorch
                ) {
                    pipeline.toggleTorch()
                }
            }

            summaryLine
        }
        .padding(.horizontal, 20)
        .padding(.bottom, 12)
        .background(
            LinearGradient(
                colors: [.clear, .black.opacity(0.7)],
                startPoint: .top,
                endPoint: .bottom
            )
            .ignoresSafeArea()
        )
    }

    private var armButton: some View {
        Button {
            pipeline.toggleArm()
        } label: {
            ZStack {
                Circle()
                    .fill(pipeline.armState == .disarmed ? Theme.armed : Theme.recording)
                    .frame(width: 76, height: 76)
                Image(systemName: pipeline.armState == .disarmed ? "eye.fill" : "stop.fill")
                    .font(.system(size: 28, weight: .bold))
                    .foregroundStyle(.black)
            }
        }
        .buttonStyle(.plain)
        .disabled(!pipeline.cameraAuthorized)
        .opacity(pipeline.cameraAuthorized ? 1 : 0.4)
        .accessibilityLabel(pipeline.armState == .disarmed ? "Start monitoring" : "Stop monitoring")
    }

    private func secondaryButton(
        systemName: String,
        label: String,
        isEnabled: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: systemName)
                .font(.system(size: 20, weight: .medium))
                .foregroundStyle(.white)
                .frame(width: 48, height: 48)
                .background(.white.opacity(0.15), in: Circle())
        }
        .buttonStyle(.plain)
        .disabled(!isEnabled)
        .opacity(isEnabled ? 1 : 0.35)
        .accessibilityLabel(label)
    }

    /// Live motion reading with the trigger threshold marked, so sensitivity can
    /// be tuned against the real scene instead of by guesswork.
    private var motionMeter: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack {
                Text("Motion")
                    .font(.caption2.weight(.medium))
                Spacer()
                Text(String(format: "%.1f%%", pipeline.motionScore * 100))
                    .font(.caption2.monospacedDigit())
            }
            .foregroundStyle(.white.opacity(0.7))

            GeometryReader { geometry in
                let threshold = CGFloat(settings.settings.motionThreshold)
                // The meter saturates at 4x the threshold; beyond that the exact
                // value stops being useful and the bar would just peg full.
                let ceiling = max(threshold * 4, 0.01)
                let fill = min(CGFloat(pipeline.motionScore) / ceiling, 1)

                ZStack(alignment: .leading) {
                    Capsule()
                        .fill(.white.opacity(0.18))
                    Capsule()
                        .fill(pipeline.motionScore >= Float(threshold) ? Theme.arming : Theme.armed)
                        .frame(width: geometry.size.width * fill)
                    Rectangle()
                        .fill(.white.opacity(0.85))
                        .frame(width: 2)
                        .offset(x: geometry.size.width * min(threshold / ceiling, 1))
                }
            }
            .frame(height: 6)
        }
        .padding(.horizontal, 4)
    }

    private var summaryLine: some View {
        HStack(spacing: 6) {
            if settings.settings.isInert {
                Image(systemName: "exclamationmark.triangle.fill")
                    .foregroundStyle(Theme.arming)
                Text("No triggers enabled — nothing will be detected")
            } else {
                Text(triggerSummary)
                if settings.settings.recordClips {
                    Text("· clips on")
                }
            }
        }
        .font(.caption2)
        .foregroundStyle(.white.opacity(0.65))
    }

    private var triggerSummary: String {
        let names = settings.settings.enabledKinds
            .sorted { $0.priority > $1.priority }
            .map(\.displayName)
        return "Watching for \(names.joined(separator: ", ").lowercased())"
    }

    private func errorBanner(_ message: String) -> some View {
        Text(message)
            .font(.footnote)
            .foregroundStyle(.white)
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.recording.opacity(0.85), in: RoundedRectangle(cornerRadius: 10))
            .padding(.horizontal, 20)
            .padding(.bottom, 12)
    }
}
