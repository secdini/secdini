import Foundation
import AVFoundation
import CoreMedia
import Combine
import UIKit
import os

/// Drives the whole monitoring loop.
///
/// Frames arrive on `CameraSession.sessionQueue`. Everything in the "capture
/// queue state" section below is touched *only* on that queue; everything
/// `@Published` is touched *only* on the main actor. `onMain` is the one bridge
/// between them, and it preserves ordering so the UI never sees an event closed
/// before it was opened.
final class DetectionPipeline: NSObject, ObservableObject {
    enum ArmState: Equatable {
        case disarmed
        /// Grace period so you can walk out of frame before monitoring starts.
        case arming(secondsRemaining: Int)
        case armed

        var isArmed: Bool { self == .armed }
        var isArming: Bool { if case .arming = self { return true }; return false }
    }

    // MARK: - Published UI state

    @Published private(set) var armState: ArmState = .disarmed
    @Published private(set) var liveDetections: [VisionDetection] = []
    @Published private(set) var motionScore: Float = 0
    @Published private(set) var isRecordingClip = false
    @Published private(set) var activeEventID: UUID?
    @Published private(set) var liveSceneLabels: [String] = []
    @Published private(set) var isSessionRunning = false
    @Published private(set) var cameraAuthorized = false
    @Published private(set) var errorMessage: String?
    @Published private(set) var torchOn = false
    /// Width / height of the rotated capture frames, so the overlay can map
    /// Vision's normalised boxes onto the aspect-filled preview.
    @Published private(set) var previewAspectRatio: CGFloat = 9.0 / 16.0

    let camera = CameraSession()

    // MARK: - Collaborators

    private let log = Logger(subsystem: "com.secdini.sentrylens", category: "pipeline")
    private let analyzer = VisionAnalyzer()
    private let motionDetector = MotionDetector()
    private let recorder = ClipRecorder()
    private let thumbnailer = Thumbnailer()
    private let settingsStore: SettingsStore
    private let eventStore: EventStore

    private var cancellables = Set<AnyCancellable>()
    private var armCountdown: Timer?

    // MARK: - Capture queue state (sessionQueue only)

    /// Snapshot of settings, republished from the main actor on every change.
    private var config = MonitorSettings()
    private var isArmedForFrames = false
    private var openEvent: OpenEvent?
    private var lastVisionRun: CFTimeInterval = 0
    private var lastClassifyRun: CFTimeInterval = 0
    private var lastMotionPublish: CFTimeInterval = 0

    /// Publishing the motion reading on every frame would re-render the monitor
    /// screen 30 times a second for a bar that nobody can read that fast.
    private let motionPublishInterval: CFTimeInterval = 0.1

    /// Vision runs at most this often, and only when something is moving.
    private let visionInterval: CFTimeInterval = 1.0 / 6.0
    /// Even with a still frame, re-check this often in case motion was missed.
    private let visionHeartbeat: CFTimeInterval = 1.0
    /// Scene classification is expensive; it only runs this often.
    private let classifyInterval: CFTimeInterval = 2.0

    /// An event being accumulated frame by frame, before it is written out.
    private struct OpenEvent {
        let id: UUID
        let startedAt: Date
        var kinds: Set<DetectionKind>
        var peakConfidence: Float
        var peakMotion: Float
        var frameCount: Int
        var labels: [String]
        var lastTriggerAt: CFTimeInterval
        var thumbnailFilename: String?
        var clipFilename: String?
    }

    // MARK: - Init

    /// Main-actor isolated because it reads the (main-actor) settings store to
    /// seed the capture queue's snapshot. The rest of the class is deliberately
    /// non-isolated so frame callbacks stay on the capture queue.
    @MainActor
    init(settings: SettingsStore, eventStore: EventStore) {
        self.settingsStore = settings
        self.eventStore = eventStore
        super.init()

        AppPaths.prepare()
        camera.sampleDelegate = self
        camera.audioDelegate = self

        camera.onVideoFormatChange = { [weak self] _ in
            guard let self, let dimensions = self.camera.orientedDimensions,
                  dimensions.height > 0 else { return }
            let ratio = CGFloat(dimensions.width) / CGFloat(dimensions.height)
            onMain { self.previewAspectRatio = ratio }
        }

        // Seed the capture queue's snapshot, then keep it in step with the UI.
        let initial = settings.settings
        camera.sessionQueue.async { [weak self] in
            self?.config = initial
            self?.recorder.prerollDuration = initial.prerollDuration
        }

        settings.$settings
            .receive(on: DispatchQueue.main)
            .sink { [weak self] newValue in
                // `receive(on:)` already put us on the main queue; this just
                // tells the compiler what the runtime already guarantees.
                MainActor.assumeIsolated { self?.applySettings(newValue) }
            }
            .store(in: &cancellables)
    }

