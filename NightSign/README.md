# NightSign

Type a message, hold the phone up, and let the screen say it for you. Built for
rooms too loud and too dark to talk in — finding your friends, flagging someone
down at the bar, saying the one thing that will not survive being shouted.

Nothing leaves the phone. There is no account, no server, and no upload.

---

## Safety

Bright, flashing light is the whole point of this app, which is exactly why it
has limits built into it rather than bolted on.

- **Flashing light can trigger seizures.** Photosensitive epilepsy is uncommon
  but real, and a club is where it gets provoked. The flash rate is capped at
  **three per second** — the boundary that published guidance (WCAG 2.3.1, and
  the broadcast rules that follow the same research) treats as the risk
  threshold. The slider stops there and the renderer clamps again on read, so a
  value from a modified build cannot get past it either.
- **Reduce Motion is honoured.** With it on, the flashing modes render as a slow
  fade instead, and the composer says so.
- **Pulse never goes fully dark.** It runs at half the chosen rate and floors at
  22% opacity, so it is a fade rather than a blink.
- **Don't aim it at a face.** At full brightness in a dark room this is dazzling
  from a metre away.
- **The venue's rules win.** Plenty of clubs don't want phones out on the floor.

A first-run screen states all of this and must be acknowledged before the
composer opens.

---

## Requirements

- Xcode 16 or later
- iOS 17.0 or later
- Works in the Simulator, though brightness boosting only does anything on a
  real device

## Build

```bash
open NightSign/NightSign.xcodeproj
```

Select your team under **Signing & Capabilities**, pick your device, and run.
The project uses Xcode's synchronized file groups, so new source files are
picked up automatically without touching the project file.

## Using it

1. Type the message. Short reads further — "BAR" beats "I am at the bar".
2. Pick a movement: **Steady**, **Flash**, **Invert**, **Pulse**, or **Scroll**.
   The preview at the top is the real renderer, not an impression of it, so the
   timing and colours can be settled before your arm is in the air.
3. Pick colours. Every built-in pair clears a 7:1 contrast ratio; **Blackout**
   (black on white) throws the most light, **Snow** is the classic.
4. **Sideways text** is on by default — the message runs along the long edge, so
   a phone held upright still gets the full diagonal of the screen.
5. Tap **Show sign**. The screen goes to full brightness and stops sleeping.
   Tap once to bring the Done button back; it hides itself again after four
   seconds.

Messages land in **Recent** once shown, with the styling they were shown with,
so tomorrow night is one tap.

---

## How it works

```
message + SignStyle
        │
        ├──▶ TextFitter        binary search for the largest point size that fits
        │
        └──▶ SignCanvas
                 ├── .steady            no schedule, never redraws
                 ├── .flash / .alternate  TimelineView(.periodic)   2 redraws/cycle
                 ├── .pulse               TimelineView(.animation)  frame-synced fade
                 └── .scroll              TimelineView(.animation)  ticker
```

### Text is measured, not guessed

SwiftUI can shrink text to fit but it cannot grow it, and a sign that does not
fill the glass is a sign nobody reads across a room. So `TextFitter`
binary-searches the point size whose wrapped layout is the largest that still
fits, measuring with UIKit's `boundingRect` against the same rounded system font
the sign draws with — rounded metrics are wider than the default, and measuring
one while drawing the other overflows on long words.

A line box is always taller than its point size, which gives the search a safe
upper bound of 1.4× the container height regardless of how short the message is.
The result is trimmed by 3% to absorb the difference between UIKit's line
breaking and SwiftUI's, and `minimumScaleFactor` stays on underneath as a
backstop for what that does not cover, such as a single word longer than the
screen. Fitting is pure, and it is called from a view body that re-runs up to six
times a second, so results are memoised.

### Timing comes from the clock

No `Timer`, no implicit animation, no accumulating offset. Each mode picks a
`TimelineView` schedule and derives its state from the date it is handed:

- **Flash and Invert** use `.periodic`, which wakes only on the transitions —
  two redraws per cycle instead of one per display refresh.
- **Pulse and Scroll** use `.animation`, which is frame-synced, because a fade
  stepping at 4 Hz looks like a stutter.
- **Steady** has no schedule at all.

Because positions and phases are computed from elapsed time rather than
accumulated per frame, a dropped frame shifts nothing: the sign is wherever the
clock says it should be.

### The ticker

Scroll draws as many repeats of the message as it takes to cover the screen,
spaced by the text width plus a gap, marching left at a constant number of screen
widths per second. The repeats are wider than the screen, and a `ZStack` sized by
an oversized child would centre them — dragging every position left by half the
overflow — so the row is pinned to the leading edge with an `overlay` instead.

### Sideways

With **Sideways text** on, the sign is laid out in a box with its width and
height swapped and then rotated 90°. Fitting and scrolling therefore work in
message space and never need to know how the phone is being held.

### Brightness

The panel is driven to 100% while a sign is up and put back on the way out —
dismissal, backgrounding, and app switching all restore it. A phone left at full
brightness in a dark room is blinding to its owner and is the fastest way to lose
the rest of the night's battery.

---

## Layout

```
NightSign/NightSign/
├── NightSignApp.swift          Composition root
├── Models/
│   ├── SignStyle.swift         Modes, weights, timing, and the rate cap
│   ├── SignPalette.swift       Codable colours and the built-in pairs
│   ├── SignMessage.swift       A message plus the style it was shown with
│   └── SignSettings.swift      Preferences value type + persistence
├── Display/
│   ├── SignCanvas.swift        The renderer, full screen and preview alike
│   └── TextFitter.swift        Size-to-fill measurement
├── Services/
│   ├── MessageStore.swift      Recents on disk
│   └── ScreenBrightness.swift  Boost and restore
├── Views/
│   ├── RootView.swift
│   ├── ComposerView.swift      Write it, dress it, preview it
│   ├── SignView.swift          Full-screen presentation and its chrome
│   ├── RecentMessagesView.swift
│   └── SafetyNoticeView.swift  First-run gate and the notice itself
└── Support/
    ├── AppPaths.swift
    └── Theme.swift             Composer chrome only — never the sign
```

## Storage

Recent messages are a small JSON file in the app's Application Support
container, capped at 40 entries. They are the user's own words rather than bulky
generated media, so unlike SentryLens's clips they are left in the backup set.
Preferences — the last style and the last thing typed — live in `UserDefaults`.

## Known limits

- **Foreground only.** A sign is a lit screen; there is nothing to run in the
  background.
- **No Live Activity or Always-On display.** Both are far too dim for this, and
  neither can show arbitrary full-screen content.
- **One message at a time.** No playlists, no sequences, no timed hand-off
  between messages.
- **No custom colours or fonts.** The eight built-in pairs are chosen for
  contrast at range, and the system rounded face is what gets measured; both are
  deliberate limits rather than missing features.
