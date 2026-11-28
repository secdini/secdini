import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { all } from '../db/index.js';
import { listCameraRows } from '../domain/cameras.js';
import { lockedWindows } from '../domain/events.js';
import {
  dropSegment, indexSegment, oldestSegments, segmentsOlderThan, storageStats,
} from '../domain/segments.js';
import type { Segment } from '../domain/types.js';
import { bus } from '../events/bus.js';
import { logger } from '../util/log.js';
import { DAY, MINUTE, parseSegmentName } from '../util/time.js';
import { probeDurationSeconds } from './ffmpeg.js';

const log = logger('recorder');

const INDEX_INTERVAL_MS = 5_000;
/** Motion-mode cameras still record continuously; this is the pre/post roll kept. */
const MOTION_PAD_MS = 30_000;
/** Grace period before motion-mode footage without an event is discarded. */
const MOTION_GRACE_MS = 5 * MINUTE;

let indexTimer: NodeJS.Timeout | null = null;
let sweepTimer: NodeJS.Timeout | null = null;

/**
 * ffmpeg writes segments named with a UTC timestamp and never tells us about
 * them, so the index is rebuilt by walking each camera's directory. A file is
 * only indexed once a newer one exists, which is the point at which ffmpeg has
 * finished writing it.
 */
async function indexCamera(cameraId: string): Promise<void> {
  const dir = path.join(config.recordDir, cameraId);
  let entries: string[];
  try {
    entries = fs.readdirSync(dir).filter((name) => name.endsWith('.ts'));
  } catch {
    return;
  }
  if (entries.length < 2) return;

  const known = new Set(
    all<{ started_at: number }>('SELECT started_at FROM segments WHERE camera_id = ?', cameraId)
      .map((row) => row.started_at),
  );

  const parsed = entries
    .map((name) => ({ name, startedAt: parseSegmentName(name) }))
    .filter((entry): entry is { name: string; startedAt: number } => entry.startedAt !== null)
    .sort((a, b) => a.startedAt - b.startedAt);

  // The newest file is still open; everything before it is complete.
  for (let i = 0; i < parsed.length - 1; i += 1) {
    const entry = parsed[i]!;
    const next = parsed[i + 1]!;
    if (known.has(entry.startedAt)) continue;

    const file = path.join(dir, entry.name);
    let bytes = 0;
    try {
      bytes = fs.statSync(file).size;
    } catch {
      continue;
    }
    if (bytes === 0) continue;

    let durationMs = next.startedAt - entry.startedAt;
    // A restart leaves a hole between file names; measure the real length so
    // the timeline shows the gap rather than a stretched segment.
    if (durationMs > config.segmentSeconds * 2000) {
      const probed = await probeDurationSeconds(file);
      durationMs = probed ? Math.round(probed * 1000) : config.segmentSeconds * 1000;
    }

    indexSegment({
      cameraId,
      startedAt: entry.startedAt,
      endedAt: entry.startedAt + durationMs,
      file: `${cameraId}/${entry.name}`,
      bytes,
    });
  }
}

async function indexAll(): Promise<void> {
  for (const camera of listCameraRows()) {
    if (camera.recording_mode === 'off') continue;
    try {
      await indexCamera(camera.id);
    } catch (error) {
      log.warn(`indexing ${camera.name} failed`, error);
    }
  }
}

function removeSegment(segment: Segment): number {
  try {
    fs.rmSync(path.join(config.recordDir, segment.file), { force: true });
  } catch (error) {
    log.warn(`could not delete ${segment.file}`, error);
  }
  dropSegment(segment.id);
  return segment.bytes;
}

function isLocked(segment: Segment, windows: Array<{ start: number; end: number }>): boolean {
  return windows.some((window) => segment.startedAt < window.end && segment.endedAt > window.start);
}

