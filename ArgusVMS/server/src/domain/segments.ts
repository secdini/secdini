import { all, get, run } from '../db/index.js';
import type { RecordedBlock, Segment } from './types.js';

interface SegmentRow {
  id: number;
  camera_id: string;
  started_at: number;
  ended_at: number;
  duration_ms: number;
  file: string;
  bytes: number;
}

const mapSegment = (row: SegmentRow): Segment => ({
  id: row.id,
  cameraId: row.camera_id,
  startedAt: row.started_at,
  endedAt: row.ended_at,
  durationMs: row.duration_ms,
  file: row.file,
  bytes: row.bytes,
});

export function indexSegment(input: {
  cameraId: string;
  startedAt: number;
  endedAt: number;
  file: string;
  bytes: number;
}): void {
  run(
    `INSERT INTO segments (camera_id, started_at, ended_at, duration_ms, file, bytes)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(camera_id, started_at) DO UPDATE SET
       ended_at = excluded.ended_at,
       duration_ms = excluded.duration_ms,
       bytes = excluded.bytes`,
    input.cameraId,
    input.startedAt,
    input.endedAt,
    input.endedAt - input.startedAt,
    input.file,
    input.bytes,
  );
}

export function lastIndexedStart(cameraId: string): number | null {
  return get<{ started_at: number }>(
    'SELECT MAX(started_at) AS started_at FROM segments WHERE camera_id = ?',
    cameraId,
  )?.started_at ?? null;
}

/** Segments overlapping [from, to), plus the one straddling `from`. */
export function segmentsInRange(cameraId: string, from: number, to: number): Segment[] {
  return all<SegmentRow>(
    `SELECT * FROM segments
     WHERE camera_id = ? AND ended_at > ? AND started_at < ?
     ORDER BY started_at`,
    cameraId, from, to,
  ).map(mapSegment);
}

export function segmentAt(cameraId: string, at: number): Segment | undefined {
  const row = get<SegmentRow>(
    `SELECT * FROM segments WHERE camera_id = ? AND started_at <= ? AND ended_at > ?
     ORDER BY started_at DESC LIMIT 1`,
    cameraId, at, at,
  );
  return row ? mapSegment(row) : undefined;
}

/**
 * Collapse the segment index into contiguous recorded runs. A gap larger than
 * `gapToleranceMs` starts a new block, which is what makes downtime visible on
 * the timeline instead of being papered over.
 */
export function recordedBlocks(
  cameraId: string,
  from: number,
  to: number,
  gapToleranceMs = 3000,
): RecordedBlock[] {
  const blocks: RecordedBlock[] = [];
  let current: RecordedBlock | null = null;
  for (const segment of segmentsInRange(cameraId, from, to)) {
    if (current && segment.startedAt - current.end <= gapToleranceMs) {
      current.end = Math.max(current.end, segment.endedAt);
      current.bytes += segment.bytes;
    } else {
      current = { start: segment.startedAt, end: segment.endedAt, bytes: segment.bytes };
      blocks.push(current);
    }
  }
  if (blocks.length > 0) {
    const first = blocks[0]!;
    const last = blocks[blocks.length - 1]!;
    first.start = Math.max(first.start, from);
    last.end = Math.min(last.end, to);
  }
  return blocks;
}

export function oldestSegments(limit: number): Segment[] {
  return all<SegmentRow>('SELECT * FROM segments ORDER BY started_at LIMIT ?', limit).map(mapSegment);
}

export function segmentsOlderThan(cameraId: string, cutoff: number, limit = 500): Segment[] {
  return all<SegmentRow>(
    'SELECT * FROM segments WHERE camera_id = ? AND ended_at < ? ORDER BY started_at LIMIT ?',
    cameraId, cutoff, limit,
  ).map(mapSegment);
}

export function dropSegment(id: number): void {
  run('DELETE FROM segments WHERE id = ?', id);
}

export function storageStats(): {
  totalBytes: number;
  segmentCount: number;
  perCamera: Array<{ cameraId: string; bytes: number; segments: number; oldest: number | null; newest: number | null }>;
} {
  const totals = get<{ bytes: number | null; n: number }>(
    'SELECT SUM(bytes) AS bytes, COUNT(*) AS n FROM segments',
  );
  const perCamera = all<{ camera_id: string; bytes: number | null; n: number; oldest: number | null; newest: number | null }>(
    `SELECT camera_id, SUM(bytes) AS bytes, COUNT(*) AS n,
            MIN(started_at) AS oldest, MAX(ended_at) AS newest
     FROM segments GROUP BY camera_id`,
  ).map((row) => ({
    cameraId: row.camera_id,
    bytes: row.bytes ?? 0,
    segments: row.n,
    oldest: row.oldest,
    newest: row.newest,
  }));
  return { totalBytes: totals?.bytes ?? 0, segmentCount: totals?.n ?? 0, perCamera };
}
