import Foundation
import AVFoundation
import UIKit
import os

/// Owns the `AVCaptureSession` and hands frames to a delegate on a private queue.
final class CameraSession: NSObject {
    enum Authorization {
        case notDetermined
        case granted
        case denied
    }

    enum SessionError: LocalizedError {
        case noCamera
        case cannotAddInput
        case cannotAddOutput

        var errorDescription: String? {
            switch self {
            case .noCamera: return "No usable camera on this device."
            case .cannotAddInput: return "The camera could not be attached to the capture session."
            case .cannotAddOutput: return "The capture session rejected the video output."
            }
        }
    }

    let session = AVCaptureSession()
    let previewLayer = AVCaptureVideoPreviewLayer()

    /// Serial queue that owns all session mutation *and* frame delivery, so
    /// configuration can never race with the sample-buffer callbacks.
    let sessionQueue = DispatchQueue(label: "com.secdini.sentrylens.session")

    weak var sampleDelegate: AVCaptureVideoDataOutputSampleBufferDelegate?
    weak var audioDelegate: AVCaptureAudioDataOutputSampleBufferDelegate?

    /// Called on the session queue whenever the video format changes.
    var onVideoFormatChange: ((CMFormatDescription?) -> Void)?

    private let log = Logger(subsystem: "com.secdini.sentrylens", category: "camera")
    private let videoOutput = AVCaptureVideoDataOutput()
    private let audioOutput = AVCaptureAudioDataOutput()

    private var videoInput: AVCaptureDeviceInput?
    private var audioInput: AVCaptureDeviceInput?
    private var rotationCoordinator: AVCaptureDevice.RotationCoordinator?
    private var previewRotationObservation: NSKeyValueObservation?
    private var captureRotationObservation: NSKeyValueObservation?

    private(set) var isConfigured = false
    private(set) var isAudioAttached = false

    override init() {
        super.init()
        previewLayer.session = session
        previewLayer.videoGravity = .resizeAspectFill
    }

    // MARK: - Permissions

