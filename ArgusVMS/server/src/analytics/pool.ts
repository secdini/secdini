import { Worker } from 'node:worker_threads';
import { logger } from '../util/log.js';
import type { CameraAnalytics, DetectedObject } from './types.js';
import type { WithoutId, WorkerPolicy, WorkerReply, WorkerRequest, WorkerStatus } from './protocol.js';

const log = logger('analytics-worker');

/** How long one frame may take before the worker is assumed wedged. */
const CALL_TIMEOUT_MS = 30_000;
const RESTART_DELAY_MS = 5_000;

type Pending = {
  resolve: (reply: WorkerReply) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

/**
 * The main thread's handle on the recognition worker.
 *
 * Everything here is deliberately tolerant: a worker that dies is restarted,
 * a frame that times out is dropped rather than retried, and a worker that
 * cannot be started at all leaves the server running without recognition
 * rather than not running at all.
 */
class AnalyticsPool {
  private worker: Worker | null = null;
  private starting = false;
  private failed = false;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private lastStatus: WorkerStatus | null = null;

  /** Whether recognition can run at all. */
  get usable(): boolean {
    return !this.failed;
  }

  get status(): WorkerStatus | null {
    return this.lastStatus;
  }

  start(): void {
    if (this.worker || this.starting || this.failed) return;
    this.starting = true;
    try {
      // Under tsx the sibling resolves to worker.ts; from dist it is worker.js.
      // The loader flags the server was started with have to reach the worker
      // too, or it cannot load TypeScript.
      const worker = new Worker(new URL('./worker.js', import.meta.url), {
        execArgv: process.execArgv,
      });
      worker.on('message', (reply: WorkerReply) => this.settle(reply));
      worker.on('error', (error) => {
        log.error('recognition worker failed', error);
        this.recycle();
      });
      worker.on('exit', (code) => {
        if (code !== 0) log.warn(`recognition worker exited with code ${code}`);
        this.recycle();
      });
      // The thread must not hold the process open on shutdown.
      worker.unref();
      this.worker = worker;
      log.info('recognition worker started');
    } catch (error) {
      this.failed = true;
      log.error('could not start the recognition worker; recognition is unavailable', error);
    } finally {
      this.starting = false;
    }
  }

  stop(): void {
    const worker = this.worker;
    this.worker = null;
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error('the recognition worker is shutting down'));
    }
    this.pending.clear();
    void worker?.terminate();
  }

  private recycle(): void {
    const worker = this.worker;
    this.worker = null;
    void worker?.terminate();
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error('the recognition worker stopped mid-frame'));
    }
    this.pending.clear();
    // Give it a moment, then let the next frame bring it back up.
    setTimeout(() => this.start(), RESTART_DELAY_MS).unref();
  }

  private settle(reply: WorkerReply): void {
    const pending = this.pending.get(reply.id);
    if (!pending) return;
    this.pending.delete(reply.id);
    clearTimeout(pending.timer);
    pending.resolve(reply);
  }

  private send(request: WithoutId<WorkerRequest>): Promise<WorkerReply> {
    this.start();
    const worker = this.worker;
    if (!worker) return Promise.reject(new Error('no recognition worker'));

    const id = this.nextId++;
    return new Promise<WorkerReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`recognition timed out after ${CALL_TIMEOUT_MS} ms`));
      }, CALL_TIMEOUT_MS);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      worker.postMessage({ ...request, id } as WorkerRequest);
    });
  }

  async refreshStatus(policy: WorkerPolicy): Promise<WorkerStatus | null> {
    try {
      const reply = await this.send({ op: 'status', policy });
      if (reply.ok && 'status' in reply) {
        this.lastStatus = reply.status;
        return reply.status;
      }
      if (!reply.ok) log.warn(`recognition status unavailable: ${reply.error}`);
    } catch (error) {
      log.warn(`recognition status unavailable: ${error instanceof Error ? error.message : error}`);
    }
    return this.lastStatus;
  }

  async analyse(
    cameraId: string,
    at: number,
    jpeg: Buffer,
    cameraConfig: CameraAnalytics,
    policy: WorkerPolicy,
  ): Promise<DetectedObject[]> {
    const wantPlate = cameraConfig.plate?.enabled === true;
    const wantFace = cameraConfig.face?.enabled === true && policy.faceEnabled;
    if (!wantPlate && !wantFace) return [];

    const reply = await this.send({
      op: 'analyse',
      cameraId,
      at,
      // Copied, not transferred: the caller still owns this frame.
      jpeg: new Uint8Array(jpeg),
      policy,
      ...(wantPlate
        ? {
          plate: {
            grammarId: cameraConfig.plate?.grammar,
            minConfidence: cameraConfig.plate?.minConfidence,
          },
        }
        : {}),
      ...(wantFace ? { face: { minConfidence: cameraConfig.face?.minConfidence } } : {}),
    });

    if (!reply.ok) throw new Error(reply.error);
    if (!('detections' in reply)) return [];
    // Buffers and typed arrays survive the structured clone; rebuild the ones
    // the rest of the system expects to be Node Buffers.
    return reply.detections.map((detection) => ({
      ...detection,
      ...(detection.thumbnail ? { thumbnail: Buffer.from(detection.thumbnail) } : {}),
    }));
  }
}

export const analyticsPool = new AnalyticsPool();
