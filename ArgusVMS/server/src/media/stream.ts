import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { run } from '../db/index.js';
import { setCameraState } from '../domain/cameras.js';
import { closeEvent, createEvent } from '../domain/events.js';
import type { CameraRow, CameraState } from '../domain/types.js';
import { bus } from '../events/bus.js';
import { logger } from '../util/log.js';
import { parseCameraAnalytics } from '../analytics/types.js';
import { buildStreamArgs, spawnFfmpeg, streamPaths, type StreamPaths } from './ffmpeg.js';
import { FrameTap } from './frames.js';
import { MotionDetector } from './motion.js';

const log = logger('stream');

const MAX_BACKOFF_MS = 30_000;
const STALL_TIMEOUT_MS = 20_000;
const MOTION_LEVEL_THROTTLE_MS = 500;

/** Fields that require the ffmpeg process to be restarted when they change. */
const RESTART_KEYS: Array<keyof CameraRow> = [
  'source_kind', 'source_url', 'username', 'password', 'transport',
  'enabled', 'recording_mode', 'transcode', 'name', 'analytics',
];

export class CameraStream {
  private child: ReturnType<typeof spawnFfmpeg> | null = null;
  private readonly paths: StreamPaths;
  private readonly detector: MotionDetector;
  private readonly frameTap: FrameTap;
  private backoff = 1000;
  private restartTimer: NodeJS.Timeout | null = null;
  private watchdog: NodeJS.Timeout | null = null;
  private lastFrameAt = 0;
  private lastLevelEmit = 0;
  private openMotionEventId: string | null = null;
  private motionStartedAt = 0;
  private peakLevel = 0;
  private stopping = false;
  private stderrTail: string[] = [];
  private offlineEventId: string | null = null;

  constructor(private camera: CameraRow) {
    this.paths = streamPaths(camera.id);
    this.detector = new MotionDetector({ sensitivity: camera.motion_sensitivity });
    this.frameTap = new FrameTap(camera.id);
  }

  /** Whether any recognition engine is switched on for this camera. */
  get analyticsEnabled(): boolean {
    const analytics = parseCameraAnalytics(this.camera.analytics ?? '{}');
    return Boolean(analytics.plate?.enabled || analytics.face?.enabled);
  }

  get analyticsConfig() {
    return parseCameraAnalytics(this.camera.analytics ?? '{}');
  }

  /** The newest analysed frame, consumed by the analytics dispatcher. */
  takeFrame() {
    return this.frameTap.take();
  }

  /** How many analytics frames arrived, and how many went unlooked-at. */
  get frameStats(): { captured: number; dropped: number; waiting: boolean } {
    return { ...this.frameTap.stats, waiting: this.frameTap.peek() !== null };
  }

  get cameraId(): string {
    return this.camera.id;
  }

  get running(): boolean {
    return this.child !== null;
  }

  get motionLevelActive(): boolean {
    return this.detector.isActive;
  }

  start(): void {
    if (this.child || this.stopping) return;
    if (this.camera.enabled !== 1) {
      this.setState('disabled');
      return;
    }

    fs.mkdirSync(this.paths.liveDir, { recursive: true });
    fs.mkdirSync(this.paths.recordDir, { recursive: true });
    this.clearStaleLive();

    const record = this.camera.recording_mode !== 'off';
    const analytics = this.analyticsEnabled;
    const args = buildStreamArgs(this.camera, this.paths, record, analytics);
    log.debug(`${this.camera.name}: ffmpeg ${args.join(' ')}`);

    this.setState('connecting');
    const child = spawnFfmpeg(args, analytics);
    this.child = child;
    this.lastFrameAt = Date.now();
    this.detector.reset();
    this.frameTap.reset();

    child.stdout?.on('data', (chunk: Buffer) => this.onFrames(chunk));
    child.stderr?.on('data', (chunk: Buffer) => this.onStderr(chunk.toString()));
    if (analytics) {
      const tap = child.stdio[3];
      if (tap && typeof tap !== 'number' && 'on' in tap) {
        this.frameTap.attach(tap as NodeJS.ReadableStream as never);
      }
    }
    child.on('error', (error) => {
      log.error(`${this.camera.name}: failed to spawn ffmpeg`, error);
      this.onExit(-1);
    });
    child.on('close', (code) => this.onExit(code ?? -1));

    this.watchdog = setInterval(() => this.checkStall(), 5000);
  }

  stop(): void {
    this.stopping = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    if (this.watchdog) clearInterval(this.watchdog);
    this.restartTimer = null;
    this.watchdog = null;
    this.closeMotionEvent();
    if (this.child) {
      this.child.kill('SIGTERM');
      const child = this.child;
      setTimeout(() => { if (!child.killed) child.kill('SIGKILL'); }, 4000).unref();
      this.child = null;
    }
    this.setState(this.camera.enabled === 1 ? 'offline' : 'disabled');
  }

  /** Swap in new settings, restarting ffmpeg only if the pipeline changed. */
  update(next: CameraRow): void {
    const needsRestart = RESTART_KEYS.some((key) => this.camera[key] !== next[key]);
    this.camera = next;
    this.detector.configure({ sensitivity: next.motion_sensitivity });
    if (!needsRestart) return;
    log.info(`${next.name}: configuration changed, restarting pipeline`);
    this.restart(0);
  }

