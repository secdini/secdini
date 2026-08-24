import type { Permission } from '../auth/permissions.js';

/** A decoded frame handed to an engine. */
export interface AnalyticsFrame {
  cameraId: string;
  /** Wall clock of the frame, epoch ms. */
  at: number;
  jpeg: Buffer;
}

export interface BoundingBox {
  /** Normalised 0..1 against the analysed frame. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DetectedObject {
  class: 'plate' | 'face';
  confidence: number;
  bbox: BoundingBox;
  /** Plate reading, after grammar correction. */
  text?: string;
  /** What the recogniser actually returned, before any correction. */
  rawText?: string;
  /** Biometric template. Stored apart from the object and purged separately. */
  embedding?: Float32Array;
  attributes?: Record<string, string | number>;
  /** A crop of the detection, for the object list and for review. */
  thumbnail?: Buffer;
}

export interface AnalyticsEngine {
  id: 'plate' | 'face';
  label: string;
  /** Holding this permission is required to see anything the engine produces. */
  permission: Permission;
  /** Whether the engine is usable right now (models present, switch on). */
  ready(): Promise<{ ok: boolean; detail: string }>;
  analyse(frame: AnalyticsFrame): Promise<DetectedObject[]>;
}

/** Per-camera engine configuration, stored as JSON on the camera row. */
export interface CameraAnalytics {
  plate?: {
    enabled: boolean;
    /** Reject reads below this. */
    minConfidence?: number;
    /** Plate format grammar to validate and correct against. */
    grammar?: string;
  };
  face?: {
    enabled: boolean;
    /**
     * Why this camera runs biometric identification. Recorded because most
     * data-protection regimes require a stated basis before it is switched on.
     */
    purpose?: string;
    minConfidence?: number;
    /**
     * Keep a template for every face seen, not only watchlist matches. Off by
     * default: storing a biometric record of everyone who walks past is a much
     * larger commitment than matching against a named list.
     */
    storeAllDetections?: boolean;
  };
}

export function parseCameraAnalytics(raw: string): CameraAnalytics {
  try {
    const parsed = JSON.parse(raw) as CameraAnalytics;
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}
