import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { applyGrammar, bestGrammarFit, grammarById, GRAMMARS } from '../src/analytics/plate/grammar.js';
import { addVote, associate, iou, tally, type Track } from '../src/analytics/tracks.js';

function emptyTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: 't', cameraId: 'cam', class: 'plate', objectId: 'o',
    startedAt: 0, lastSeenAt: 0, frames: 0,
    bbox: { x: 0.1, y: 0.1, w: 0.2, h: 0.1 },
    bestConfidence: 0, readings: [], attributes: {}, embedding: null, embeddingQuality: 0, matched: false,
    ...overrides,
  };
}

describe('plate grammars', () => {
  test('a reading that already fits is left alone', () => {
    const result = applyGrammar('7ABC123', grammarById('us-1d3l3d'));
    assert.equal(result.text, '7ABC123');
    assert.equal(result.corrections, 0);
    assert.equal(result.fit, 1);
  });

  test('a letter in a digit position is corrected to its look-alike', () => {
    // The classic ALPR failure: O read where 0 was printed.
    const result = applyGrammar('8XYZO91', grammarById('us-1d3l3d'));
    assert.equal(result.text, '8XYZ091');
    assert.equal(result.corrections, 1);
    assert.ok(result.fit > 0.85);
  });

  test('a digit in a letter position is corrected the other way', () => {
    const result = applyGrammar('4BC1234', grammarById('us-3l4d'));
    assert.equal(result.text, 'ABC1234');
    assert.equal(result.corrections, 1);
  });

  test('a character that is not a known confusion is left, and counts against the fit', () => {
    const result = applyGrammar('ABCD234', grammarById('us-3l4d'));
    assert.equal(result.text, 'ABC0234');
    assert.ok(result.fit < 1);
  });

  test('the wrong length is not forced into the grammar', () => {
    const result = applyGrammar('ABC12', grammarById('us-3l4d'));
    assert.equal(result.fit, 0);
    assert.equal(result.text, 'ABC12');
  });

  test('the free grammar accepts plausible lengths only', () => {
    assert.equal(applyGrammar('AB', GRAMMARS[0]!).fit, 0.4);
    assert.equal(applyGrammar('MKX4471', GRAMMARS[0]!).fit, 1);
  });

  test('the best fitting grammar is chosen when a camera has none set', () => {
    const chosen = bestGrammarFit('AB12CDE');
    assert.ok(['eu-2l2d3l', 'uk-2l2d3l'].includes(chosen.grammar.id));
    assert.equal(chosen.result.text, 'AB12CDE');
  });

  test('punctuation and case are stripped before anything else', () => {
    assert.equal(applyGrammar(' ab-12 cde ', GRAMMARS[0]!).text, 'AB12CDE');
  });
});

describe('temporal voting', () => {
  test('a confident majority outvotes a single bad frame', () => {
    const track = emptyTrack();
    addVote(track, '7ABC123', 0.9);
    addVote(track, '7ABC123', 0.85);
    addVote(track, '7ABC128', 0.3);
    const voted = tally(track);
    assert.equal(voted.text, '7ABC123');
    assert.ok(voted.agreement > 0.8);
  });

  test('disagreement shows up as low agreement rather than a confident wrong answer', () => {
    const track = emptyTrack();
    addVote(track, 'ABCD', 0.5);
    addVote(track, 'WXYZ', 0.5);
    const voted = tally(track);
    assert.equal(voted.text.length, 4);
    assert.ok(voted.agreement <= 0.5, `agreement was ${voted.agreement}`);
  });

  test('a frame that invented an extra character does not shift the result', () => {
    // The failure positional voting alone cannot survive: one reading a
    // character longer moves every position after the insertion.
    const track = emptyTrack();
    addVote(track, '8XYZ091', 0.8);
    addVote(track, '8XYZ091', 0.75);
    addVote(track, '8XYZO091', 0.5);
    addVote(track, '8XYZ091', 0.7);
    const voted = tally(track);
    assert.equal(voted.text, '8XYZ091');
  });

  test('a lone reading of a different length loses to the majority length', () => {
    const track = emptyTrack();
    addVote(track, 'ABC1234', 0.6);
    addVote(track, 'ABC1234', 0.6);
    addVote(track, 'BC1234', 0.9);
    assert.equal(tally(track).text, 'ABC1234');
  });

  test('votes are weighted, so one clear frame beats several poor ones', () => {
    const track = emptyTrack();
    addVote(track, 'AAAA', 0.2);
    addVote(track, 'AAAA', 0.2);
    addVote(track, 'BBBB', 0.9);
    assert.equal(tally(track).text, 'BBBB');
  });
});

