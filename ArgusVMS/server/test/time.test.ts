import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { clampRange, parseSegmentName } from '../src/util/time.js';

describe('segment names', () => {
  test('a UTC strftime name reads back as its instant', () => {
    assert.equal(parseSegmentName('20260824T113311.ts'), Date.UTC(2026, 7, 24, 11, 33, 11));
  });

  test('anything else is rejected rather than guessed at', () => {
    for (const name of ['index.m3u8', 'seg00001.ts', '2026-08-24T11:33:11.ts', '20260824T1133.ts', '']) {
      assert.equal(parseSegmentName(name), null, name);
    }
  });
});

describe('clampRange', () => {
  test('caps a span at the maximum', () => {
    assert.deepEqual(clampRange(1000, 100_000, 5000), [1000, 6000]);
  });

  test('leaves a short span alone', () => {
    assert.deepEqual(clampRange(1000, 3000, 5000), [1000, 3000]);
  });

  test('refuses a backwards range', () => {
    assert.throws(() => clampRange(5000, 1000, 10_000));
  });
});