    // MARK: - Session lifecycle

    /// Asks for camera access (and the microphone, if audio recording is on).
    @MainActor
    func requestPermissions() async {
        let granted: Bool
        switch CameraSession.cameraAuthorization() {
        case .granted: granted = true
        case .notDetermined: granted = await CameraSession.requestCameraAccess()
        case .denied: granted = false
        }
        cameraAuthorized = granted
        if !granted {
            errorMessage = "Camera access is off. Turn it on in Settings › SentryLens to monitor."
            return
        }

        if settingsStore.settings.recordAudio,
           CameraSession.microphoneAuthorization() == .notDetermined {
            _ = await CameraSession.requestMicrophoneAccess()
        }

        if settingsStore.settings.notificationsEnabled {
            await NotificationService.shared.requestAuthorization()
        }
    }

    /// Builds the capture graph if needed and starts previewing.
    @MainActor
    func startSession() {
        guard cameraAuthorized else { return }
        let settings = settingsStore.settings
        let wantsAudio = settings.recordAudio && CameraSession.microphoneAuthorization() == .granted

        camera.sessionQueue.async { [weak self] in
            guard let self else { return }
            do {
                try self.camera.configure(useFrontCamera: settings.useFrontCamera, includeAudio: wantsAudio)
                self.motionDetector.reset()
            } catch {
                onMain { self.errorMessage = error.localizedDescription }
                return
            }
            self.camera.start()
            onMain {
                self.isSessionRunning = true
                self.errorMessage = nil
            }
        }
    }

    /// Stops previewing. Any in-flight event is closed first so no clip is lost.
    @MainActor
    func stopSession() {
        disarm()
        camera.stop()
        isSessionRunning = false
    }

    // MARK: - Arming

