# Argus VMS

A video management system for IP cameras: live wall, continuous recording,
motion analytics, timeline playback, evidence export, and role-based access —
the working parts of a commercial VMS in a stack you can read end to end.

It runs on ffmpeg and a single Node process. There is no agent to install on
the cameras, no cloud account, and no per-channel licence.

```
                      ┌───────────── one ffmpeg process per camera ─────────────┐
  RTSP camera ──────▶ │  decode ──┬──▶ live HLS          (2 s segments)         │ ──▶ browser
  (or a simulated     │           ├──▶ archive segments  (MPEG-TS, UTC-named)   │ ──▶ disk
   source, for demos) │           ├──▶ rolling JPEG      (camera tree, thumbs)  │
                      │           └──▶ 64×48 grey frames (motion analytics)     │ ──▶ events
                      └────────────────────────────────────────────────────────┘
```

---

## What it does

**Live.** Drag cameras from the tree onto a wall — 1, 4, 9, 16, or hero
layouts. Each tile shows stream state, a recording badge, a motion meter and,
for PTZ devices, a press-and-hold pan/tilt/zoom pad with presets. Layouts save
per user or shared with everyone.

**Recording.** Every enabled camera records continuously to timestamped MPEG-TS
segments. Motion-mode cameras record continuously too, then discard the quiet
stretches after a grace period — which is what gives their events pre-roll
instead of starting the clip once the subject is already mid-frame.

**Analytics.** ffmpeg hands the server a 64×48 greyscale copy of each stream at
4 fps. A frame-difference detector opens an event when enough of the grid
changes for long enough, and closes it after a quiet cooldown, so a subject who
briefly turns away doesn't get split into two records. A change across almost
the whole frame is the lights coming on, not a person: the detector rebaselines
instead of firing.

**Playback.** Scrub a timeline showing recorded blocks, events and bookmarks for
up to four cameras at once. Hovering the strip decodes the frame under the
cursor. Recorded video is served as a synthetic VOD playlist stitched from the
archive index, with a discontinuity marked wherever the camera was down.

**Evidence.** Shift-drag a range to export it. Stream copy keeps the camera's
own frames bit-for-bit; the annotated variant re-encodes with an absolute clock
burnt in. Clips can be collected into an investigation and exported together.

**Recognition.** Two engines ride the same pipeline. The plate reader localises
plates, rectifies the crop, runs OCR, and votes across the frames of a pass, so
one vehicle produces one reading rather than twenty guesses. Face recognition
matches against named watchlists and is off until somebody turns it on. Both
feed a searchable detection database with crops, and a hit raises an alarm.

