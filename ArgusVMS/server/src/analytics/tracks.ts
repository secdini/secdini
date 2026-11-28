import type { BoundingBox, DetectedObject } from './types.js';

export interface Track {
  id: string;
  cameraId: string;
  class: 'plate' | 'face';
  objectId: string;
  startedAt: number;
  lastSeenAt: number;
  frames: number;
  bbox: BoundingBox;
  bestConfidence: number;
  /** Every reading this track produced, weighted by confidence. Plates only. */
  readings: Array<{ text: string; confidence: number }>;
  /** Attributes from the strongest detection: which detector, whether warped. */
  attributes: Record<string, string | number>;
  /** The strongest embedding seen on this track. Faces only. */
  embedding: Float32Array | null;
  embeddingQuality: number;
  matched: boolean;
}

export function iou(a: BoundingBox, b: BoundingBox): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  if (x2 <= x1 || y2 <= y1) return 0;
  const overlap = (x2 - x1) * (y2 - y1);
  return overlap / (a.w * a.h + b.w * b.h - overlap);
}

/**
 * Record one frame's reading.
 *
 * One frame of OCR is a guess; a car crossing the view gives ten or twenty.
 * Keeping every reading, rather than folding each into per-position tallies as
 * it arrives, is what lets the tally below survive a frame where the recogniser
 * invented or swallowed a character — which shifts every position after it and
 * would otherwise poison a positional vote.
 */
export function addVote(track: Track, text: string, confidence: number): void {
  track.readings.push({ text, confidence });
}

/**
 * Decide the plate.
 *
 * First by whole string, weighted by confidence, so a misread of the wrong
 * length simply loses. Then position by position among the readings that agree
 * on the length, which recovers the common case of one frame differing by a
 * single character.
 */
export function tally(track: Track): { text: string; agreement: number } {
  if (track.readings.length === 0) return { text: '', agreement: 0 };

  const byString = new Map<string, number>();
  let total = 0;
  for (const reading of track.readings) {
    byString.set(reading.text, (byString.get(reading.text) ?? 0) + reading.confidence);
    total += reading.confidence;
  }

  let winner = '';
  let winnerWeight = 0;
  for (const [text, weight] of byString) {
    if (weight > winnerWeight) {
      winnerWeight = weight;
      winner = text;
    }
  }

  const sameLength = track.readings.filter((reading) => reading.text.length === winner.length);
  const positional: string[] = [];
  let positionalWeight = 0;
  let positionalTotal = 0;

  for (let i = 0; i < winner.length; i += 1) {
    const slot = new Map<string, number>();
    for (const reading of sameLength) {
      const character = reading.text[i]!;
      slot.set(character, (slot.get(character) ?? 0) + reading.confidence);
    }
    let best = winner[i]!;
    let bestWeight = 0;
    let slotTotal = 0;
    for (const [character, weight] of slot) {
      slotTotal += weight;
      if (weight > bestWeight) {
        bestWeight = weight;
        best = character;
      }
    }
    positional.push(best);
    positionalWeight += bestWeight;
    positionalTotal += slotTotal;
  }

  // Agreement is the share of all the weight this track gathered that stands
  // behind the answer: readings of another length count against it, and so do
  // readings that differ on a character.
  const characterAgreement = positionalTotal > 0 ? positionalWeight / positionalTotal : 0;
  const sameLengthWeight = sameLength.reduce((sum, reading) => sum + reading.confidence, 0);
  const lengthShare = total > 0 ? sameLengthWeight / total : 0;

  return { text: positional.join(''), agreement: characterAgreement * lengthShare };
}

/** Find the open track a detection belongs to, if any. */
export function associate(tracks: Track[], detection: DetectedObject, at: number, maxGapMs: number): Track | null {
  let best: Track | null = null;
  let bestScore = 0;
  for (const track of tracks) {
    if (track.class !== detection.class) continue;
    if (at - track.lastSeenAt > maxGapMs) continue;
    const score = iou(track.bbox, detection.bbox);
    if (score > 0.2 && score > bestScore) {
      bestScore = score;
      best = track;
    }
  }
  return best;
}
