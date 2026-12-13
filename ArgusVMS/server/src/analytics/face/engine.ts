import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { config } from '../../config.js';
import { logger } from '../../util/log.js';
import type { AnalyticsEngine, AnalyticsFrame, DetectedObject } from '../types.js';

const log = logger('face');

/** Files the engine needs on disk before it can run. */
export const REQUIRED_MODELS = [
  'tiny_face_detector_model-weights_manifest.json',
  'tiny_face_detector_model-shard1',
  'face_landmark_68_model-weights_manifest.json',
  'face_landmark_68_model-shard1',
  'face_recognition_model-weights_manifest.json',
  'face_recognition_model-shard1',
  'face_recognition_model-shard2',
];

const DETECTOR_INPUT_SIZE = 416;
const MIN_SCORE = 0.5;
/** Faces smaller than this fraction of frame width are too coarse to embed. */
const MIN_RELATIVE_WIDTH = 0.04;
/** Cap the work a single crowded frame can cost. */
const MAX_FACES = 5;

export interface FaceEngineOptions {
  /** The system biometric switch. Required: nothing here may assume it. */
  enabled: boolean;
  minConfidence?: number;
}

export function modelsPresent(dir = config.modelDir): boolean {
  return REQUIRED_MODELS.every((file) => fs.existsSync(path.join(dir, file)));
}

/**
 * Face detection and 128-dimension embeddings.
 *
 * The engine is deliberately inert unless three separate things are true: the
 * model files are present, the system biometric switch is on, and the camera
 * has face recognition enabled with a stated purpose. Any one of them missing
 * and no face is ever embedded.
 */
export class FaceEngine implements AnalyticsEngine<FaceEngineOptions, [boolean]> {
  readonly id = 'face' as const;
  readonly label = 'Face recognition';
  readonly permission = 'analytics.face' as const;

  private api: typeof import('face-api.js') | null = null;
  private tf: typeof import('@tensorflow/tfjs-core') | null = null;
  private loading: Promise<boolean> | null = null;

  async ready(enabled: boolean): Promise<{ ok: boolean; detail: string; provisional?: boolean }> {
    if (!modelsPresent()) {
      return {
        ok: false,
        detail: `model files missing from ${config.modelDir} — run "npm run fetch-models"`,
      };
    }
    // Loading the weights costs several hundred megabytes of resident memory
    // and a few seconds, and the engine is forbidden to run at all until the
    // biometric switch is on. Until then, "ready" is answered from the files
    // being present; the weights load on the first frame that may use them.
    if (!enabled) {
      return {
        ok: true,
        provisional: true,
        detail: `models present in ${config.modelDir}; they load once the biometric switch is turned on`,
      };
    }
    const loaded = await this.load();
    if (!loaded) return { ok: false, detail: 'models present but the runtime failed to initialise' };
    return {
      ok: true,
      detail: `models loaded from ${config.modelDir} (CPU backend; expect roughly two seconds per frame)`,
    };
  }

  private load(): Promise<boolean> {
    if (this.loading) return this.loading;
    this.loading = (async () => {
      try {
        const [api, tf] = await Promise.all([import('face-api.js'), import('@tensorflow/tfjs-core')]);
        this.api = api;
        this.tf = tf;
        const started = Date.now();
        await api.nets.tinyFaceDetector.loadFromDisk(config.modelDir);
        await api.nets.faceLandmark68Net.loadFromDisk(config.modelDir);
        await api.nets.faceRecognitionNet.loadFromDisk(config.modelDir);
        log.info(`models loaded in ${Date.now() - started} ms`);
        return true;
      } catch (error) {
        log.error('could not load face models', error);
        this.api = null;
        return false;
      }
    })();
    return this.loading;
  }

  async analyse(frame: AnalyticsFrame, options: FaceEngineOptions): Promise<DetectedObject[]> {
    // The master switch is checked here as well as by the dispatcher: this is
    // the last point before a biometric template would come into existence, so
    // the caller has to state it rather than leave it to a default.
    if (!options.enabled) return [];
    if (!await this.load() || !this.api || !this.tf) return [];

    const api = this.api;
    const tf = this.tf;
    const minScore = options.minConfidence ?? MIN_SCORE;

    const { data, info } = await sharp(frame.jpeg).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const input = tf.tensor3d(new Uint8Array(data), [info.height, info.width, 3]);

    try {
      const results = await api
        .detectAllFaces(input as never, new api.TinyFaceDetectorOptions({
          inputSize: DETECTOR_INPUT_SIZE,
          scoreThreshold: minScore,
        }))
        .withFaceLandmarks()
        .withFaceDescriptors();

      const found: DetectedObject[] = [];
      for (const result of results.slice(0, MAX_FACES)) {
        const box = result.detection.box;
        const relativeWidth = box.width / info.width;
        if (relativeWidth < MIN_RELATIVE_WIDTH) continue;

        const bbox = {
          x: box.x / info.width,
          y: box.y / info.height,
          w: box.width / info.width,
          h: box.height / info.height,
        };

        found.push({
          class: 'face',
          confidence: result.detection.score,
          bbox,
          embedding: Float32Array.from(result.descriptor),
          attributes: {
            width: Math.round(box.width),
            height: Math.round(box.height),
          },
          thumbnail: await this.crop(frame.jpeg, box, info.width, info.height),
        });
      }
      return found;
    } catch (error) {
      log.warn('face analysis failed', error);
      return [];
    } finally {
      input.dispose();
    }
  }

  private async crop(
    jpeg: Buffer,
    box: { x: number; y: number; width: number; height: number },
    frameWidth: number,
    frameHeight: number,
  ): Promise<Buffer | undefined> {
    // A little context around the face makes review possible; a tight crop of
    // a jaw tells a reviewer nothing.
    const pad = Math.round(box.width * 0.35);
    const left = Math.max(0, Math.round(box.x) - pad);
    const top = Math.max(0, Math.round(box.y) - pad);
    const width = Math.min(frameWidth - left, Math.round(box.width) + pad * 2);
    const height = Math.min(frameHeight - top, Math.round(box.height) + pad * 2);
    if (width < 8 || height < 8) return undefined;
    try {
      return await sharp(jpeg)
        .extract({ left, top, width, height })
        .resize({ width: 160, height: 160, fit: 'cover' })
        .jpeg({ quality: 82 })
        .toBuffer();
    } catch {
      return undefined;
    }
  }
}