**Gates and aerial dispatch.** A gate pairs a camera with the tag reader on the
same barrier. A plate read with no valid tag beside it is a breach, and a breach
can *propose* a flight — which a person then authorises, or does not. See
[Aerial dispatch](#aerial-dispatch).

**Access control.** Argus can take its credential register and its door events
from a Lenel OnGuard system over OpenAccess, so nobody retypes a badge list and
a forced door raises an alarm here as well as there. See
[Access control systems](#access-control-systems).

**Access.** Users hold a role; a role holds permissions and, optionally, a
camera scope limited to certain groups. A scoped operator cannot see cameras
outside their groups anywhere — not in the tree, the event log, the timeline, or
the media endpoints. Every consequential action lands in an audit trail.

**Retention.** Three levers, applied in order: per-camera age, motion-window
pruning, and a global storage ceiling that drops the oldest footage first. A
locked bookmark pins its footage against all three.

---

## Requirements

- Node 22.5 or later (the catalogue uses the built-in `node:sqlite`)
- ffmpeg and ffprobe 6 or later on `PATH`
- A browser that can decode H.264 — every mainstream one does
- `tesseract-ocr`, for plate reading
- For the neural plate detector and face recognition:
  `npm run fetch-models --workspace=server`, roughly 11 MB

```bash
# Debian/Ubuntu
sudo apt-get install -y ffmpeg tesseract-ocr
# macOS
brew install ffmpeg tesseract
```

## Running it

```bash
npm install
npm run build

# Six simulated cameras, so there is something to look at without hardware
ARGUS_DEMO=1 npm start
```

The server prints a generated administrator password on first boot — it is
shown once. Open <http://localhost:4300> and sign in.

Simulated cameras are synthesised and encoded from scratch, so they cost far
more CPU than real ones: a real H.264 camera is copied, not re-encoded.

For development, run the two halves separately:

```bash
npm run dev --workspace=server     # API + media on :4300
npm run dev --workspace=web        # Vite dev server on :5273, proxying /api
```

```bash
npm test          # motion detector, playlists, retention, auth
npm run typecheck # both workspaces
```

The last full verification and validation pass — what was measured, what passed,
the defects it found and what it could not prove — is in
[docs/verification-and-validation.md](docs/verification-and-validation.md), and
the optimization pass that followed it, with before and after figures, is in
[docs/performance.md](docs/performance.md).

## Adding a real camera

**Admin → Cameras → Add camera.** For most devices the only things that matter
are the RTSP URL and the credentials:

```
rtsp://192.168.1.64:554/Streaming/Channels/101      Hikvision
rtsp://192.168.1.64:554/cam/realmonitor?channel=1&subtype=0   Dahua
rtsp://192.168.1.64/axis-media/media.amp            Axis
```

Leave **Re-encode** off unless the camera's codec will not play — the pipeline
copies the camera's stream untouched, which is why a dozen cameras cost almost
no CPU. Turn it on for MJPEG or H.265 sources that browsers cannot decode.

For PTZ, choose ONVIF and give the device's PTZ service URL
(`http://<camera>/onvif/PTZ`). Argus talks ONVIF Profile S continuous-move with
a WS-Security digest, using the camera's own credentials. **Simulated** PTZ
moves a virtual head, which is what the demo cameras use.

## Configuration

Everything is environment variables; none are required.

| Variable | Default | What it does |
| --- | --- | --- |
| `ARGUS_PORT` | `4300` | HTTP + WebSocket port |
| `ARGUS_DATA_DIR` | `./data` | Catalogue, media, exports |
| `ARGUS_SEGMENT_SECONDS` | `15` | Archive segment length |
| `ARGUS_LIVE_SEGMENT_SECONDS` | `2` | Live HLS segment length |
| `ARGUS_MOTION_FPS` | `4` | Analytics frame rate |
| `ARGUS_STORAGE_QUOTA_GB` | `20` | Ceiling for recorded video |
| `ARGUS_RETENTION_SWEEP_SECONDS` | `300` | How often retention runs |
| `ARGUS_TOKEN_TTL` | `43200` | Session lifetime, seconds |
| `ARGUS_ADMIN_PASSWORD` | generated | First-boot administrator password |
| `ARGUS_DEMO` | — | `1` seeds simulated cameras, two of them reading plates |
| `ARGUS_ANALYTICS_FPS` | `2` | Frames per second offered to recognition |
| `ARGUS_ANALYTICS_WIDTH` | `960` | Width recognition runs at |
| `ARGUS_ANALYTICS_ALWAYS` | — | `1` analyses continuously instead of only during motion |
| `ARGUS_MODEL_DIR` | `<data>/models` | Face and plate detector weights |
| `ARGUS_PLATE_INFER_SIZE` | `640` | Longest side the plate network runs at |
| `ARGUS_PLATE_MODEL_URL` | — | Fetch the plate model from here instead of PyPI |
| `ARGUS_FFMPEG` / `ARGUS_FFPROBE` | `ffmpeg` / `ffprobe` | Binary locations |
| `ARGUS_JWT_SECRET` | generated | Overrides the persisted secret |

## Plate reading

Enable it per camera under **Admin → Cameras → Recognition**, and set the local
plate format if you know it.

Plates are found, rectified, read, and then voted on.

**Finding them.** Two detectors sit behind one interface. The **heuristic** needs
no model: characters on a plate are a dense run of vertical edges packed into a
short wide box, a signature that survives at resolutions where the characters
themselves are barely legible, so candidates come from smearing the horizontal
gradient sideways and filtering the blobs on plate geometry. The **network** is
DBNet (PP-OCRv4 detection) run on WebAssembly, which outlines text as
quadrilaterals rather than upright boxes.

**Rectifying them.** A quadrilateral means the plate's corners are known, so it
can be warped square before the recogniser sees it — a plate photographed from
the side is a trapezium, and OCR trained on flat text loses badly on that. The
warp lands the plate on a flat canvas with a quiet margin around it, because a
crop whose glyphs touch the edge makes the line segmenter invent characters at
the border.

**Reading them.** Tesseract with the character set restricted, then the
**format grammar**, which knows that position four of an `AAADDDD` plate cannot
be a letter and corrects the confusions OCR reliably makes — `O` for `0`, `I`
for `1`, `B` for `8` — counting anything else against the reading's confidence.

**Deciding.** Voting across the pass takes every frame the plate was visible in,
picks the reading with the most confidence-weighted support, then settles
individual characters among the readings that agree on the length. A single
frame that invents a character cannot decide the plate, and a partial read
caught as the car leaves the frame merges into the record it belongs to rather
than becoming a vehicle of its own.

### Which detector, and what the measurements say

The trained detector was added expecting it to beat the heuristic. On every
scene this repository can generate, it does not:

| Detector | Correct | Time per frame |
| --- | --- | --- |
| Heuristic | 12/12 | 117 ms |
| Network (DBNet) | 1/12 | 243 ms |
| Automatic (heuristic, then network) | 12/12 | 123 ms |

Twelve renderings: three plates at four viewing angles, with blur. The network
finds the plate and the warp is correct — the rectified crops are clean and
legible to the eye — but its regions hug the glyphs, and Tesseract reads those
worse than it reads the looser crop the heuristic produces.

Two honest caveats in opposite directions. The test scenes are synthetic and
high-contrast, which flatters a gradient detector: the heuristic gets no hard
case here, and the failure the network was meant to fix — a real plate at night,
at a steep angle, against clutter — is not something these scenes reproduce. And
a general text detector is not a plate detector; a network trained on plates
would very likely change this result.

So `auto`, the default, runs the heuristic first and only asks the network when
the heuristic comes back with nothing. On this evidence that is the only
defensible arrangement: the network can add a read, never remove one. Set
**Admin → Analytics → Plate detector** to *Network only* to measure it against
your own cameras, which is the measurement that actually matters.

The network needs its model: `npm run fetch-models --workspace=server` pulls it
(about 4.5 MB) out of a published Python wheel, which is a stable versioned home
for the weights. Plate reading works without it.

## Face recognition

Face recognition identifies people. It is **off until switched on**, and the
switch is deliberately not casual:

1. An administrator turns it on system-wide under **Admin → Analytics**, and the
   change is recorded in the audit trail against their account.
2. Each camera must be enabled separately, with a stated purpose — the server
   refuses the change without one.
3. A face watchlist needs a purpose of its own, and every enrolment needs an
   authority reference (a consent record, a case number, a policy) and an expiry
   date, which retention then enforces by deleting the template.

By default a face that matches nothing is never stored, so people who are not on
a list leave no biometric record behind. A camera can be set to keep a template
for everyone it sees, which is a much larger commitment and is labelled as one.

A match is a **candidate**, never an identification. It is shown with its score,
it says "possible match", and it stays a candidate until a person confirms or
rejects it. Confirmations, rejections, enrolments and searches are all audited.

Seeing video, searching plates and identifying people are three separate
permissions. The built-in Operator role holds the first two and not the third.

**What this does not do for you.** Face recognition is regulated very
differently depending on where the cameras are: notice and a lawful basis are
commonly required, consent sometimes is, and some jurisdictions restrict or
prohibit it outright in publicly accessible spaces. Nothing here checks any of
that. The switch, the purpose fields, the expiry dates and the audit trail exist
so that the answers are recorded and enforceable — not so that they can be
skipped.

**Performance.** Detection and embedding run on the CPU through face-api.js,
which measured about 2.2 seconds a frame on four cores here. That is fine for a
door with motion gating and far too slow for a busy forecourt; a real deployment
wants a GPU or a native ONNX runtime. Its accuracy is unverified in this
repository — there were no real faces to test against, and none were collected
to create some.

## Aerial dispatch

The first use this was built for: a vehicle passes the gate where the tag
readers are, no valid credential is presented, and somebody wants eyes on it.

**Detecting the breach.** A gate ties a camera to a position and a tag window.
The plate reader says a vehicle went through; the access control system posts
what its reader saw to `POST /api/access/reads`. A plate read with a valid tag
inside the window is an ordinary entry. One without is a `gate.breach` alarm.
The window is per gate, because a slow barrier and a fast-read lane need
different tolerances.

**Proposing a flight.** A breach raises a *proposal*: an aircraft, a target, a
reason, and the preflight checks, put in front of an operator with a countdown.
It lapses on its own if nobody takes it. The same vehicle passing the same gate
again does not raise a second one — it is the same decision.

**Authorising it.** Somebody holding `drone.launch` authorises, and must state
an authority: pilot in command, waiver, or operations log reference. Their name
and that reference are recorded against the flight. The preflight gates are
re-run at that moment, because an operator may have sat on the proposal long
enough for the answer to change.

**Flying it.** The aircraft climbs, transits, and holds station over the target.
While it is airborne, every tick re-checks whether it must break off: battery
against the cost of the return leg, position against the geofence, altitude
against the ceiling, elapsed time against the mission limit, and the command
link. Any one of them turns it for home. Recall is one click, available to
anyone with `drone.control`, with no confirmation step in the way.

**Following.** If the same plate is read again on another camera that has a
position, the mission is retasked there — bounded by the geofence, and by a cap
of eight retasks so a subject bouncing between two cameras cannot fly the
aircraft indefinitely. This is pursuit *by the camera network*, not onboard
vision tracking: the aircraft is sent to where a fixed camera last saw the
vehicle. It is worth being clear about that difference.

### What this deliberately does not do

There is no setting that launches an aircraft without a person authorising it.
In most jurisdictions a flight needs a remote pilot in command who is
answerable for it, and beyond-visual-line-of-sight operation needs specific
authorisation — a Part 107 waiver in the United States, a SORA-assessed
Specific-category authorisation in the EU, CAA equivalents in the UK. Remote ID
applies in both the US and EU. A system that launched on an alarm with nobody
accountable would not be one an operator could lawfully run, so the automation
stops at proposing.

The safety gates are honest software, not an airworthiness case. They will
refuse a flight the limits do not allow; they cannot make an aircraft safe.

### Aircraft support

Only the **simulator** is built in. It exists so the dispatch logic, the safety
gates and the operator screens can be exercised and tested without an airframe —
the same reason the camera pipeline has simulated sources. It climbs and
descends at fixed rates, cruises at its configured speed, drains a battery in
proportion to flying time, and recharges on the pad.

Real aircraft implement `DroneAdapter` (`server/src/drones/adapter.ts`), which is
six calls wide and maps onto MAVLink directly: `launch` is ARM plus
`MAV_CMD_NAV_TAKEOFF`, `goto` is `MAV_CMD_DO_REPOSITION`, `returnHome` is
`MAV_CMD_NAV_RETURN_TO_LAUNCH`, and telemetry comes from `GLOBAL_POSITION_INT`,
`BATTERY_STATUS` and `HEARTBEAT`. A DJI Dock implementation maps the same calls
onto its cloud API. Nothing here has been flown against real hardware.

A drone that streams RTSP is also just a camera to Argus: add it as one and it
records, plays back and runs analytics like any other.

## Access control systems

Argus works with no access control system at all: an operator can register tags
by hand, and any reader that can make an HTTP request can post what it saw to
`POST /api/access/reads`. Connecting a real system replaces the typing.

**Lenel OnGuard** is the one implemented, over **OpenAccess** — the REST service
OnGuard exposes. Configure it under *Admin → Access control*: the OpenAccess
host, the application id OnGuard issues for the client, a service account, and
optionally a directory. **Test connection** signs in and reports the OnGuard
version it found. Everything else runs on two timers: events are pulled every
few seconds, and the credential register is reconciled every few minutes.

**The register.** Badges are joined to their cardholders, so a tag in Argus
carries the name of the person it belongs to. A badge is valid here only if
OnGuard says its status is active and its deactivation date has not passed.
Rows OnGuard owns are marked as its own and cannot be deleted from the Argus
screens — revoking a badge is OnGuard's job, and a row deleted here would come
back on the next sync. A badge that disappears from OnGuard is **deactivated,
not deleted**, so the reads already recorded against it still make sense. Tags
an operator entered by hand are never touched by a sync.

**Readers.** OnGuard's readers are listed as they are seen and mapped onto
gates in the same screen. The mapping is what lets a door event land on the
right barrier — and, because a gate carries a position, what lets a forced door
be somewhere rather than nowhere.

**Events.** Each OnGuard event is classified from its description and turned
into what this system already understands:

| OnGuard says | Argus records |
| --- | --- |
| Access granted | a valid tag read at the mapped gate |
| Access denied, badge not in panel | a `gate.denied` warning and an invalid tag read |
| Door forced open | a `gate.forced` **alarm**, carrying the gate's position |
| Door held open | a `gate.held` event |

A valid read is what stops the plate reader calling an ordinary entry a breach.
A forced door is on the dispatch trigger list beside `gate.breach`, so it can
propose a flight — still with a person authorising it, as everywhere else.

Polling is cursor-based on the event timestamp, so a restart does not replay the
log, and events are de-duplicated by their OnGuard id in case the feed repeats
itself. On a cold start only the last five minutes are pulled: replaying a week
of door events into the alarm log helps nobody.

**What is verified, and what is not.** The client has never spoken to a real
OnGuard appliance. It is tested against a stand-in OpenAccess service that
returns the shapes OnGuard's API documents — sign-in and session tokens, the
401-and-retry path when a session lapses, paged `instances` queries for
`Lnl_Badge`, `Lnl_Cardholder`, `Lnl_Reader` and `Lnl_LoggedEvent`, and
timestamp-filtered event pulls. That proves the client's own logic: paging,
cursors, joining, reconciling, classification and ingestion. It does not prove
the field names match a particular OnGuard version. Every endpoint path and
type name is deliberately collected in one block at the top of
`server/src/access/providers/lenel.ts`, so correcting them against a real
installation is one edit rather than a search.

Another access control system is an `AccessProvider`
(`server/src/access/provider.ts`) — five calls: `configured`, `test`,
`credentials`, `readers`, `events`. Everything downstream is written against
that interface, not against OnGuard.

## How the pieces fit

**One process per camera, four sinks, one encoder.** Decoding a stream is the
expensive part, so it happens once. The same decode feeds live HLS, the archive,
the snapshot used by the tree, and the analytics tap. Cameras whose codec
already suits the browser are copied rather than re-encoded. Where a camera does
have to be re-encoded, live view and the archive want the same encoded stream,
so they are fed from one encoder through ffmpeg's `tee` rather than from an
encoder each — a third less CPU per transcoded camera, measured.

**Recognition runs in a worker thread.** Plate and face recognition are
WebAssembly, and WebAssembly does not yield: on the main thread, reading a plate
held the event loop for over 100 ms and reading a face for 1.4 seconds, during
which the server answered nothing at all. In a thread of its own it holds up
only itself. The engines are given their policy with each frame rather than
reading it, because a worker that reached for the catalogue would open a second
handle onto the same database file.

**The archive is files, the database is an index.** ffmpeg names each segment
with a UTC timestamp; a poller indexes files once a newer one exists, which is
the point at which the previous one is complete. Nothing rewrites video, so a
crash costs at most one segment and playback survives a lost database.

**Playback is a playlist, not a transcode.** Asking for a range builds an
`.m3u8` over the segments that overlap it, with real durations and
`EXT-X-PROGRAM-DATE-TIME` anchors. The browser seeks inside it; the server never
touches the video. The same trick makes export cheap: concatenate the segments,
trim the ends, copy the streams.

**Recognition follows motion, and never blocks video.** ffmpeg writes analytics
frames to a fifth output on file descriptor 3, which the server drains
continuously — a pipe left to fill would block ffmpeg's write and stall the
camera's live and recording outputs with it. Only the newest frame is kept, and
a single worker takes cameras round-robin, so a busy scene cannot crowd out the
others and a queue that cannot keep up simply misses frames.

**Camera scope is enforced server-side.** The tree, events, timeline, playlists,
segments, frames and exports each check the caller's scope. Hiding a camera in
the UI is a convenience; the API is where it is actually denied.

## Layout

```
ArgusVMS/
├── server/
│   ├── src/
│   │   ├── auth/       passwords, JWTs, permissions, request guards
│   │   ├── db/         schema, access helpers, first-boot bootstrap
│   │   ├── domain/     cameras, users, events, bookmarks, segment index
│   │   ├── events/     internal bus and the alarm rule engine
│   │   ├── access/     gate breach correlation, access control providers
│   │   ├── analytics/  dispatcher, worker thread and its protocol, tracks
│   │   │               and voting, plate reader, face engine, retention
│   │   │               and biometric policy
│   │   ├── drones/     adapter contract, simulator, safety gates, mission
│   │   │               engine and dispatch rules
│   │   ├── media/      ffmpeg supervision, motion, recorder, playlists,
│   │   │               exporter, PTZ
│   │   ├── routes/     the REST surface
│   │   └── ws/         WebSocket fan-out, filtered by permission and scope
│   └── test/           motion detector, playlists, retention, auth,
│                       sessions, camera pipeline, OnGuard client
└── web/
    └── src/
        ├── components/ video tile, camera tree, canvas timeline, PTZ pad
        ├── pages/      live, playback, events, bookmarks, investigations,
        │               admin, health
        └── store/      session, catalogue, toasts
```

## Interfaces

REST under `/api`, and a WebSocket at `/ws` carrying camera state, new and
updated events, motion levels for the cameras a client is watching, and export
progress. Media elements cannot set an `Authorization` header on the requests a
playlist triggers, so media endpoints also accept the token as `?t=`; every
segment URI in a playlist is stamped with it.

```
POST /api/auth/login                     GET  /api/timeline?cameraIds&from&to
GET  /api/cameras                        GET  /api/media/live/:id/index.m3u8
POST /api/cameras/:id/ptz/move           GET  /api/media/playback/:id/index.m3u8?from&to
GET  /api/events?types&severities        GET  /api/media/frame/:id.jpg?at=
POST /api/events/:id/ack                 POST /api/exports
GET  /api/bookmarks                      GET  /api/media/exports/:id/download
POST /api/investigations/:id/export      GET  /api/system/health
POST /api/access/reads                   GET  /api/drones
GET  /api/access/providers               POST /api/access/providers/:id/sync
PUT  /api/access/providers/lenel/config  PUT  /api/access/providers/:id/readers/:externalId
POST /api/drones/proposals               POST /api/drones/proposals/:id/authorise
POST /api/drones/missions/:id/abort      GET  /api/drones/missions/:id
```

## Known limits

- **Recording is only as reliable as the disk.** There is no failover recorder
  and no RAID awareness; the quota sweeper is what stops a full volume.
- **Motion detection is motion, not classification.** It says *something moved*,
  not *a person*. Wind in a tree fires it; tuning is per-camera sensitivity and
  nothing more.
- **Plate detection is heuristic by default.** A trained detector ships
  alongside it and is measured above; it did not win on the scenes available
  here. Steep angles, night glare and cluttered frames are still where a
  plate-specific network would be expected to earn its place.
- **Face recognition is CPU-bound and unvalidated here.** See above: seconds per
  frame without a GPU, and no accuracy figures, because measuring them honestly
  needs real faces.
- **Sessions end, but a signed token is still a bearer token.** A password
  change ends every session the account holds and signing out ends the one that
  asked, both enforced on the server. There is no per-request nonce, so a token
  stolen while it is live is usable until it is withdrawn or expires.
- **The OnGuard client has not met a real OnGuard.** It is proven against a
  stand-in OpenAccess service, which tests the client's logic and not the field
  names of any particular version. See
  [Access control systems](#access-control-systems).
- **No aircraft has ever flown this.** The mission engine, the safety gates and
  the screens are exercised against a simulator only. A real airframe needs a
  `DroneAdapter`, and everything about the flight envelope needs checking
  against the aircraft rather than against the model.
- **Pursuit is by camera network, not onboard tracking.** The aircraft is sent
  to where a fixed camera last saw the vehicle. Between cameras it knows
  nothing.
- **PTZ presets are stored positions, not device presets.** Argus recalls a
  preset by driving the head, so a camera's own preset table is untouched.
- **One node.** No clustering, no federation across sites, no failover between
  servers.
- **ONVIF is PTZ only.** Cameras are added by URL rather than discovered, and
  device event streams are not consumed.
- **Audio is recorded but not played back in the UI.** Tiles are muted; the
  track is in the archive and in exports.
