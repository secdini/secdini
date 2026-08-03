import Foundation
import AVFoundation
import CoreMedia
import os

/// Writes event clips, including a few seconds of footage from *before* the
/// event fired.
///
/// Every frame is pushed through `ingest`. While idle those frames land in a
/// ring buffer sized to the pre-roll window; when `begin` is called the ring is
/// flushed into the file ahead of the live frames, so a clip starts with the
/// approach rather than with someone already in shot.
///
/// Not thread-safe: confined to `CameraSession.sessionQueue`.
final class ClipRecorder {
    enum State {
        case idle
        case recording
        case finishing
    }

    private let log = Logger(subsystem: "com.secdini.sentrylens", category: "recorder")

    private(set) var state: State = .idle
    private(set) var clipStartTime: CMTime = .invalid
    private(set) var outputURL: URL?

    /// How much history to keep for the pre-roll, in seconds.
    var prerollDuration: TimeInterval = 3

    private var writer: AVAssetWriter?
    private var videoInput: AVAssetWriterInput?
    private var audioInput: AVAssetWriterInput?

    private var videoRing: [CMSampleBuffer] = []
    private var audioRing: [CMSampleBuffer] = []

    /// Buffers accepted for this clip but not yet swallowed by the encoder.
    /// Draining these before any newer frame is what keeps PTS order valid.
    private var pendingVideo: [CMSampleBuffer] = []
    private var pendingAudio: [CMSampleBuffer] = []

    private var audioFormat: CMFormatDescription?

    /// Backpressure ceiling. Beyond this the oldest frames are dropped rather
    /// than letting a slow encoder grow the queue without bound.
    private let maxPendingFrames = 240

    // MARK: - Frame intake

    func ingest(video sampleBuffer: CMSampleBuffer) {
        switch state {
        case .idle:
            videoRing.append(sampleBuffer)
            trimRing(&videoRing)
        case .recording:
            enqueue(sampleBuffer, into: &pendingVideo)
            drainVideo()
        case .finishing:
            break
        }
    }

    func ingest(audio sampleBuffer: CMSampleBuffer) {
        if audioFormat == nil {
            audioFormat = CMSampleBufferGetFormatDescription(sampleBuffer)
        }
        switch state {
        case .idle:
            audioRing.append(sampleBuffer)
            trimRing(&audioRing)
        case .recording:
            // Audio recorded before the clip's start time would be rejected.
            guard clipStartTime.isValid,
                  CMSampleBufferGetPresentationTimeStamp(sampleBuffer) >= clipStartTime else { return }
            enqueue(sampleBuffer, into: &pendingAudio)
            drainAudio()
        case .finishing:
            break
        }
    }

    // MARK: - Clip lifecycle

    /// Opens a new clip. Returns false if a clip is already open or setup failed.
    @discardableResult
    func begin(url: URL, dimensions: CMVideoDimensions, includeAudio: Bool) -> Bool {
        guard state == .idle else { return false }
        guard dimensions.width > 0, dimensions.height > 0 else {
            log.error("Refusing to start a clip with zero dimensions.")
            return false
        }

        do {
            let writer = try AVAssetWriter(outputURL: url, fileType: .mov)

            let videoSettings: [String: Any] = [
                AVVideoCodecKey: AVVideoCodecType.h264,
                AVVideoWidthKey: Int(dimensions.width),
                AVVideoHeightKey: Int(dimensions.height),
                AVVideoCompressionPropertiesKey: [
                    AVVideoAverageBitRateKey: 3_500_000,
                    AVVideoMaxKeyFrameIntervalKey: 30,
                    AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel
                ]
            ]
            let video = AVAssetWriterInput(mediaType: .video, outputSettings: videoSettings)
            video.expectsMediaDataInRealTime = true
            guard writer.canAdd(video) else {
                log.error("Asset writer rejected the video input.")
                return false
            }
            writer.add(video)

            var audio: AVAssetWriterInput?
            if includeAudio {
                let audioSettings: [String: Any] = [
                    AVFormatIDKey: kAudioFormatMPEG4AAC,
                    AVNumberOfChannelsKey: 1,
                    AVSampleRateKey: 44_100,
                    AVEncoderBitRateKey: 64_000
                ]
                let input = AVAssetWriterInput(
                    mediaType: .audio,
                    outputSettings: audioSettings,
                    sourceFormatHint: audioFormat
                )
                input.expectsMediaDataInRealTime = true
                if writer.canAdd(input) {
                    writer.add(input)
                    audio = input
                }
            }

            // The clip begins at the oldest pre-roll frame we still hold.
            let prerollFrames = prerolledVideoFrames()
            guard let firstPTS = prerollFrames.first.map(CMSampleBufferGetPresentationTimeStamp) else {
                log.error("No buffered video to start a clip from.")
                return false
            }

            guard writer.startWriting() else {
                log.error("startWriting failed: \(writer.error?.localizedDescription ?? "unknown", privacy: .public)")
                return false
            }
            writer.startSession(atSourceTime: firstPTS)

            self.writer = writer
            self.videoInput = video
            self.audioInput = audio
            self.outputURL = url
            self.clipStartTime = firstPTS
            self.state = .recording

            pendingVideo = prerollFrames
            pendingAudio = audioRing.filter {
                CMSampleBufferGetPresentationTimeStamp($0) >= firstPTS
            }
            videoRing.removeAll(keepingCapacity: true)
            audioRing.removeAll(keepingCapacity: true)

            drainVideo()
            drainAudio()
            return true
        } catch {
            log.error("Could not create asset writer: \(error.localizedDescription, privacy: .public)")
            return false
        }
    }

