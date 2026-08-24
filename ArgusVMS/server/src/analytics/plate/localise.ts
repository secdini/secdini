import sharp from 'sharp';
import type { BoundingBox } from '../types.js';

export interface PlateCandidate {
  /** Normalised against the analysed frame. */
  bbox: BoundingBox;
  /** Pixel rectangle in the analysed frame, padded and clamped. */
  rect: { left: number; top: number; width: number; height: number };
  score: number;
}

/** Coarse grid cell size, in pixels of the analysed frame. */
const CELL = 8;
const MIN_PLATE_WIDTH = 48;
const MIN_ASPECT = 1.6;
const MAX_ASPECT = 8.5;

export interface LocaliseResult {
  candidates: PlateCandidate[];
  width: number;
  height: number;
  grey: Buffer;
}

/**
 * Find plate-shaped regions without a neural network.
 *
 * Characters on a plate are a dense run of vertical edges packed into a short,
 * wide box — a signature that survives at resolutions where the characters
 * themselves are barely legible. Smearing the horizontal gradient sideways
 * merges those per-character edges into one blob per plate, and the blobs are
 * then filtered on the geometry a plate actually has.
 *
 * This is the classical approach rather than a detector network, chosen because
 * it needs no model file and no GPU. It gives up ground on angled plates and
 * cluttered scenes, which is where a trained detector earns its keep.
 */
export async function localisePlates(jpeg: Buffer, maxCandidates = 4): Promise<LocaliseResult> {
  const image = sharp(jpeg).greyscale();
  const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;

  const cols = Math.floor(width / CELL);
  const rows = Math.floor(height / CELL);
  if (cols < 4 || rows < 4) return { candidates: [], width, height, grey: data };

  // Horizontal gradient, accumulated per coarse cell.
  const density = new Float32Array(cols * rows);
  for (let y = 1; y < height - 1; y += 1) {
    const cellY = Math.floor(y / CELL);
    if (cellY >= rows) break;
    const rowOffset = y * width;
    for (let x = 1; x < width - 1; x += 1) {
      const cellX = Math.floor(x / CELL);
      if (cellX >= cols) break;
      const delta = Math.abs(data[rowOffset + x + 1]! - data[rowOffset + x - 1]!);
      // Only edges with real contrast count; gentle gradients are scenery.
      if (delta > 45) density[cellY * cols + cellX]! += delta;
    }
  }

  // Smear sideways so the gaps between characters close up.
  const smeared = new Float32Array(cols * rows);
  const radius = 2;
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < cols; x += 1) {
      let sum = 0;
      for (let dx = -radius; dx <= radius; dx += 1) {
        const sx = x + dx;
        if (sx >= 0 && sx < cols) sum += density[y * cols + sx]!;
      }
      smeared[y * cols + x] = sum / (radius * 2 + 1);
    }
  }

  let mean = 0;
  for (const value of smeared) mean += value;
  mean /= smeared.length;
  let variance = 0;
  for (const value of smeared) variance += (value - mean) ** 2;
  const deviation = Math.sqrt(variance / smeared.length);
  const threshold = mean + deviation * 1.1;
  if (threshold <= 0) return { candidates: [], width, height, grey: data };

  // Connected components over the thresholded cells.
  const visited = new Uint8Array(cols * rows);
  const candidates: PlateCandidate[] = [];

  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < cols; x += 1) {
      const index = y * cols + x;
      if (visited[index] || smeared[index]! < threshold) continue;

      let minX = x; let maxX = x; let minY = y; let maxY = y;
      let cells = 0;
      let energy = 0;
      const queue = [index];
      visited[index] = 1;

      while (queue.length > 0) {
        const current = queue.pop()!;
        const cy = Math.floor(current / cols);
        const cx = current % cols;
        cells += 1;
        energy += smeared[current]!;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const neighbour = ny * cols + nx;
          if (visited[neighbour] || smeared[neighbour]! < threshold) continue;
          visited[neighbour] = 1;
          queue.push(neighbour);
        }
      }

      const boxWidth = (maxX - minX + 1) * CELL;
      const boxHeight = (maxY - minY + 1) * CELL;
      const aspect = boxWidth / boxHeight;
      const fill = cells / ((maxX - minX + 1) * (maxY - minY + 1));

      if (boxWidth < MIN_PLATE_WIDTH) continue;
      if (aspect < MIN_ASPECT || aspect > MAX_ASPECT) continue;
      if (fill < 0.45) continue;

      // Generous horizontal margin: the gradient blob stops at the last
      // character's edge, so a tight crop clips the first and last glyphs —
      // and OCR reads better with a quiet border anyway.
      const padX = Math.round(boxWidth * 0.1) + CELL * 2;
      const padY = Math.round(boxHeight * 0.22) + CELL;
      const left = Math.max(0, minX * CELL - padX);
      const top = Math.max(0, minY * CELL - padY);
      const right = Math.min(width, (maxX + 1) * CELL + padX);
      const bottom = Math.min(height, (maxY + 1) * CELL + padY);

      candidates.push({
        score: energy / cells,
        rect: { left, top, width: right - left, height: bottom - top },
        bbox: {
          x: left / width,
          y: top / height,
          w: (right - left) / width,
          h: (bottom - top) / height,
        },
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return { candidates: candidates.slice(0, maxCandidates), width, height, grey: data };
}