function motionWindows(cameraId: string, before: number): Array<{ start: number; end: number }> {
  return all<{ started_at: number; ended_at: number | null }>(
    `SELECT started_at, ended_at FROM events
     WHERE camera_id = ? AND type IN ('motion','analytic') AND started_at < ?`,
    cameraId, before,
  ).map((row) => ({
    start: row.started_at - MOTION_PAD_MS,
    end: (row.ended_at ?? row.started_at) + MOTION_PAD_MS,
  }));
}

/** Age-based retention, then motion pruning, then the global storage ceiling. */
function sweep(): void {
  const now = Date.now();
  let reclaimed = 0;

  for (const camera of listCameraRows()) {
    const locks = lockedWindows(camera.id);

    const ageCutoff = now - camera.retention_days * DAY;
    for (const segment of segmentsOlderThan(camera.id, ageCutoff)) {
      if (isLocked(segment, locks)) continue;
      reclaimed += removeSegment(segment);
    }

    if (camera.recording_mode === 'motion') {
      const cutoff = now - MOTION_GRACE_MS;
      const keep = [...motionWindows(camera.id, now), ...locks];
      for (const segment of segmentsOlderThan(camera.id, cutoff, 2000)) {
        if (isLocked(segment, keep)) continue;
        reclaimed += removeSegment(segment);
      }
    }
  }

  const quotaBytes = config.storageQuotaGb * 1024 ** 3;
  let stats = storageStats();
  if (stats.totalBytes > quotaBytes) {
    const lockCache = new Map<string, Array<{ start: number; end: number }>>();
    let used = stats.totalBytes;
    let guard = 0;
    while (used > quotaBytes * 0.95 && guard < 50) {
      guard += 1;
      const batch = oldestSegments(200);
      if (batch.length === 0) break;
      let removedInBatch = 0;
      for (const segment of batch) {
        if (used <= quotaBytes * 0.95) break;
        let locks = lockCache.get(segment.cameraId);
        if (!locks) {
          locks = lockedWindows(segment.cameraId);
          lockCache.set(segment.cameraId, locks);
        }
        if (isLocked(segment, locks)) continue;
        used -= removeSegment(segment);
        reclaimed += segment.bytes;
        removedInBatch += 1;
      }
      if (removedInBatch === 0) break;
    }
    stats = storageStats();
    bus.emit('storage.pressure', { usedBytes: stats.totalBytes, quotaBytes });
  }

  if (reclaimed > 0) {
    log.info(`retention sweep reclaimed ${(reclaimed / 1024 ** 2).toFixed(1)} MB`);
  }
}

/** Files on disk that the index does not know about — usually a crash mid-write. */
function sweepOrphans(): void {
  let removed = 0;
  for (const camera of listCameraRows()) {
    const dir = path.join(config.recordDir, camera.id);
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }
    const indexed = new Set(
      all<{ file: string }>('SELECT file FROM segments WHERE camera_id = ?', camera.id)
        .map((row) => row.file),
    );
    const cutoff = Date.now() - 10 * MINUTE;
    for (const name of entries) {
      if (!name.endsWith('.ts')) continue;
      const startedAt = parseSegmentName(name);
      if (startedAt === null || startedAt > cutoff) continue;
      if (indexed.has(`${camera.id}/${name}`)) continue;
      fs.rmSync(path.join(dir, name), { force: true });
      removed += 1;
    }
  }
  if (removed > 0) log.info(`removed ${removed} orphaned segment files`);
}

export function startRecorder(): void {
  sweepOrphans();
  indexTimer = setInterval(() => { void indexAll(); }, INDEX_INTERVAL_MS);
  sweepTimer = setInterval(sweep, config.retentionSweepSeconds * 1000);
  log.info(`recorder started (segments ${config.segmentSeconds}s, quota ${config.storageQuotaGb} GB)`);
}

export function stopRecorder(): void {
  if (indexTimer) clearInterval(indexTimer);
  if (sweepTimer) clearInterval(sweepTimer);
  indexTimer = null;
  sweepTimer = null;
}

export { indexAll as flushSegmentIndex, sweep as runRetentionSweep };
