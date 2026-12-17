import type { Readable } from 'node:stream';
import { logger } from '../util/log.js';

const log = logger('frames');

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);
/** A frame larger than this means the stream has desynchronised. */
const MAX_FRAME_BYTES = 4 * 1024 * 1024;

export interface CapturedFrame {
  jpeg: Buffer<ArrayBufferLike>;
  at: number;
}

/**
 * Reads the MJPEG side-channel ffmpeg writes on fd 3 and keeps only the most
 * recent whole frame.
 *
 * The pipe is drained unconditionally. If it were allowed to fill, ffmpeg would
 * block on the write and the camera's live and recording outputs would stall
 * with it — so frames the analytics queue is too busy to look at are dropped
 * here rather than being left in the pipe.
 */
export class FrameTap {
  private pending: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private latest: CapturedFrame | null = null;
  private dropped = 0;
  private captured = 0;

  constructor(private readonly cameraId: string) {}

  attach(stream: Readable): void {
    stream.on('data', (chunk: Buffer) => this.consume(chunk));
    stream.on('error', (error) => log.debug(`${this.cameraId}: frame pipe error`, error));
  }

  /** Take the newest frame, if there is one that has not been taken yet. */
  take(): CapturedFrame | null {
    const frame = this.latest;
    this.latest = null;
    return frame;
  }

  peek(): CapturedFrame | null {
    return this.latest;
  }

  get stats(): { captured: number; dropped: number } {
    return { captured: this.captured, dropped: this.dropped };
  }

  reset(): void {
    this.pending = Buffer.alloc(0);
    this.latest = null;
  }

  private consume(chunk: Buffer<ArrayBufferLike>): void {
    this.pending = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);

    // Walk out every complete JPEG in the buffer; only the last one is kept.
    for (;;) {
      const start = this.pending.indexOf(SOI);
      if (start < 0) {
        if (this.pending.length > MAX_FRAME_BYTES) this.pending = Buffer.alloc(0);
        return;
      }
      const end = this.pending.indexOf(EOI, start + 2);
      if (end < 0) {
        if (this.pending.length > MAX_FRAME_BYTES) {
          log.warn(`${this.cameraId}: frame pipe desynchronised, resetting`);
          this.pending = Buffer.alloc(0);
        }
        return;
      }
      const jpeg = Buffer.from(this.pending.subarray(start, end + 2));
      this.pending = this.pending.subarray(end + 2);
      if (this.latest) this.dropped += 1;
      this.captured += 1;
      this.latest = { jpeg, at: Date.now() };
    }
  }
}
