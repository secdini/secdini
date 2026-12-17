import type { DetectedObject } from './types.js';
import type { DetectorChoice } from './plate/engine.js';

/** What the engines used to read from the database, passed in instead. */
export interface WorkerPolicy {
  faceEnabled: boolean;
  plateDetector: DetectorChoice;
}

export interface EngineState {
  ok: boolean;
  detail: string;
  provisional?: boolean;
}

export interface WorkerStatus {
  plate: EngineState;
  face: EngineState;
  detectors: Array<{ id: string; label: string; ok: boolean; detail: string; active: boolean }>;
}

/** `Omit` over a union collapses it; this keeps each member distinct. */
export type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;

export type WorkerRequest =
  | { id: number; op: 'status'; policy: WorkerPolicy }
  | {
    id: number;
    op: 'analyse';
    cameraId: string;
    at: number;
    jpeg: Uint8Array;
    policy: WorkerPolicy;
    plate?: { grammarId?: string; minConfidence?: number };
    face?: { minConfidence?: number };
  };

export type WorkerReply =
  | { id: number; ok: true; detections: DetectedObject[] }
  | { id: number; ok: true; status: WorkerStatus }
  | { id: number; ok: false; error: string };
