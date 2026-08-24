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
  /** Per-position character votes, weighted by confidence. Plates only. */
  votes: Array<Map<string, number>>;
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
 * Accumulate a per-character vote for a plate reading.
 *
 * One frame of OCR is a guess; a car crossing the view gives ten or twenty.
 * Voting position by position, weighted by the confidence of each read, is what
 * turns those guesses into one answer — and it is why a single frame misreading
 * O for 0 does not decide the result.
 */
export function addVote(track: Track, text: string, confidence: number): void {
  for (let i = 0; i < text.length; i += 1) {
    const character = text[i]!;
    while (track.votes.length <= i) track.votes.push(new Map());
    const slot = track.votes[i]!;
    slot.set(character, (slot.get(character) ?? 0) + confidence);
  }
}

export function tally(track: Track): { text: string; agreement: number } {
  let text = '';
  let total = 0;
  let winning = 0;
  for (const slot of track.votes) {
    let best = '';
    let bestScore = 0;
    let slotTotal = 0;
    for (const [character, score] of slot) {
      slotTotal += score;
      if (score > bestScore) {
        bestScore = score;
        best = character;
      }
    }
    text += best;
    total += slotTotal;
    winning += bestScore;
  }
  return { text, agreement: total > 0 ? winning / total : 0 };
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
