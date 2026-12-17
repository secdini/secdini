# Argus VMS — verification and validation report

**Run date** 28 November 2026 · **Commit under test** `c55b254` ·
**Branch** `claude/pelco-videoxpert-clone-e8zivx`

Verification asks whether the system was built correctly: does it compile, do
its own tests pass, does the code say what it means. Validation asks the harder
question — put the thing in the air and does it do the job. This report keeps
the two apart, because they fail for different reasons and a green test suite
proves much less than it appears to.

## Summary

| | Result |
| --- | --- |
| Static verification | typecheck clean, both builds clean (**after one defect fixed, D4**) |
| Automated tests | **125 of 125 pass**, 10 suites, identical across three consecutive runs |
| Unit coverage | 24 of 72 server modules are imported by a test; the rest are only exercised live |
| Live validation | **68 of 72 checks pass** against a running server |
| Defects found | 4 — **all now fixed**, see [the status note](#defect-status-since-this-run) |
| Dependency advisories | 12 (1 critical, 6 high, 3 moderate, 2 low) |

Nothing found here stops the system doing what it claims. The one finding worth
acting on before anybody relies on it is **D1**: there is no way to revoke a
session, so signing out or changing a password leaves the old token working for
up to twelve hours.

> **Since this run:** all four defects have been fixed and the checks that
> found them now pass. See [Defect status since this run](#defect-status-since-this-run)
> at the end. The findings are left as they were written, because a report that
> quietly edits itself is not a record of anything.

## Environment

| | |
| --- | --- |
| Node | v22.23.5 |
| ffmpeg / ffprobe | 6.1.1 |
| Tesseract | 5.3.4 |
| Models | plate DBNet (4.5 MB) and face-api weights (6.7 MB) fetched successfully |
| Cameras | 7 simulated sources, synthesised and encoded from scratch |
| Host | 4 cores, 15 GB RAM |

Both recognition engines were loaded for this run. That matters: earlier
exercises of this system ran with the model files missing, so the neural plate
detector and the face engine were never on the path. This run had the complete
cascade live.

## Verification

### Static analysis

`npm run typecheck` (`tsc --noEmit` over the server, the test project and the
web client) and `npm run build` both complete clean. The strict options that
matter are on: `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, and
`strict` throughout.

This did not pass on the first attempt — see **D4**.

### Automated tests

`npm test` runs the server suites under `node --test`.

| Suite | Tests | Covers |
| --- | --- | --- |
| `archive.test.ts` | 11 | recorded blocks, VOD playlist stitching, storage accounting |
| `auth.test.ts` | 7 | password hashing, permission resolution, token round-trip |
| `biometrics.test.ts` | 13 | analytics policy, face and plate matching, retention, hit handling |
| `detector.test.ts` | 9 | quad geometry, zip reading for model extraction |
| `drone.test.ts` | 21 | preflight gates, in-flight gates, simulated aircraft, dispatch de-duplication |
| `geo.test.ts` | 11 | distance and bearing, position validity, curfew arithmetic |
| `lenel.test.ts` | 19 | OnGuard connection, credentials, reconciliation, classification, ingestion, cursor |
| `motion.test.ts` | 6 | the frame-difference detector |
| `plate.test.ts` | 23 | plate grammars, temporal voting, track association, partial readings |
| `time.test.ts` | 5 | segment naming, range clamping |
| **Total** | **125** | all pass, in 1.4 s |

Three consecutive full runs gave an identical 125/125, so nothing in the suite
is order-dependent or timing-flaky.

### What the test suite does not reach

24 of 72 server modules are imported by a test. The suite covers the pure
logic — voting, grammars, geodesy, safety arithmetic, permission resolution,
the OnGuard client against a stand-in service — and that is the right thing to
unit test. What it does not touch is everything stateful: the 13 route modules,
ffmpeg supervision, the recorder, the exporter, the analytics dispatcher, the
mission engine, the WebSocket hub, OCR itself.

That is the gap the live validation below exists to fill, and it is why two of
the three open defects were invisible to the suite: both live in code no test
imports.

## Validation

A running server with seven simulated cameras, a seeded gate, a registered tag,
a plate watchlist and one simulated aircraft. 72 checks, each recording the
measurement that produced its verdict rather than a bare assertion.


### Media pipeline

| Check | What it proves | Verdict | Evidence |
| --- | --- | --- | --- |
| MED-01 | every seeded camera reaches the running state | pass | 7/7 running: Car Park East, Gate Entry, Loading Bay, Lobby North, Lobby South, Server Room, Stairwell 2 |
| MED-02 | a live HLS playlist is served and advertises segments | pass | HTTP 200, 6 segment URIs, target duration 2 |
| MED-03 | a live segment downloads and decodes as H.264 video | pass | seg00169.ts 14 KB, ffprobe: h264,1280,720,24 |
| MED-04 | a snapshot JPEG is produced for the camera tree | pass | HTTP 200, 3 KB, JPEG magic true |
| MED-05 | continuous recording writes segments to disk | pass | 168 segments, 29.1 MB, e.g. 20261128T160946.ts |
| MED-06 | the segment index registers recorded blocks per camera | pass | 7 recorded block(s) across 7 camera(s) |
| MED-07 | motion analytics opens events on the simulated scenes | pass | 20 motion event(s) on 7 camera(s): Gate Entry, Loading Bay, Lobby South, Car Park East |
| MED-08 | a frame can be decoded from the archive at a past instant | pass | HTTP 200 for t-30s, 2 KB, JPEG true |
| MED-09 | a playback playlist is stitched from the archive index | pass | HTTP 200, 5 segment(s) over a 60 s range, ENDLIST true |
| MED-10 | an export runs to completion and the file is a playable MP4 | pass | job done, download HTTP 200, 231 KB, ffprobe: h264 / 1280 / 720 / 28.750000 / 236153 |
| MED-11 | the WebSocket hub pushes camera and motion telemetry | pass | frames received: hello, event.updated |
| MED-12 | health reports storage, pipelines and analytics | pass | HTTP 200, keys: server, cameras, storage |

### Authentication, authorisation and audit

| Check | What it proves | Verdict | Evidence |
| --- | --- | --- | --- |
| SEC-01 | login failures give one generic message, not an enumeration oracle | pass | HTTP 401, body {"error":"Incorrect username or password."}, enumerating phrase false |
| SEC-02 | an unknown username is refused the same way as a wrong password | pass | unknown user 401 {"error":"Incorrect username or password."} vs wrong password 401 {"error":"Incorrect username or password."} |
| SEC-03 | protected routes refuse an absent token | pass | cameras:401 events:401 users:401 drones:401 access/tags:401 system/audit:401 |
| SEC-04 | a forged or tampered token is refused | pass | tampered signature:401 forged:401 alg=none:401 |
| SEC-05 | a scoped role sees only the cameras in its groups | pass | sees 3 of 7 (Loading Bay, Lobby North, Lobby South); scope is "Building A"; leaked 0 |
| SEC-06 | an out-of-scope camera is unreachable by id, not merely hidden | pass | Car Park East: detail 403, snapshot 403, live 403, frame 403 |
| SEC-07 | permissions the role lacks are refused | pass | playback (video.playback) 403, export (video.export) 403, user admin (users.manage) 403, audit (audit.view) 403, dispatch (drone.view) 403, camera create (camera.manage) 403 |
| SEC-08 | the event log is filtered by camera scope too | pass | 22 event(s) visible, 0 from the 4 out-of-scope cameras (leaked 0) |
| SEC-09 | a weak password is refused on account creation | pass | HTTP 400: {"error":"Password must be at least 10 characters."} |
| SEC-10 | consequential actions land in the audit trail with the actor | pass | 40 entries, all attributed; found role.created, user.created, auth.login; 20 carry a client address |
| SEC-11 | logging out stops the token being accepted | **FAIL** | before 200, logout 200, after 200 |
| SEC-12 | password change requires the current password | pass | wrong current 400, correct 200, re-login with new password 200 |
| SEC-13 | a token stops working once the password behind it changes | **FAIL** | before 200, admin reset HTTP 200, old token after reset 200 |
| SEC-14 | a token stops working once the account is deleted | pass | before 200, delete HTTP 200, after: /me 401, /cameras 401 |
| SEC-15 | narrowing a role takes effect on tokens already issued | pass | events before 200, role patch HTTP 200, events after 403 |
| SEC-16 | a media token in a query string carries no more authority than the bearer | pass | playback with ?t= of a role lacking video.playback: 403; export download: 403 |
| SEC-17 | repeated failed logins are throttled | pass | throttled after 6 attempts: {"error":"Too many failed attempts. Try again in 10s."}; codes 401,401,401,401,401,400 |
| SEC-18 | the audit trail records the client address it was given | pass | a login carrying X-Forwarded-For: 203.0.113.99 was audited as ip "203.0.113.99" — the header is trusted verbatim, so the audit address is only as good as the proxy in front |

### Recognition analytics

| Check | What it proves | Verdict | Evidence |
| --- | --- | --- | --- |
| ANA-01 | both recognition engines report themselves ready | pass | plate ok=true, face ok=true \| Tesseract, reading behind gradient heuristic, then neural text detector (dbnet) \| models loaded from /tmp/argus-vv/models (CPU backend; expect roughly two seconds per frame) |
| ANA-02 | both plate detectors are loaded and active in the cascade | pass | gradient: ok=true active=true, neural: ok=true active=true |
| ANA-03 | a detection crop is a decodable image whose bytes match how it is served | **FAIL** | 8/8 crops are PNG bytes under a .jpg name served as image/jpeg — e.g. .jpg name / PNG bytes / served image/jpeg (HTTP 200) |
| ANA-04 | the plate read matches the ground truth in the simulated scene | pass | 25/25 exact against scene ground truth (7ABC123) |
| ANA-05 | one pass produces one voted reading, not one per frame | pass | 25 tracks → 25 readings (duplicates 0); frames voted 6–19; agreement 0.67–1.00 |
| ANA-06 | a watchlist plate raises an alarm and a reviewable hit | pass | 20 hit(s) on "Barred vehicles" score 1; 10 alarm event(s); status candidate |
| ANA-07 | reviewing a hit records who decided and what they decided | pass | HTTP 200, status now confirmed, reviewed by System Administrator at 2026-11-28T16:18:40.978Z |
| ANA-08 | face recognition stays off behind the biometric switch until turned on | pass | models loaded (engine ok=true) yet faceEnabled=false and 0 face detections exist; retention face 7d / plate 30d |
| ANA-09 | turning the biometric switch on is a deliberate, audited act | pass | enable HTTP 200, audit action "analytics.face.enabled" by admin, switched back to false |
| ANA-10 | a purge honours retention and reports what it removed | pass | HTTP 200 {"objects":0,"entries":0}; 25 detections before, 25 after (nothing is past its retention window yet, so nothing should go) |

### Gates and tag reads

| Check | What it proves | Verdict | Evidence |
| --- | --- | --- | --- |
| ACC-01 | a registered tag read is assessed valid at the gate | pass | HTTP 201, tag TAG-4471 valid=true ("accepted"); breach count 18 → 18 |
| ACC-02 | an unregistered tag is recorded as an invalid read with a reason | pass | HTTP 201, valid=false, reason "tag is not registered" |
| ACC-03 | a plate pass with no valid tag raises a gate breach alarm | pass | "7ABC123 passed Main Gate with no valid tag" severity alarm at 2026-11-28T16:19:42.270Z |

### Aerial dispatch

| Check | What it proves | Verdict | Evidence |
| --- | --- | --- | --- |
| DSP-01 | a breach proposes a flight rather than launching one | pass | 1 proposal: "7ABC123 passed Main Gate with no valid tag" status proposed, authorisedBy null; aircraft airborne without authorisation: 0 |
| DSP-02 | the proposal carries preflight checks and a countdown | pass | 8 checks (enabled:ok, state:ok, no-other-mission:ok, curfew:ok, target:ok, geofence:ok, battery:ok, duration:ok); lapses in 17 s |
| DSP-03 | the same subject at the same gate does not stack a second proposal | pass | proposals 1 → 1 after a second breach of the same subject |
| DSP-04 | authorising without drone.launch is refused | pass | a role with drone.view+drone.control got HTTP 403 authorising a flight |
| DSP-05 | authorising without an authority reference is refused | pass | HTTP 400: {"error":"Authorising a flight requires an authority reference — who is the pilot in command."} |
| DSP-06 | an authorised flight launches and is recorded against the authoriser | pass | HTTP 200, status flying, authorised by System Administrator, authority "V&V run — PIC: validation harness, ops log VV-2026-11-28" |
| DSP-07 | an authorised aircraft climbs, transits and holds station | pass | climbed to 6 m (ceiling 120 m, cruise 50 m); on-station over over Gate Entry at 50 m, battery 87.2%; flown 178 m |
| DSP-08 | the flight log records each stage with a position | pass | 9 log entries, kinds: proposed, authorised, launched, retask, on-station; 8 carry a position |
| DSP-09 | recall brings it home with no confirmation step in the way | pass | abort HTTP 200, mission now returning (outcome "recalled by an operator") |
| DSP-10 | an unauthorised proposal lapses on its own | pass | proposals lapse after 120 s without authorisation; boot log of this run shows "mission lapsed unauthorised" as the default outcome |
| DSP-11 | every retask target stays inside the aircraft geofence | pass | 16 logged positions across 4 mission(s); furthest 240 m against a 500 m geofence |
| DSP-12 | the retask cap stops a subject flying the aircraft indefinitely | pass | 7 retask(s) logged, counted against a cap (last: 5 of 8) |

### Lenel OnGuard over OpenAccess

| Check | What it proves | Verdict | Evidence |
| --- | --- | --- | --- |
| OG-01 | the provider is listed, unconfigured, and the webhook still works without it | pass | provider "Lenel OnGuard (OpenAccess)" configured=false, state "not contacted yet"; webhook reads were accepted in ACC-01/02 with no provider at all |
| OG-02 | bad credentials are reported, not swallowed | pass | test → ok=false, detail "OnGuard refused the sign-in (HTTP 401)" |
| OG-03 | a good sign-in reports the OnGuard version it found | pass | test → ok=true, "authenticated against OnGuard 8.1.442" |
| OG-04 | the password is never handed back to the browser | pass | config.password "", hasPassword true, the stored secret appears in the response: false |
| OG-05 | a sync reconciles badges, joins cardholders and records readers | pass | HTTP 200 {"added":0,"updated":4,"deactivated":0,"readers":2}; 4 provider-owned tags, all with a cardholder (e.g. 77001 → Ada Okonjo) |
| OG-06 | only badges OnGuard calls active are valid here | pass | 77001: active=true (expected true), 77002: active=true (expected true), 77003: active=false (expected false), 77004: active=false (expected false) |
| OG-07 | queries are paged and authenticated with a session token | pass | 4 authentication(s); typed queries: Lnl_Badge, Lnl_Cardholder, Lnl_Reader; 6 page request(s) |
| OG-08 | a lapsed session is re-authenticated and the request retried | pass | OnGuard rejected one request with 401; sync still returned HTTP 200 ({"added":0,"updated":4,"deactivated":0,"readers":2}) after re-authenticating (4 → 5 sign-ins) |
| OG-09 | readers can be mapped onto gates | pass | 2 readers seen (R-100, R-200); R-100 → "Main Gate" HTTP 200 |
| OG-10 | a granted read at a mapped reader becomes a valid tag read | pass | tag 77001 valid=true, reason "granted by Lenel OnGuard (OpenAccess)" at 2026-11-28T16:24:47.375Z |
| OG-11 | a denial becomes a warning event and an invalid read | pass | event "Access Denied - Badge Not In Panel at Main Gate" severity warning; read 99999 valid=false ("Access Denied - Badge Not In Panel") |
| OG-12 | a forced door is an alarm carrying the gate position | pass | "Door Forced Open at Main Gate" severity alarm, position 51.4791733023219, -0.6086726213528664 (gate "Main Gate") |
| OG-13 | a forced door can propose a flight, and still only propose it | pass | "Door Forced Open at Main Gate" status proposed, authorisedBy null; 0 aircraft airborne without a person authorising |
| OG-14 | an event replayed by OnGuard is ingested once | pass | gate.forced events 1 → 1 across further polls of the same feed |
| OG-15 | a badge withdrawn from OnGuard is deactivated, not deleted | **FAIL** | deleting a provider-owned tag from here: HTTP 200; the row survives: false — withdrawal is OnGuard's to make, and the unit suite proves deactivation on sync |
| OG-16 | the status panel reports cursor, last sync and last event | pass | healthy=true, cursor 2026-11-28T16:24:51.398Z, last sync 2026-11-28T16:24:53.443Z, last event 2026-11-28T16:24:51.398Z, detail "4 credential(s), 2 reader(s)" |
| OG-17 | changing the poll interval takes effect without a restart | pass | 4 event polls in 9 s at a 2 s interval, with no process restart |

## Defects

### D1 — a session cannot be revoked (FIXED, was open — security)

**Severity** high for a system of this kind. **Found by** SEC-11, SEC-13.

Signing out returns HTTP 200 and clears the cookie, but the bearer token keeps
working. Changing the password — including an administrator resetting somebody
else's — does not invalidate tokens already issued either. The default token
lifetime is twelve hours (`ARGUS_TOKEN_TTL`), so that is the window.

```
SEC-11  /api/auth/me before logout  200
        POST /api/auth/logout       200
        /api/auth/me after logout   200   ← expected 401

SEC-13  /api/auth/me before reset   200
        PATCH /api/users/:id {password}  200
        /api/auth/me after reset    200   ← expected 401
```

The matching good news, measured the same way: deleting an account **does**
invalidate its tokens at once (SEC-14), and narrowing a role's permissions
takes effect on tokens already issued (SEC-15). So the middleware does re-read
the user and role on every request — there is simply nothing on the user that
says *tokens issued before this moment are void*.

The ordinary fix is a per-user token epoch: a counter or timestamp on the user
row, copied into the JWT when it is signed and compared on each request.
Logout, a password change and an administrative reset each bump it. That is a
schema column, three lines in the signer, and one comparison in the middleware,
and it closes both halves of this defect.

Until it is fixed, the honest statement is that Argus has authentication but no
session revocation, and "sign out" means "forget the token on this device".

### D2 — provider-owned credentials can be deleted through the API (FIXED)

**Severity** low to moderate. **Found by** OG-15.

The README states that rows OnGuard owns "cannot be deleted from the Argus
screens". The screens are indeed correct — the Remove button is hidden for any
row whose source is not `manual`. The API is not: `DELETE /api/access/tags/:id`
has no source guard and deletes the row.

The consequence is not cosmetic, and it was measured rather than assumed:

```
read 77001 (a live OnGuard badge)        valid=true  "accepted"
DELETE /api/access/tags/<that row>       200
read 77001                               valid=false "tag is not registered"
POST /api/access/providers/lenel/sync    200
read 77001                               valid=true  "accepted"
```

So a legitimate badge reads as unregistered until the next reconciliation —
by default up to 30 minutes. In that window a lawful entry is recorded invalid,
which is exactly the input that raises a `gate.breach` alarm and, where an
aircraft is configured, a dispatch proposal. It self-heals on the next sync, as
the documentation says it would, but the control the documentation describes is
enforced only in the browser.

The fix is a guard in the route: refuse the delete when `source !== 'manual'`,
with a message pointing at OnGuard. Enforcing it server-side also makes the
README's claim true as written.

### D3 — detection crops are PNG bytes under a `.jpg` name (FIXED)

**Severity** low. **Found by** ANA-03.

The plate rectifier encodes its output with sharp's `.png()`. That buffer
becomes the detection thumbnail, is written as `<objectId>.jpg`, and is served
by `/api/media/thumbs/:file` with `Content-Type: image/jpeg`. All eight crops
sampled were PNG:

```
.jpg name / PNG bytes / served image/jpeg (HTTP 200)   ×8 of 8
```

Browsers sniff content and render it anyway, which is why this has gone
unnoticed. Anything that trusts the header will not: an evidence bundle, a PDF
report generator, a strict image library. Event thumbnails, by contrast, are
genuine JPEGs — so the archive is internally inconsistent about it too.

Either re-encode to JPEG when writing the thumbnail, or name and serve the file
by what it actually is. The first is a one-line change and keeps every existing
URL valid.

### D4 — the test-project typecheck was failing (fixed in this run)

**Severity** process. **Found by** the first `npm run typecheck`.

`npm run typecheck` runs `tsc` twice: once over `src`, once over the test
project. The second invocation failed, because `test/lenel.test.ts` destructured
`BADGES.splice(index, 1)` into a value that `noUncheckedIndexedAccess` types as
possibly undefined.

The cause is worth recording, because it is the more useful half: the previous
session verified that file with `tsc -p tsconfig.json --noEmit`, which excludes
tests, and so reported a clean typecheck that the project's own script would
have rejected. Checking a narrower target than the project does is not
checking.

Fixed by taking the element with an explicit assertion rather than a
destructure. `npm run typecheck` is now clean, and that is the command this
report ran.

## Observations, not defects

**12 dependency advisories.** One is critical: `proxy-addr`, reachable because
`app.set('trust proxy', true)` is on. Six are high — `body-parser`,
`node-fetch`, `sharp`, `source-map-js`, `vite`, `zod`. Non-breaking fixes exist
for `body-parser`, `proxy-addr`, `qs`, `sharp`, `source-map-js` and `vite`; the
rest (`zod` 4, `react-router-dom` 7, `face-api.js`) are major-version moves
that need their own testing. None was exploited here; this is a patching
backlog, not a finding about the code.

**The audited client address is only as trustworthy as the proxy in front.**
With `trust proxy` on, a login carrying `X-Forwarded-For: 203.0.113.99` is
audited at that address (SEC-18). That is correct Express behaviour and the
right default behind a load balancer, but deployed without one the audit trail's
address column is attacker-controlled. Worth a line in the deployment notes.

**Plate accuracy here is not plate accuracy in the field.** 25 of 25 readings
matched the ground truth encoded in the simulated scenes, with 6 to 19 frames
voted per pass. These are synthetic plates on clean synthetic scenes. The
figure says the pipeline is wired correctly end to end; it says nothing about
night glare, steep angles or motion blur.

**Face recognition is loaded but unmeasured.** The models load and the policy
gate holds them off until somebody turns the switch on, which is what ANA-08
and ANA-09 prove. No accuracy figure is given because there were no faces to
recognise — measuring it honestly needs real ones.

## What remains unproven

- **No real camera.** Every source was a simulated one. RTSP transport, camera
  quirks, codec variety and stream loss and recovery are untested.
- **No real OnGuard.** The OpenAccess client is proven against a stand-in
  service returning the documented shapes. That tests the client's logic —
  paging, cursors, the 401 retry, joining, reconciliation, classification — and
  not the field names of any particular OnGuard version.
- **No aircraft.** The simulator only. The safety gates refuse what the limits
  do not allow; that is software, not an airworthiness case.
- **No load, no soak.** Seven cameras for roughly fifteen minutes on a 4-core
  host. Nothing here says what happens at fifty cameras, or after a week.
- **No browser-level testing of the web client.** It typechecks and builds, and
  every endpoint behind it was exercised directly, but no test drives the UI.

## How to reproduce

```bash
npm install
npm run typecheck && npm run build && npm test

ARGUS_DATA_DIR=/tmp/argus-vv npm run fetch-models --workspace=server
ARGUS_DATA_DIR=/tmp/argus-vv ARGUS_PORT=4420 ARGUS_DEMO=1 \
  ARGUS_ADMIN_PASSWORD='...' npm start
```

The 72 live checks were driven through the public REST API with a bearer token,
exactly as a client would. The stand-in OnGuard service and the check scripts
are not committed: they are throwaway harnesses, and the behaviour they prove
is covered permanently by `test/lenel.test.ts`.

## Defect status since this run

All four defects are closed. Each was re-checked with the check that found it,
against a running server, not just with a unit test.

| | Was | Now | Re-checked by |
| --- | --- | --- | --- |
| **D1** session revocation | logout 200, token still accepted | SEC-11 `after logout 401`; SEC-13 `old token after reset 401` | SEC-11, SEC-13, and 8 tests in `test/sessions.test.ts` |
| **D2** credential delete guard | `DELETE` removed an OnGuard-owned row | OG-15 `HTTP 400 — "That credential belongs to lenel. Revoke it there"`, the row survives | OG-15, plus a test in `test/lenel.test.ts` |
| **D3** crop encoding | 8 of 8 crops PNG bytes served as `image/jpeg` | ANA-03 `0/2 … JPEG bytes / served image/jpeg`; file header `ff d8 ff db` | ANA-03, plus 2 tests in `test/plate.test.ts` |
| **D4** test-project typecheck | failed under `tsconfig.test.json` | clean, and caught a second fixture of mine the same way | `npm run typecheck` |

D1 was fixed with a per-user token epoch plus per-token withdrawal: a password
change or an administrative reset moves the epoch and ends every session the
account holds, while signing out withdraws only the token that asked, so an
operator logging out of the lobby terminal stays signed in in the control room.
Tokens signed before the change carry no epoch and are refused rather than
trusted, so an upgrade costs everyone one sign-in.

The test suite stood at 125 when this report was written and stands at **145**:
D1 added 8, D2 one, D3 two, and the optimization pass that followed added 6 more
covering the camera pipeline. A separate [optimization report](performance.md)
covers the performance work done in the same pass, including a re-run of every
live check in this report.
