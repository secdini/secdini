import type { BoundingBox } from '../types.js';

export interface Point {
  x: number;
  y: number;
}

export interface PlateCandidate {
  /**
   * The plate's four corners in frame pixels, clockwise from the top-left,
   * when the detector can say where they are. A quad is what makes rectifying
   * an angled plate possible; detectors that only give an upright box leave
   * this undefined.
   */
  quad?: [Point, Point, Point, Point];
  /** Axis-aligned rectangle covering the plate, clamped to the frame. */
  rect: { left: number; top: number; width: number; height: number };
  bbox: BoundingBox;
  score: number;
}

export interface DetectionResult {
  candidates: PlateCandidate[];
  width: number;
  height: number;
}

export interface PlateDetector {
  id: 'gradient' | 'neural';
  label: string;
  ready(): Promise<{ ok: boolean; detail: string }>;
  detect(jpeg: Buffer, maxCandidates: number): Promise<DetectionResult>;
}

/** Plate geometry, shared by both detectors so they agree on what to keep. */
export const PLATE_GEOMETRY = {
  minWidth: 48,
  minAspect: 1.6,
  maxAspect: 8.5,
};

export function quadToRect(
  quad: readonly Point[],
  frameWidth: number,
  frameHeight: number,
  padRatio = 0.04,
): { left: number; top: number; width: number; height: number } {
  const xs = quad.map((point) => point.x);
  const ys = quad.map((point) => point.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const padX = (maxX - minX) * padRatio;
  const padY = (maxY - minY) * padRatio;

  const left = Math.max(0, Math.floor(minX - padX));
  const top = Math.max(0, Math.floor(minY - padY));
  const right = Math.min(frameWidth, Math.ceil(maxX + padX));
  const bottom = Math.min(frameHeight, Math.ceil(maxY + padY));
  return { left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}

/**
 * Order four corners clockwise from the top-left.
 *
 * A detector returns corners in whatever order its contour walk produced. The
 * warp needs them in a known order or the plate comes out mirrored or upside
 * down, so they are sorted by their position about the centroid.
 */
export function orderQuad(points: readonly Point[]): [Point, Point, Point, Point] {
  const centreX = points.reduce((sum, point) => sum + point.x, 0) / points.length;
  const centreY = points.reduce((sum, point) => sum + point.y, 0) / points.length;

  const sorted = [...points].sort((a, b) => (
    Math.atan2(a.y - centreY, a.x - centreX) - Math.atan2(b.y - centreY, b.x - centreX)
  ));

  // atan2 starts at the negative x axis going down; rotate so the corner
  // nearest the top-left comes first.
  let start = 0;
  let best = Infinity;
  for (let i = 0; i < sorted.length; i += 1) {
    const point = sorted[i]!;
    const distance = (point.x - centreX) + (point.y - centreY);
    if (distance < best) {
      best = distance;
      start = i;
    }
  }
  const ordered = [0, 1, 2, 3].map((offset) => sorted[(start + offset) % sorted.length]!);
  return ordered as [Point, Point, Point, Point];
}

/** Longest edge of the quad's top and bottom, and of its sides. */
export function quadSize(quad: readonly Point[]): { width: number; height: number } {
  const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  const width = Math.max(distance(quad[0]!, quad[1]!), distance(quad[3]!, quad[2]!));
  const height = Math.max(distance(quad[0]!, quad[3]!), distance(quad[1]!, quad[2]!));
  return { width, height };
}
