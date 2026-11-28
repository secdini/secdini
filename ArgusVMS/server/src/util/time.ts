/** Segment files are named with a UTC strftime stamp: 20260824T113311.ts */
export function parseSegmentName(name: string): number | null {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})\.ts$/.exec(name);
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match as unknown as string[];
  return Date.UTC(+y!, +mo! - 1, +d!, +h!, +mi!, +s!);
}

export function clampRange(start: number, end: number, maxSpanMs: number): [number, number] {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    throw new Error('Invalid time range');
  }
  return [start, Math.min(end, start + maxSpanMs)];
}

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
