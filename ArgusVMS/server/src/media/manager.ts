import fs from 'node:fs';
import { config } from '../config.js';
import { getCameraRow, listCameraRows, setCameraState } from '../domain/cameras.js';
import { logger } from '../util/log.js';
import { streamPaths } from './ffmpeg.js';
import { CameraStream } from './stream.js';

const log = logger('manager');

/**
 * Owns one CameraStream per enabled camera and keeps that set in step with the
 * catalogue. Every camera mutation in the API funnels back here through sync().
 */
class StreamManager {
  private readonly streams = new Map<string, CameraStream>();
  private started = false;

  start(): void {
    if (this.started) return;
    this.started = true;
    this.sync();
    log.info(`supervising ${this.streams.size} camera pipeline(s)`);
  }

  stop(): void {
    for (const stream of this.streams.values()) stream.stop();
    this.streams.clear();
    this.started = false;
  }

  /** Reconcile running pipelines against the catalogue. */
  sync(): void {
    const rows = listCameraRows();
    const wanted = new Set<string>();

    for (const row of rows) {
      if (row.enabled !== 1) {
        this.streams.get(row.id)?.stop();
        this.streams.delete(row.id);
        setCameraState(row.id, 'disabled');
        continue;
      }
      wanted.add(row.id);
      const existing = this.streams.get(row.id);
      if (existing) {
        existing.update(row);
      } else {
        const stream = new CameraStream(row);
        this.streams.set(row.id, stream);
        stream.start();
      }
    }

    for (const [id, stream] of this.streams) {
      if (wanted.has(id)) continue;
      stream.stop();
      this.streams.delete(id);
    }
  }

  syncOne(cameraId: string): void {
    const row = getCameraRow(cameraId);
    if (!row || row.enabled !== 1) {
      this.streams.get(cameraId)?.stop();
      this.streams.delete(cameraId);
      if (row) setCameraState(cameraId, 'disabled');
      return;
    }
    const existing = this.streams.get(cameraId);
    if (existing) {
      existing.update(row);
      return;
    }
    const stream = new CameraStream(row);
    this.streams.set(cameraId, stream);
    stream.start();
  }

  remove(cameraId: string): void {
    this.streams.get(cameraId)?.stop();
    this.streams.delete(cameraId);
    const paths = streamPaths(cameraId);
    for (const dir of [paths.liveDir, paths.recordDir]) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    fs.rmSync(paths.snapshotFile, { force: true });
  }

  restart(cameraId: string): boolean {
    const stream = this.streams.get(cameraId);
    if (!stream) {
      this.syncOne(cameraId);
      return this.streams.has(cameraId);
    }
    stream.stop();
    this.streams.delete(cameraId);
    this.syncOne(cameraId);
    return true;
  }

  isRunning(cameraId: string): boolean {
    return this.streams.get(cameraId)?.running ?? false;
  }

  /**
   * The cameras with a recognition engine switched on, together with the
   * newest frame each has waiting. The dispatcher pulls rather than the
   * streams pushing, so a busy analytics queue simply misses frames instead of
   * building a backlog behind the video pipeline.
   */
  analyticsSources() {
    return [...this.streams.values()]
      .filter((stream) => stream.running && stream.analyticsEnabled)
      .map((stream) => ({
        cameraId: stream.cameraId,
        config: stream.analyticsConfig,
        motionActive: stream.motionLevelActive,
        frames: stream.frameStats,
        take: () => stream.takeFrame(),
      }));
  }

  snapshotPath(cameraId: string): string | null {
    const file = streamPaths(cameraId).snapshotFile;
    return fs.existsSync(file) ? file : null;
  }

  livePlaylistPath(cameraId: string): string {
    return streamPaths(cameraId).livePlaylist;
  }

  get runningCount(): number {
    let count = 0;
    for (const stream of this.streams.values()) if (stream.running) count += 1;
    return count;
  }
}

export const streamManager = new StreamManager();
export const liveRoot = config.liveDir;