    static func cameraAuthorization() -> Authorization {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: return .granted
        case .notDetermined: return .notDetermined
        default: return .denied
        }
    }

    static func microphoneAuthorization() -> Authorization {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: return .granted
        case .notDetermined: return .notDetermined
        default: return .denied
        }
    }

    static func requestCameraAccess() async -> Bool {
        await AVCaptureDevice.requestAccess(for: .video)
    }

    static func requestMicrophoneAccess() async -> Bool {
        await AVCaptureDevice.requestAccess(for: .audio)
    }

    // MARK: - Configuration

    /// Builds the capture graph. Safe to call repeatedly; later calls are no-ops.
    func configure(useFrontCamera: Bool, includeAudio: Bool) throws {
        guard !isConfigured else { return }

        session.beginConfiguration()
        defer { session.commitConfiguration() }

        // 1280x720 keeps Vision fast and clips small; a security camera does not
        // benefit much from 4K, and 4K would blow through storage in a day.
        session.sessionPreset = .hd1280x720

        guard let device = Self.device(front: useFrontCamera) else {
            throw SessionError.noCamera
        }

        let input = try AVCaptureDeviceInput(device: device)
        guard session.canAddInput(input) else { throw SessionError.cannotAddInput }
        session.addInput(input)
        videoInput = input

        videoOutput.alwaysDiscardsLateVideoFrames = true
        videoOutput.videoSettings = [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
        ]
        videoOutput.setSampleBufferDelegate(sampleDelegate, queue: sessionQueue)
        guard session.canAddOutput(videoOutput) else { throw SessionError.cannotAddOutput }
        session.addOutput(videoOutput)

        if includeAudio {
            attachAudioLocked()
        }

        configureRotation(for: device)
        lockFrameRate(on: device)
        isConfigured = true
    }

    /// Adds or removes the microphone without tearing the video graph down.
    func setAudioEnabled(_ enabled: Bool) {
        sessionQueue.async { [weak self] in
            guard let self, self.isConfigured, enabled != self.isAudioAttached else { return }
            self.session.beginConfiguration()
            if enabled {
                self.attachAudioLocked()
            } else {
                if let audioInput = self.audioInput {
                    self.session.removeInput(audioInput)
                    self.audioInput = nil
                }
                self.session.removeOutput(self.audioOutput)
                self.isAudioAttached = false
            }
            self.session.commitConfiguration()
        }
    }

    /// Swaps between the front and back camera, preserving everything else.
    func switchCamera(useFrontCamera: Bool) {
        sessionQueue.async { [weak self] in
            guard let self, self.isConfigured else { return }
            guard let device = Self.device(front: useFrontCamera),
                  let newInput = try? AVCaptureDeviceInput(device: device) else { return }

            self.session.beginConfiguration()
            if let existing = self.videoInput {
                self.session.removeInput(existing)
            }
            if self.session.canAddInput(newInput) {
                self.session.addInput(newInput)
                self.videoInput = newInput
            } else if let existing = self.videoInput, self.session.canAddInput(existing) {
                self.session.addInput(existing)  // put the old one back
            }
            self.session.commitConfiguration()

            self.configureRotation(for: device)
            self.lockFrameRate(on: device)
            self.onVideoFormatChange?(self.videoInput?.device.activeFormat.formatDescription)
        }
    }

    /// Video dimensions after rotation, which is what the recorder needs.
    var orientedDimensions: CMVideoDimensions? {
        guard let format = videoInput?.device.activeFormat.formatDescription else { return nil }
        let dims = CMVideoFormatDescriptionGetDimensions(format)
        let angle = videoOutput.connection(with: .video)?.videoRotationAngle ?? 0
        let isSideways = angle == 90 || angle == 270
        return isSideways
            ? CMVideoDimensions(width: dims.height, height: dims.width)
            : dims
    }

    // MARK: - Lifecycle

    func start() {
        sessionQueue.async { [weak self] in
            guard let self, self.isConfigured, !self.session.isRunning else { return }
            self.session.startRunning()
        }
    }

    func stop() {
        sessionQueue.async { [weak self] in
            guard let self, self.session.isRunning else { return }
            self.session.stopRunning()
        }
    }

    func setTorch(enabled: Bool) {
        sessionQueue.async { [weak self] in
            guard let device = self?.videoInput?.device, device.hasTorch else { return }
            do {
                try device.lockForConfiguration()
                device.torchMode = enabled ? .on : .off
                device.unlockForConfiguration()
            } catch {
                self?.log.error("Torch toggle failed: \(error.localizedDescription, privacy: .public)")
            }
        }
    }

    var hasTorch: Bool { videoInput?.device.hasTorch ?? false }

    // MARK: - Private

    private static func device(front: Bool) -> AVCaptureDevice? {
        let position: AVCaptureDevice.Position = front ? .front : .back
        let discovery = AVCaptureDevice.DiscoverySession(
            deviceTypes: [.builtInWideAngleCamera, .builtInDualWideCamera],
            mediaType: .video,
            position: position
        )
        return discovery.devices.first ?? AVCaptureDevice.default(for: .video)
    }

    /// Must be called inside a `beginConfiguration`/`commitConfiguration` pair.
    private func attachAudioLocked() {
        guard let device = AVCaptureDevice.default(for: .audio),
              let input = try? AVCaptureDeviceInput(device: device),
              session.canAddInput(input) else {
            log.warning("Microphone unavailable; continuing without audio.")
            return
        }
        session.addInput(input)
        audioInput = input

        audioOutput.setSampleBufferDelegate(audioDelegate, queue: sessionQueue)
        if session.canAddOutput(audioOutput) {
            session.addOutput(audioOutput)
            isAudioAttached = true
        } else {
            session.removeInput(input)
            audioInput = nil
        }
    }

    /// Keeps preview and captured frames upright regardless of how the phone is
    /// propped up, using the system's horizon-level rotation hints.
    ///
    /// Called on the session queue. Preview-layer mutation is bounced to the
    /// main thread because the layer is part of the view hierarchy; the capture
    /// connection stays on the session queue alongside the rest of the graph.
    private func configureRotation(for device: AVCaptureDevice) {
        let coordinator = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: previewLayer)
        rotationCoordinator = coordinator

        applyPreviewRotation(coordinator.videoRotationAngleForHorizonLevelPreview)
        applyCaptureRotation(coordinator.videoRotationAngleForHorizonLevelCapture)

        previewRotationObservation = coordinator.observe(
            \.videoRotationAngleForHorizonLevelPreview,
            options: [.new]
        ) { [weak self] _, change in
            guard let angle = change.newValue else { return }
            self?.applyPreviewRotation(angle)
        }

        captureRotationObservation = coordinator.observe(
            \.videoRotationAngleForHorizonLevelCapture,
            options: [.new]
        ) { [weak self] _, change in
            guard let angle = change.newValue else { return }
            self?.sessionQueue.async { self?.applyCaptureRotation(angle) }
        }
    }

    private func applyPreviewRotation(_ angle: CGFloat) {
        DispatchQueue.main.async { [weak self] in
            guard let connection = self?.previewLayer.connection,
                  connection.isVideoRotationAngleSupported(angle) else { return }
            connection.videoRotationAngle = angle
        }
    }

    private func applyCaptureRotation(_ angle: CGFloat) {
        guard let connection = videoOutput.connection(with: .video),
              connection.isVideoRotationAngleSupported(angle) else { return }
        // Changing this mid-clip would corrupt the recording's dimensions, so the
        // pipeline pauses rotation updates while a clip is open.
        connection.videoRotationAngle = angle
        if let front = videoInput?.device.position, front == .front {
            connection.isVideoMirrored = connection.isVideoMirroringSupported
        }
        onVideoFormatChange?(videoInput?.device.activeFormat.formatDescription)
    }

    /// Caps capture at 30fps. Higher rates only add heat and battery drain for a
    /// camera that is going to sit still for hours.
    private func lockFrameRate(on device: AVCaptureDevice) {
        do {
            try device.lockForConfiguration()
            let target = CMTime(value: 1, timescale: 30)
            if device.activeFormat.videoSupportedFrameRateRanges.contains(where: {
                $0.minFrameDuration <= target && target <= $0.maxFrameDuration
            }) {
                device.activeVideoMinFrameDuration = target
                device.activeVideoMaxFrameDuration = target
            }
            device.unlockForConfiguration()
        } catch {
            log.error("Frame rate lock failed: \(error.localizedDescription, privacy: .public)")
        }
    }
}