    @MainActor
    func arm() {
        guard cameraAuthorized, !armState.isArmed else { return }
        guard !settingsStore.settings.isInert else {
            errorMessage = "Nothing is selected to detect. Turn on at least one trigger in Settings."
            return
        }
        errorMessage = nil

        let delay = Int(settingsStore.settings.armDelay.rounded())
        guard delay > 0 else {
            finishArming()
            return
        }

        armState = .arming(secondsRemaining: delay)
        armCountdown?.invalidate()
        armCountdown = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] timer in
            Task { @MainActor in
                guard let self else { timer.invalidate(); return }
                guard case .arming(let remaining) = self.armState else {
                    timer.invalidate()
                    return
                }
                if remaining <= 1 {
                    timer.invalidate()
                    self.finishArming()
                } else {
                    self.armState = .arming(secondsRemaining: remaining - 1)
                }
            }
        }
    }

    @MainActor
    func disarm() {
        armCountdown?.invalidate()
        armCountdown = nil
        armState = .disarmed
        liveDetections = []
        liveSceneLabels = []

        camera.sessionQueue.async { [weak self] in
            guard let self else { return }
            self.isArmedForFrames = false
            // Close cleanly rather than abandoning a half-written clip.
            self.closeOpenEvent(reason: "monitoring stopped")
        }
    }

    @MainActor
    func toggleArm() {
        armState == .disarmed ? arm() : disarm()
    }

    @MainActor
    private func finishArming() {
        armState = .armed
        camera.sessionQueue.async { [weak self] in
            guard let self else { return }
            // Fresh baseline: whatever the scene looks like now is "normal".
            self.motionDetector.reset()
            self.isArmedForFrames = true
        }
    }

    // MARK: - Camera controls

    @MainActor
    func toggleTorch() {
        torchOn.toggle()
        camera.setTorch(enabled: torchOn)
    }

    var hasTorch: Bool { camera.hasTorch }

    // MARK: - Settings changes

    @MainActor
    private func applySettings(_ newValue: MonitorSettings) {
        let audioAllowed = newValue.recordAudio && CameraSession.microphoneAuthorization() == .granted
        camera.setAudioEnabled(audioAllowed)

        camera.sessionQueue.async { [weak self] in
            guard let self else { return }
            let cameraChanged = self.config.useFrontCamera != newValue.useFrontCamera
            self.config = newValue
            self.recorder.prerollDuration = newValue.prerollDuration
            if cameraChanged {
                self.recorder.clearBuffers()
                self.motionDetector.reset()
                self.camera.switchCamera(useFrontCamera: newValue.useFrontCamera)
            }
        }
    }

    // MARK: - Frame processing (sessionQueue)

    private func process(video sampleBuffer: CMSampleBuffer) {
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let presentationTime = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        let now = CACurrentMediaTime()

        // Keep the pre-roll ring warm even while disarmed, so arming does not
        // cost us the first seconds of the first event.
        recorder.ingest(video: sampleBuffer)

        // Motion runs on every frame, armed or not: the settings screen shows a
        // live meter so sensitivity can be tuned against the actual scene.
        let motion = motionDetector.process(pixelBuffer: pixelBuffer)
        if now - lastMotionPublish >= motionPublishInterval {
            lastMotionPublish = now
            onMain { [weak self] in self?.motionScore = motion.score }
        }

        guard isArmedForFrames else { return }

        let threshold = config.motionThreshold
        let motionTriggered = config.detectMotion && motion.score >= threshold
        let hasOpenEvent = openEvent != nil

        // Vision is the expensive part, so gate it: run when something stirred,
        // when an event is already open, or on a slow heartbeat as a backstop.
        // A global change counts as stirring even though it scores zero — the
        // lights going on usually means somebody just walked in.
        let stirred = motion.score >= threshold * 0.5 || motion.isGlobalChange
        let dueForRun = now - lastVisionRun >= visionInterval
        let dueForHeartbeat = now - lastVisionRun >= visionHeartbeat
        let shouldRunVision = config.wantsSubjectDetection
            && ((stirred || hasOpenEvent) ? dueForRun : dueForHeartbeat)

        var detections: [VisionDetection] = []
        if shouldRunVision {
            lastVisionRun = now
            detections = analyzer.detect(
                in: pixelBuffer,
                options: VisionAnalyzer.Options(
                    detectPeople: config.detectPeople,
                    detectFaces: config.detectFaces,
                    detectAnimals: config.detectAnimals,
                    minimumConfidence: Float(config.minimumConfidence)
                )
            )
            let overlay = detections
            onMain { [weak self] in self?.liveDetections = overlay }
        }

        var triggeredKinds = Set(detections.map(\.kind))
        var peakConfidence = detections.map(\.confidence).max() ?? 0
        if motionTriggered {
            triggeredKinds.insert(.motion)
            peakConfidence = max(peakConfidence, motion.score)
        }

        if triggeredKinds.isEmpty {
            // Only expire an event once the cooldown has fully elapsed, so a
            // subject that briefly turns away does not split into two events.
            if let event = openEvent, now - event.lastTriggerAt >= config.eventCooldown {
                closeOpenEvent(reason: "cooldown")
            }
            return
        }

        if openEvent == nil {
            beginEvent(
                pixelBuffer: pixelBuffer,
                kinds: triggeredKinds,
                confidence: peakConfidence,
                motion: motion.score,
                now: now
            )
        } else {
            updateOpenEvent(
                kinds: triggeredKinds,
                confidence: peakConfidence,
                motion: motion.score,
                now: now
            )
        }

        if config.classifyScene, now - lastClassifyRun >= classifyInterval {
            lastClassifyRun = now
            let labels = analyzer.classify(pixelBuffer)
            if !labels.isEmpty {
                openEvent?.labels = mergeLabels(openEvent?.labels ?? [], labels)
                onMain { [weak self] in self?.liveSceneLabels = labels }
            }
        }

        // A single long event would otherwise produce one enormous file, so cap
        // the clip length. The next triggering frame opens a fresh event, which
        // gives us natural chaptering for sustained activity.
        if recorder.state == .recording,
           recorder.duration(at: presentationTime) >= config.maxClipDuration {
            closeOpenEvent(reason: "max clip length")
        }
    }

    // MARK: - Event lifecycle (sessionQueue)

    private func beginEvent(
        pixelBuffer: CVPixelBuffer,
        kinds: Set<DetectionKind>,
        confidence: Float,
        motion: Float,
        now: CFTimeInterval
    ) {
        let id = UUID()
        let startedAt = Date()

        let thumbnailFilename = "\(id.uuidString).jpg"
        let thumbnailURL = AppPaths.media(thumbnailFilename)
        let wroteThumbnail = thumbnailer.write(pixelBuffer, to: thumbnailURL)

        var clipFilename: String?
        if config.recordClips, let dimensions = camera.orientedDimensions {
            let name = "\(id.uuidString).mov"
            let started = recorder.begin(
                url: AppPaths.media(name),
                dimensions: dimensions,
                includeAudio: config.recordAudio && camera.isAudioAttached
            )
            if started { clipFilename = name }
        }

        openEvent = OpenEvent(
            id: id,
            startedAt: startedAt,
            kinds: kinds,
            peakConfidence: confidence,
            peakMotion: motion,
            frameCount: 1,
            labels: [],
            lastTriggerAt: now,
            thumbnailFilename: wroteThumbnail ? thumbnailFilename : nil,
            clipFilename: clipFilename
        )

        let event = DetectionEvent(
            id: id,
            startedAt: startedAt,
            endedAt: nil,
            kinds: kinds,
            peakConfidence: Double(confidence),
            peakMotionScore: Double(motion),
            frameCount: 1,
            sceneLabels: [],
            thumbnailFilename: wroteThumbnail ? thumbnailFilename : nil,
            clipFilename: nil  // filled in once the file is finalised
        )

        let notify = config.notificationsEnabled
        let withSound = config.alertSoundEnabled
        let isRecording = clipFilename != nil

        onMain { [weak self] in
            guard let self else { return }
            self.eventStore.add(event)
            self.activeEventID = id
            self.isRecordingClip = isRecording
            if notify {
                NotificationService.shared.postAlert(
                    for: event,
                    thumbnailURL: wroteThumbnail ? thumbnailURL : nil,
                    withSound: withSound
                )
            }
        }

        log.info("Event \(id.uuidString, privacy: .public) opened: \(kinds.map(\.rawValue).joined(separator: ","), privacy: .public)")
    }

    private func updateOpenEvent(
        kinds: Set<DetectionKind>,
        confidence: Float,
        motion: Float,
        now: CFTimeInterval
    ) {
        guard var event = openEvent else { return }
        event.kinds.formUnion(kinds)
        event.peakConfidence = max(event.peakConfidence, confidence)
        event.peakMotion = max(event.peakMotion, motion)
        event.frameCount += 1
        event.lastTriggerAt = now
        openEvent = event
    }

    private func closeOpenEvent(reason: String) {
        guard let event = openEvent else {
            // Nothing accumulating, but a clip could still be open if recording
            // was toggled off mid-event.
            if recorder.state == .recording {
                recorder.finish { _ in }
            }
            return
        }
        openEvent = nil

        let endedAt = Date()
        let id = event.id
        let kinds = event.kinds
        let peakConfidence = Double(event.peakConfidence)
        let peakMotion = Double(event.peakMotion)
        let frameCount = event.frameCount
        let labels = event.labels

        // Apply everything we know now; the clip filename lands separately once
        // the writer has actually closed the file.
        onMain { [weak self] in
            guard let self else { return }
            self.eventStore.update(id: id) { stored in
                stored.endedAt = endedAt
                stored.kinds = kinds
                stored.peakConfidence = peakConfidence
                stored.peakMotionScore = peakMotion
                stored.frameCount = frameCount
                stored.sceneLabels = labels
            }
            if self.activeEventID == id {
                self.activeEventID = nil
                self.isRecordingClip = false
                self.liveDetections = []
                self.liveSceneLabels = []
            }
        }

        if recorder.state == .recording {
            recorder.finish { url in
                let filename = url?.lastPathComponent
                onMain { [weak self] in
                    self?.eventStore.update(id: id) { $0.clipFilename = filename }
                    self?.eventStore.recalculateStorage()
                }
            }
        }

        log.info("Event \(id.uuidString, privacy: .public) closed (\(reason, privacy: .public))")
    }

    private func mergeLabels(_ existing: [String], _ incoming: [String]) -> [String] {
        var merged = existing
        for label in incoming where !merged.contains(label) {
            merged.append(label)
        }
        return Array(merged.prefix(6))
    }
}

// MARK: - Sample buffer delivery

extension DetectionPipeline: AVCaptureVideoDataOutputSampleBufferDelegate,
                             AVCaptureAudioDataOutputSampleBufferDelegate {
    /// Video and audio outputs share this selector; the output type tells them
    /// apart. Always called on `camera.sessionQueue`.
    func captureOutput(
        _ output: AVCaptureOutput,
        didOutput sampleBuffer: CMSampleBuffer,
        from connection: AVCaptureConnection
    ) {
        if output is AVCaptureAudioDataOutput {
            recorder.ingest(audio: sampleBuffer)
        } else {
            process(video: sampleBuffer)
        }
    }
}

private extension MonitorSettings {
    /// True when at least one Vision request is worth running.
    var wantsSubjectDetection: Bool {
        detectPeople || detectFaces || detectAnimals
    }
}
