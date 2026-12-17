import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { config } from '../src/config.js';
import { MotionDetector } from '../src/media/motion.js';

const FRAME_BYTES = config.motionWidth * config.motionHeight;

function frame(fill: number): Buffer {
  return Buffer.alloc(FRAME_BYTES, fill);
}

/** A frame with a bright rectangle of `area` fraction at horizontal offset. */
function frameWithSubject(area: number, offsetColumns: number): Buffer {
  const buffer = Buffer.alloc(FRAME_BYTES, 20);
  const columns = Math.max(1, Math.round(config.motionWidth * area));
  for (let y = 0; y < config.motionHeight; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      const column = (x + offsetColumns) % config.motionWidth;
      buffer[y * config.motionWidth + column] = 220;
    }
  }
  return buffer;
}

describe('MotionDetector', () => {
  test('a still scene never fires', () => {
    const detector = new MotionDetector({ sensitivity: 60 });
    let transitions = 0;
    for (let i = 0; i < 40; i += 1) {
      for (const update of detector.push(frame(30), 1000 + i * 250)) {
        if (update.transition) transitions += 1;
      }
    }
    assert.equal(transitions, 0);
    assert.equal(detector.isActive, false);
  });

  test('sensor noise below the threshold does not fire', () => {
    const detector = new MotionDetector({ sensitivity: 55 });
    let started = false;
    for (let i = 0; i < 30; i += 1) {
      const noisy = frame(30);
      // Nudge a handful of pixels, as a real sensor does.
      for (let n = 0; n < 12; n += 1) noisy[(i * 37 + n * 91) % FRAME_BYTES] = 200;
      for (const update of detector.push(noisy, 1000 + i * 250)) {
        if (update.transition === 'start') started = true;
      }
    }
    assert.equal(started, false);
  });

  test('a subject crossing the frame opens and then closes an event', () => {
    const detector = new MotionDetector({ sensitivity: 60, confirmFrames: 2, cooldownMs: 2000 });
    let now = 1_000_000;
    const transitions: string[] = [];

    detector.push(frameWithSubject(0.06, 0), now);
    for (let step = 1; step <= 8; step += 1) {
      now += 250;
      for (const update of detector.push(frameWithSubject(0.06, step * 3), now)) {
        if (update.transition) transitions.push(update.transition);
      }
    }
    assert.deepEqual(transitions, ['start']);
    assert.equal(detector.isActive, true);

    // The subject leaves; the event closes once the cooldown elapses.
    const still = frameWithSubject(0.06, 24);
    for (let step = 0; step < 20; step += 1) {
      now += 250;
      for (const update of detector.push(still, now)) {
        if (update.transition) transitions.push(update.transition);
      }
    }
    assert.deepEqual(transitions, ['start', 'end']);
    assert.equal(detector.isActive, false);
  });

  test('the lights coming on rebaselines instead of firing', () => {
    const detector = new MotionDetector({ sensitivity: 60 });
    detector.push(frame(20), 1000);
    let started = false;
    for (const update of detector.push(frame(230), 1250)) {
      if (update.transition === 'start') started = true;
      assert.ok(update.level > 0.82, 'a global change should read as a near-total change');
    }
    assert.equal(started, false);
  });

  test('partial frames are buffered until whole', () => {
    const detector = new MotionDetector({ sensitivity: 60 });
    const whole = frame(50);
    assert.equal(detector.push(whole.subarray(0, 1000), 1000).length, 0);
    assert.equal(detector.push(whole.subarray(1000), 1000).length, 1);
  });

  test('sensitivity widens and narrows what counts as motion', () => {
    const quiet = new MotionDetector({ sensitivity: 0, confirmFrames: 1 });
    const twitchy = new MotionDetector({ sensitivity: 100, confirmFrames: 1 });
    const before = frameWithSubject(0.02, 0);
    const after = frameWithSubject(0.02, 2);

    quiet.push(before, 1000);
    twitchy.push(before, 1000);
    const quietUpdates = quiet.push(after, 1250);
    const twitchyUpdates = twitchy.push(after, 1250);

    assert.equal(quietUpdates[0]?.transition, null);
    assert.equal(twitchyUpdates[0]?.transition, 'start');
  });
});