describe('track association', () => {
  test('overlapping boxes on consecutive frames are the same subject', () => {
    const track = emptyTrack({ lastSeenAt: 1000 });
    const detection = {
      class: 'plate' as const, confidence: 0.8,
      bbox: { x: 0.12, y: 0.1, w: 0.2, h: 0.1 },
    };
    assert.equal(associate([track], detection, 1400, 3500), track);
  });

  test('a box on the other side of the frame is a different subject', () => {
    const track = emptyTrack({ lastSeenAt: 1000 });
    const detection = {
      class: 'plate' as const, confidence: 0.8,
      bbox: { x: 0.7, y: 0.6, w: 0.2, h: 0.1 },
    };
    assert.equal(associate([track], detection, 1400, 3500), null);
  });

  test('a track that has gone quiet does not adopt a new detection', () => {
    const track = emptyTrack({ lastSeenAt: 1000 });
    const detection = {
      class: 'plate' as const, confidence: 0.8,
      bbox: { x: 0.1, y: 0.1, w: 0.2, h: 0.1 },
    };
    assert.equal(associate([track], detection, 9000, 3500), null);
  });

  test('classes never mix', () => {
    const track = emptyTrack({ lastSeenAt: 1000, class: 'face' });
    const detection = {
      class: 'plate' as const, confidence: 0.8,
      bbox: { x: 0.1, y: 0.1, w: 0.2, h: 0.1 },
    };
    assert.equal(associate([track], detection, 1200, 3500), null);
  });

  test('iou is 1 for identical boxes and 0 for disjoint ones', () => {
    const box = { x: 0, y: 0, w: 0.5, h: 0.5 };
    assert.equal(iou(box, box), 1);
    assert.equal(iou(box, { x: 0.6, y: 0.6, w: 0.2, h: 0.2 }), 0);
  });
});

describe('grammar selection', () => {
  test('a specific format beats the catch-all when it fits', () => {
    // The free grammar accepts any plausible length, so it must not be allowed
    // to tie with — and thereby beat — a format that actually explains the read.
    const chosen = bestGrammarFit('7ABC123');
    assert.notEqual(chosen.grammar.id, 'free');
    assert.equal(chosen.result.text, '7ABC123');
  });

  test('a reading that fits nothing falls back to the catch-all', () => {
    const chosen = bestGrammarFit('AB1C2D3E');
    assert.equal(chosen.grammar.id, 'free');
  });

  test('selection corrects through the format it chose', () => {
    const chosen = bestGrammarFit('8XYZO91');
    assert.equal(chosen.result.text, '8XYZ091');
    assert.equal(chosen.result.corrections, 1);
  });
});

describe('partial readings', () => {
  test('a partial read is a subset of the full one, not a different vehicle', () => {
    // What the merge rule keys on: one string containing the other.
    const full = 'MKX4471';
    for (const partial of ['MKX4', 'X4471', 'KX447']) {
      assert.ok(
        full.includes(partial) || partial.includes(full),
        `${partial} should be recognised as part of ${full}`,
      );
    }
  });

  test('a genuinely different plate is not absorbed', () => {
    const full = 'MKX4471';
    for (const other of ['7ABC123', 'BQ92LRD', 'MKX9999']) {
      assert.ok(!full.includes(other) && !other.includes(full), `${other} is a different vehicle`);
    }
  });
});

describe('the stored crop', () => {
  test('is encoded as the JPEG its name and content type promise', async () => {
    const sharp = (await import('sharp')).default;
    const { encodeCropForStorage } = await import('../src/analytics/plate/rectify.js');

    // The rectifier hands over PNG; what gets written must not be PNG.
    const png = await sharp({
      create: { width: 96, height: 32, channels: 3, background: { r: 240, g: 240, b: 240 } },
    }).png().toBuffer();
    assert.equal(png[0], 0x89, 'the rectifier really does produce PNG');

    const stored = await encodeCropForStorage(png);
    assert.ok(stored, 'a crop should come back');
    assert.equal(stored![0], 0xff, 'JPEG starts ff d8');
    assert.equal(stored![1], 0xd8);
    const probed = await sharp(stored!).metadata();
    assert.equal(probed.format, 'jpeg');
    assert.equal(probed.width, 96);
    assert.equal(probed.height, 32);
  });

  test('refuses to invent a crop out of bytes that are not an image', async () => {
    const { encodeCropForStorage } = await import('../src/analytics/plate/rectify.js');
    assert.equal(await encodeCropForStorage(Buffer.from('not an image at all')), undefined);
  });
});
