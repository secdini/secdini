import { config } from '../config.js';

const FRAME_BYTES = config.motionWidth * config.motionHeight;

export interface MotionUpdate {
  /** Fraction of the frame that changed, 0..1. */
  level: number;
  /** True while the detector considers the scene to be in motion. */
  active: boolean;
  /** Set on the frame where motion starts, cleared on the frame where it ends. */
  transition: 'start' | 'end' | null;
}

export interface MotionOptions {
  /** 0 (only large changes) .. 100 (a twitch is enough). */
  sensitivity: number;
  /** Frames of motion required before an event opens. */
  confirmFrames?: number;
  /** Quiet time before an open event closes. */
  cooldownMs?: number;
}

/**
 * Frame-difference detector fed by ffmpeg's greyscale tap.
 *
 * It works on a 64x48 luma grid, so a frame costs three kilobytes and a
 * comparison costs one pass — cheap enough to run for every camera on the
 * server without touching the decoder twice.
 */
export class MotionDetector {
  private previous: Buffer<ArrayBufferLike> | null = null;
  private pending: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private consecutive = 0;
  private active = false;
  private lastMotionAt = 0;
  private options: Required<MotionOptions>;

  constructor(options: MotionOptions) {
    this.options = {
      sensitivity: options.sensitivity,
      confirmFrames: options.confirmFrames ?? 2,
      cooldownMs: options.cooldownMs ?? 6000,
    };
  }

  configure(options: Partial<MotionOptions>): void {
    this.options = { ...this.options, ...options };
  }

  get isActive(): boolean {
    return this.active;
  }

  /** Pixel delta that counts as "changed". Higher sensitivity notices less. */
  private get pixelThreshold(): number {
    const s = Math.min(100, Math.max(0, this.options.sensitivity));
    return Math.round(34 - (s / 100) * 26);
  }

  /**
   * Fraction of changed pixels needed to call the frame "moving". A person
   * crossing a normally framed scene shifts on the order of one percent of the
   * grid between frames, so the usable band is narrow and curved rather than
   * linear: mid sensitivity sits near 1%, and the ends open out to 5% and 0.2%.
   */
  private get areaThreshold(): number {
    const s = Math.min(100, Math.max(0, this.options.sensitivity));
    const remaining = (100 - s) / 100;
    return 0.002 + 0.048 * remaining * remaining;
  }

  /** Feed raw bytes from the ffmpeg pipe; returns one update per whole frame. */
  push(chunk: Buffer<ArrayBufferLike>, now = Date.now()): MotionUpdate[] {
    this.pending = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
    const updates: MotionUpdate[] = [];
    while (this.pending.length >= FRAME_BYTES) {
      const frame = this.pending.subarray(0, FRAME_BYTES);
      this.pending = this.pending.subarray(FRAME_BYTES);
      updates.push(this.compare(Buffer.from(frame), now));
    }
    return updates;
  }

  /** Called when the stream drops so a restart does not fire a phantom event. */
  reset(): void {
    this.previous = null;
    this.pending = Buffer.alloc(0);
    this.consecutive = 0;
  }

  private compare(frame: Buffer<ArrayBufferLike>, now: number): MotionUpdate {
    const previous = this.previous;
    this.previous = frame;
    if (!previous) return { level: 0, active: this.active, transition: null };

    const threshold = this.pixelThreshold;
    let changed = 0;
    for (let i = 0; i < FRAME_BYTES; i += 1) {
      const delta = frame[i]! - previous[i]!;
      if (delta > threshold || delta < -threshold) changed += 1;
    }
    const level = changed / FRAME_BYTES;

    // A change across almost the whole frame is the lights going on or the
    // camera being moved, not a subject. Rebaseline instead of firing.
    if (level > 0.82) {
      this.consecutive = 0;
      return { level, active: this.active, transition: null };
    }

    const moving = level >= this.areaThreshold;
    if (moving) {
      this.consecutive += 1;
      this.lastMotionAt = now;
      if (!this.active && this.consecutive >= this.options.confirmFrames) {
        this.active = true;
        return { level, active: true, transition: 'start' };
      }
    } else {
      this.consecutive = 0;
      if (this.active && now - this.lastMotionAt >= this.options.cooldownMs) {
        this.active = false;
        return { level, active: false, transition: 'end' };
      }
    }
    return { level, active: this.active, transition: null };
  }
}
