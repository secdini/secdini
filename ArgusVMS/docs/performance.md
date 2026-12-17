# Argus VMS — optimization pass

**Date** 13 December 2026 · **From** `0a1ae28` · **Branch** `claude/pelco-videoxpert-clone-e8zivx`

Everything here was measured before it was changed, and measured again after.
Two of the four things I expected to matter did; one mattered far more than
expected, and one barely moved. All four are written down, including the one
that did not pay.

## Result

Seven simulated 1280×720 cameras, recording continuously, plate reading on two
of them, on a 4-core host. The same scenes and the same workload before and
after.

| | before | after | change |
| --- | --- | --- | --- |
| **Total CPU** (% of one core) | 152 | 111 | **−27%** |
| ffmpeg CPU | 139 | 99 | −28% |
| Node CPU, all threads | 14 | 12 | −13% |
| ffmpeg memory (peak RSS) | 1049 MB | 824 MB | −21% |
| Node memory (peak RSS) | 485 MB | 463 MB | −5% |
| `GET /api/cameras` p95 | 48.6 ms | 4.4 ms | −91% |
| **p99 of any request, face recognition on** | **1334 ms** | **5.5 ms** | **−99.6%** |
| Plate detections per minute | 2.23 | 2.48 | unchanged within noise |

Recognition output is unchanged: the same plates, read at the same confidence,
voted over the same number of frames. 145 tests pass, and the live validation
suite was re-run in full.

## Where the time actually went

The first measurement was of the whole running system rather than of a guess.

**Node was 87% idle.** A V8 CPU profile over four minutes of the baseline, with
both engines loaded, put 305 of 351 sampled seconds in `(idle)`. The busiest
non-idle entries were WebAssembly frames from OpenCV and ONNX, then `spawn`,
then module loading. Whatever was costing CPU, it was not JavaScript.

**ffmpeg was ten times more expensive than Node** — 139% of a core against 14%.
So that is where the work was.

## 1. One encoder instead of two — −28% ffmpeg CPU

Reading the generated command line showed `libx264` twice, with identical
settings, in the same process:

```
-c:v libx264 -preset veryfast ... -f hls     .../index.m3u8
-c:v libx264 -preset veryfast ... -f segment .../%Y%m%dT%H%M%S.ts
```

The architecture note said the expensive part happens once, and the *decode*
does. The encode did not: live view and the archive each ran their own, over
identical frames, producing identical MPEG-TS.

Measured directly, same scene, same 40 seconds, everything else held:

| | CPU for 40 s of video |
| --- | --- |
| Two encoders (as shipped) | 8.46 s |
| One encoder, teed to both muxers | 5.34 s |

Both produced the same four archive segments of the same durations
(16/14/16/4.58 s), the same seven live segments, the same codec and resolution,
and the same UTC segment naming.

The fix feeds both muxers from one encoder through ffmpeg's `tee`. It applies
only where the camera is actually being transcoded — a stream-copied camera has
no encoder to share, and muxing twice costs almost nothing, so those keep the
plain two-output form. A failed sink is still fatal, as before: an archive that
has quietly stopped writing is worse than a pipeline that visibly restarts and
says why.

This is not a demo-only saving. Stream-copied cameras were already cheap; the
cameras this helps are the ones the README tells you to turn transcoding on
for — MJPEG and H.265 sources a browser cannot decode.

## 2. Recognition off the main thread — p99 1334 ms → 5.5 ms

`GET /api/cameras` had a p95 of 48 ms against a p50 of 4 ms, which is not the
shape of a slow query. It is the shape of something else holding the thread.
Polling a trivial endpoint ten times a second found the stalls and put them
beside the log:

```
13:18:12.003   135 ms   ← GET /api/ping
13:18:12.002            ← [analytics] plate match: 7ABC123
```

Recognition ran synchronously on the main thread: OpenCV, ONNX and Tesseract
are WebAssembly, and WebAssembly does not yield. Reading a plate held the event
loop for 110–145 ms. With face recognition switched on it held it for **1.4
seconds at a time** — 54 of 845 requests over 100 ms, p99 1333 ms. For that
period the server answered nothing: not the API, not the playlists, not the
WebSocket.

Recognition now runs in a worker thread. The engines had to stop reading the
database to get there — a worker importing the catalogue would open a second
handle onto the same file and re-run its migrations — so what they used to read
from the policy (the detector choice, the biometric switch) is now passed in
with the frame. The face engine's switch is a required argument rather than a
defaulted one: the last check before a biometric template exists should not be
something a caller can forget.

| | p50 | p90 | p99 | max | requests over 100 ms |
| --- | --- | --- | --- | --- | --- |
| Before, plate only | 1.3 ms | 2.8 ms | 116 ms | 145 ms | 16 of 855 |
| Before, face on | 1.4 ms | 5.3 ms | **1334 ms** | 1406 ms | 54 of 845 |
| After, plate only | 1.3 ms | 2.1 ms | 6.1 ms | 29 ms | **0 of 884** |
| After, face on | 1.3 ms | 2.0 ms | 5.5 ms | 29 ms | **0 of 1180** |

The work still costs what it costs — the detection rate is unchanged — it just
no longer costs everyone else. A worker that dies is restarted, a frame that
takes longer than 30 s is dropped rather than retried, and a worker that cannot
start at all leaves the server running without recognition rather than not
running at all.

## 3. Face models load when the switch is on — and this barely mattered

The readiness probe called at startup loaded all three face networks, even
though the policy forbade the engine from running. Deferring that until the
biometric switch is on was obviously right, and I expected it to be worth
several hundred megabytes.

It was worth **31 MB** (485 → 454 MB in isolation). The models are small; the
resident memory is dominated by the OpenCV and ONNX WebAssembly runtimes and
sharp, not by face weights. The change is still correct — a system should not
load what it is forbidden to run, and it saves a few seconds of startup — but
the memory claim I expected to make was wrong, and the measurement is what says
so. The 21% memory saving in the table above is ffmpeg's, from the encoder that
is no longer there.

One thing it did break, briefly: an answer given without doing the work went
stale, so the Analytics screen kept saying the models would load "once the
switch is turned on" after the switch had been turned on. Readiness answers now
carry a `provisional` flag and get asked again.

## What I did not change

- **The analytics scale-down, snapshot and motion taps.** Together they are a
  small fraction of each pipeline, and the profile did not single them out.
- **Anything in the database layer.** Endpoint p50s are 1–4 ms and `listCameras`
  is two queries. There is nothing there to win yet.
- **The 909 kB web bundle.** Worth splitting, but it is load time rather than
  runtime, and it was not what this pass was asked to look at.
- **A second worker.** One worker is enough to keep the API clear; whether
  recognition throughput needs more than one thread is a question about camera
  count, and this host has four cores and seven cameras.

## Honest limits of these numbers

Seven synthetic cameras on one 4-core host, for four minutes a run. Simulated
sources are synthesised and encoded from scratch, so their absolute CPU is far
above a real H.264 camera's — the *ratio* the encoder change improves is what
transfers, not the figures. Nothing here was measured at fifty cameras, on
other hardware, or over days. The latency figures come from polling one trivial
endpoint, which measures the event loop rather than any endpoint's own work;
that is what they are for.
