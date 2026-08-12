# secdini

Two self-contained iOS apps:

- **SentryLens** — turn a spare iPhone into an on-device AI security camera.
  Described below.
- **[NightSign](NightSign/README.md)** — a full-screen flashing message board,
  for saying something across a room too loud and too dark to talk in.

---

# SentryLens

Turn a spare iPhone into an AI security camera. It watches a space you control,
recognises people, faces, and animals on-device, and records a clip with a few
seconds of pre-roll whenever something happens.

Nothing leaves the phone. There is no account, no server, and no upload.

---

## Responsible use

This app is built for monitoring spaces you control — your own home, room,
office, or property.

- **Tell the people who will be recorded.** Housemates, guests, cleaners,
  childcare, and staff should know the camera is there. Many jurisdictions
  require notice; some require consent from everyone recorded.
- **Audio is regulated more strictly than video.** Recording conversations often
  requires all-party consent. Audio is **off by default** for that reason.
- **Some places are off limits regardless of consent** — bathrooms, bedrooms,
  changing areas. Recording rules vary by country, state, and even by room.
- **The legal responsibility is yours.** Check what applies where you are before
  you arm the camera.

The app is deliberately **not** covert. A status indicator is on screen whenever
monitoring is active, and a `REC` badge appears whenever a clip is being
written. Neither can be suppressed, and there is no disguised or hidden mode.
This is a design decision, not an oversight.

A first-run screen states all of this and must be acknowledged before the camera
can be armed.

---

## Requirements

- Xcode 16 or later
- iOS 17.0 or later
- A physical device — the Simulator has no camera, so detection cannot run

## Build

```bash
open SentryLens/SentryLens.xcodeproj
```

Select your team under **Signing & Capabilities**, pick your device, and run.
The project uses Xcode's synchronized file groups, so new source files are
picked up automatically without touching the project file.

## Using it

1. Prop the phone up facing whatever you want watched, and plug it in — the
   screen has to stay awake for the camera to see anything, so this drains a
   battery fast.
2. Choose your triggers in **Settings** (people, faces, animals, raw motion).
3. Tune **motion sensitivity** against the live meter on the monitor screen.
   With the scene empty, note the resting reading and set the trigger just
   above it. The white tick on the meter marks the current threshold.
4. Tap the eye button to arm. There is a countdown (10s by default) so you can
   leave the frame before monitoring starts.
5. Detections appear under **Events** with a thumbnail, a clip, and what
   triggered them. Clips can be exported via the share sheet.

Monitoring only runs while the app is in the foreground. iOS suspends camera
access in the background, so backgrounding the app closes any open event
cleanly and stops the session.

---

## How it works

```
AVCaptureSession ──▶ video frames (720p30, capture queue)
                          │
                          ├──▶ ClipRecorder ring buffer  (always, for pre-roll)
                          │
                          ├──▶ MotionDetector            (every frame, cheap)
                          │         │
                          │         └── gates ──▶ VisionAnalyzer  (≤6 fps)
                          │                          person / face / animal
                          │                          + scene labels (0.5 fps)
                          │
                          └──▶ event state machine ──▶ EventStore  (disk)
                                                   └─▶ local notification
```

### Motion detection gates Vision

Every frame is downsampled to a 32×24 luma grid and compared against the
previous frame. This is allocation-free and runs at full frame rate. Vision —
which is far more expensive — only runs when that cheap check says something
stirred, when an event is already open, or on a 1 Hz heartbeat as a backstop.

A change affecting more than 80% of the grid is treated as a lighting shift
rather than a subject, so the detector rebaselines instead of firing an event
when the lights come on.

### Pre-roll

Frames are continuously pushed into a ring buffer sized to the pre-roll window
(3s by default), even while disarmed. When an event fires, the ring is flushed
into the clip ahead of the live frames, so recordings start with the approach
rather than with someone already mid-frame.

Flushing that backlog is self-pacing: buffers go into a pending queue, and each
new frame drains as much of it as the encoder will accept. A frame is never
appended ahead of anything still pending, which is what keeps presentation
timestamps monotonic.

### Events

An event opens on the first trigger and stays open until the cooldown elapses
with nothing detected, so a subject who briefly turns away doesn't get split
into two records. Sustained activity is chaptered at the maximum clip length.

### Threading

Two isolation domains, one bridge:

- **Capture queue** (`CameraSession.sessionQueue`) — session configuration,
  frame delivery, motion, Vision, recording, and the event state machine.
- **Main actor** — all `@Published` UI state, `EventStore`, `SettingsStore`.

`onMain` is the only crossing. It uses `DispatchQueue.main.async` rather than
`Task { @MainActor }` because event lifecycle changes are ordered: the UI must
never see an event closed before it was opened, and `Task` does not guarantee
FIFO ordering.

Settings are a value type. The capture queue holds its own snapshot, refreshed
by a Combine subscription, so it never reads state the UI is mid-way through
mutating.

---

## Layout

```
SentryLens/SentryLens/
├── SentryLensApp.swift        Composition root
├── Models/
│   ├── DetectionEvent.swift   Event record + detection kinds
│   └── MonitorSettings.swift  Settings value type + persistence
├── Capture/
│   ├── CameraSession.swift    AVCaptureSession, rotation, torch
│   └── ClipRecorder.swift     AVAssetWriter with pre-roll ring buffer
├── Vision/
│   ├── MotionDetector.swift   Frame-difference grid
│   ├── VisionAnalyzer.swift   Vision requests
│   └── DetectionPipeline.swift Orchestration + event state machine
├── Services/
│   ├── EventStore.swift       Event index and media on disk
│   ├── Thumbnailer.swift      Frame → JPEG
│   └── NotificationService.swift  Local alerts
├── Views/
└── Support/
```

## Storage

Events live in the app's Application Support container, excluded from backups.
Old ones are purged at launch according to the retention setting (14 days by
default), and orphaned media left behind by a crash mid-recording is swept at
the same time. Current usage is shown in Settings.

## Known limits

- **Foreground only.** iOS does not permit background camera capture, so the
  app has to stay on screen with the display awake.
- **No remote viewing.** There is no companion app or web view — checking
  footage means picking up the phone. This falls out of the no-server design.
- **Vision has no vehicle detector.** People, faces, and animals have dedicated
  requests; cars and packages only show up via the scene-label classifier,
  which tags events rather than triggering them.
- **Fixed camera assumed.** The motion detector rebaselines on large global
  changes, so a phone that gets bumped recovers, but a handheld phone will
  trigger constantly.