  private restart(delayMs: number): void {
    if (this.child) {
      this.child.removeAllListeners('close');
      this.child.kill('SIGTERM');
      this.child = null;
    }
    if (this.watchdog) { clearInterval(this.watchdog); this.watchdog = null; }
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.stopping = false;
      this.start();
    }, delayMs);
  }

  private onFrames(chunk: Buffer): void {
    const now = Date.now();
    this.lastFrameAt = now;
    if (this.camera.state !== 'streaming') {
      this.setState('streaming');
      this.backoff = 1000;
      this.resolveOffline();
    }
    if (this.camera.motion_enabled !== 1) return;

    for (const update of this.detector.push(chunk, now)) {
      this.peakLevel = Math.max(this.peakLevel, update.level);
      if (now - this.lastLevelEmit > MOTION_LEVEL_THROTTLE_MS) {
        this.lastLevelEmit = now;
        bus.emit('motion.level', { cameraId: this.camera.id, level: update.level, at: now });
      }
      if (update.transition === 'start') this.openMotionEvent(now, update.level);
      if (update.transition === 'end') this.closeMotionEvent(now);
    }
  }

  private openMotionEvent(now: number, level: number): void {
    if (this.openMotionEventId) return;
    this.peakLevel = level;
    this.motionStartedAt = now;
    const event = createEvent({
      cameraId: this.camera.id,
      type: 'motion',
      severity: 'warning',
      startedAt: now,
      message: `Motion detected on ${this.camera.name}`,
      meta: { level: Number(level.toFixed(4)) },
    });
    this.openMotionEventId = event.id;
    const thumb = this.captureThumb(event.id);
    if (thumb) {
      const withThumb = { ...event, thumb };
      bus.emit('event.new', withThumb);
    } else {
      bus.emit('event.new', event);
    }
    log.info(`${this.camera.name}: motion started (level ${(level * 100).toFixed(1)}%)`);
  }

  private closeMotionEvent(now = Date.now()): void {
    if (!this.openMotionEventId) return;
    const closed = closeEvent(this.openMotionEventId, now, {
      level: Number(this.peakLevel.toFixed(4)),
      durationMs: now - this.motionStartedAt,
    });
    this.openMotionEventId = null;
    this.peakLevel = 0;
    if (closed) bus.emit('event.updated', closed);
  }

  /** Freeze the current snapshot as this event's thumbnail. */
  private captureThumb(eventId: string): string | null {
    try {
      if (!fs.existsSync(this.paths.snapshotFile)) return null;
      const target = path.join(config.thumbDir, `${eventId}.jpg`);
      fs.copyFileSync(this.paths.snapshotFile, target);
      const relative = `thumbs/${eventId}.jpg`;
      // Persist alongside the event row so the log can render it later.
      run('UPDATE events SET thumb = ? WHERE id = ?', relative, eventId);
      return relative;
    } catch {
      return null;
    }
  }

  private onStderr(text: string): void {
    for (const line of text.split('\n').map((entry) => entry.trim()).filter(Boolean)) {
      this.stderrTail.push(line);
      if (this.stderrTail.length > 20) this.stderrTail.shift();
      log.debug(`${this.camera.name}: ${line}`);
    }
  }

  private checkStall(): void {
    if (!this.child) return;
    if (Date.now() - this.lastFrameAt < STALL_TIMEOUT_MS) return;
    log.warn(`${this.camera.name}: no frames for ${STALL_TIMEOUT_MS / 1000}s, restarting`);
    this.markOffline('Stream stalled');
    this.restart(this.nextBackoff());
  }

  private onExit(code: number): void {
    this.child = null;
    if (this.watchdog) { clearInterval(this.watchdog); this.watchdog = null; }
    this.closeMotionEvent();
    if (this.stopping) return;
    const detail = this.stderrTail.slice(-3).join(' | ') || `ffmpeg exited with code ${code}`;
    log.warn(`${this.camera.name}: pipeline exited (${code})`, detail);
    this.markOffline(detail);
    this.restart(this.nextBackoff());
  }

  private nextBackoff(): number {
    const delay = this.backoff;
    this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
    return delay;
  }

  private markOffline(reason: string): void {
    this.setState('offline', reason);
    if (this.offlineEventId) return;
    const event = createEvent({
      cameraId: this.camera.id,
      type: 'camera.offline',
      severity: 'alarm',
      message: `${this.camera.name} went offline`,
      meta: { reason },
    });
    this.offlineEventId = event.id;
    bus.emit('event.new', event);
  }

  private resolveOffline(): void {
    if (!this.offlineEventId) return;
    const closed = closeEvent(this.offlineEventId, Date.now());
    this.offlineEventId = null;
    if (closed) bus.emit('event.updated', closed);
    const event = createEvent({
      cameraId: this.camera.id,
      type: 'camera.online',
      severity: 'info',
      endedAt: Date.now(),
      message: `${this.camera.name} is streaming`,
    });
    bus.emit('event.new', event);
  }

  private setState(state: CameraState, error = ''): void {
    if (this.camera.state === state && this.camera.last_error === error) return;
    this.camera = { ...this.camera, state, last_error: error };
    setCameraState(this.camera.id, state, error);
    bus.emit('camera.state', { cameraId: this.camera.id, state, error });
  }

  /** A stale playlist from a previous run makes players stick on dead segments. */
  private clearStaleLive(): void {
    try {
      for (const entry of fs.readdirSync(this.paths.liveDir)) {
        if (entry.endsWith('.m3u8') || entry.endsWith('.ts')) {
          fs.rmSync(path.join(this.paths.liveDir, entry), { force: true });
        }
      }
    } catch {
      /* directory may not exist yet */
    }
  }
}