    /// Closes the clip. `completion` runs on an arbitrary queue with the finished
    /// file URL, or nil if the clip could not be written.
    func finish(completion: @escaping (URL?) -> Void) {
        guard state == .recording, let writer, let videoInput else {
            completion(nil)
            return
        }

        state = .finishing

        // Give the encoder a brief window to accept whatever is still queued.
        // Bounded so a stalled encoder cannot wedge the capture queue.
        let deadline = Date().addingTimeInterval(0.5)
        while (!pendingVideo.isEmpty || !pendingAudio.isEmpty) && Date() < deadline {
            drainVideo()
            drainAudio()
            if !pendingVideo.isEmpty || !pendingAudio.isEmpty {
                Thread.sleep(forTimeInterval: 0.01)
            }
        }

        let droppedVideo = pendingVideo.count
        if droppedVideo > 0 {
            log.warning("Dropped \(droppedVideo) queued frames while closing the clip.")
        }

        videoInput.markAsFinished()
        audioInput?.markAsFinished()

        let url = outputURL
        writer.finishWriting { [weak self] in
            let succeeded = writer.status == .completed
            if !succeeded {
                self?.log.error("Clip write failed: \(writer.error?.localizedDescription ?? "unknown", privacy: .public)")
            }
            completion(succeeded ? url : nil)
        }

        reset()
    }

    /// Abandons an in-flight clip and deletes the partial file.
    func cancel() {
        guard state == .recording, let writer else { return }
        state = .finishing
        writer.cancelWriting()
        if let outputURL {
            try? FileManager.default.removeItem(at: outputURL)
        }
        reset()
    }

    func duration(at time: CMTime) -> TimeInterval {
        guard clipStartTime.isValid, time.isValid else { return 0 }
        return CMTimeGetSeconds(CMTimeSubtract(time, clipStartTime))
    }

    /// Drops buffered history — used when the camera flips or monitoring stops.
    func clearBuffers() {
        videoRing.removeAll(keepingCapacity: true)
        audioRing.removeAll(keepingCapacity: true)
    }

    // MARK: - Private

    private func reset() {
        writer = nil
        videoInput = nil
        audioInput = nil
        outputURL = nil
        clipStartTime = .invalid
        pendingVideo.removeAll(keepingCapacity: true)
        pendingAudio.removeAll(keepingCapacity: true)
        videoRing.removeAll(keepingCapacity: true)
        audioRing.removeAll(keepingCapacity: true)
        state = .idle
    }

    /// Everything in the ring within the pre-roll window of the newest frame.
    private func prerolledVideoFrames() -> [CMSampleBuffer] {
        guard let newest = videoRing.last else { return [] }
        let cutoff = CMTimeSubtract(
            CMSampleBufferGetPresentationTimeStamp(newest),
            CMTime(seconds: prerollDuration, preferredTimescale: 600)
        )
        return videoRing.filter { CMSampleBufferGetPresentationTimeStamp($0) >= cutoff }
    }

    private func trimRing(_ ring: inout [CMSampleBuffer]) {
        guard let newest = ring.last else { return }
        let cutoff = CMTimeSubtract(
            CMSampleBufferGetPresentationTimeStamp(newest),
            CMTime(seconds: prerollDuration, preferredTimescale: 600)
        )
        while let oldest = ring.first,
              CMSampleBufferGetPresentationTimeStamp(oldest) < cutoff {
            ring.removeFirst()
        }
    }

    private func enqueue(_ buffer: CMSampleBuffer, into queue: inout [CMSampleBuffer]) {
        if queue.count >= maxPendingFrames {
            queue.removeFirst()
        }
        queue.append(buffer)
    }

    private func drainVideo() {
        guard let input = videoInput else { return }
        while let next = pendingVideo.first, input.isReadyForMoreMediaData {
            pendingVideo.removeFirst()
            if !input.append(next) {
                log.error("Video append rejected: \(self.writer?.error?.localizedDescription ?? "unknown", privacy: .public)")
                return
            }
        }
    }

    private func drainAudio() {
        guard let input = audioInput else {
            pendingAudio.removeAll(keepingCapacity: true)
            return
        }
        while let next = pendingAudio.first, input.isReadyForMoreMediaData {
            pendingAudio.removeFirst()
            if !input.append(next) {
                log.error("Audio append rejected: \(self.writer?.error?.localizedDescription ?? "unknown", privacy: .public)")
                return
            }
        }
    }
}
