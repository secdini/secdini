import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { config } from '../../config.js';
import { logger } from '../../util/log.js';
import { loadOpenCv, type OpenCv } from './opencv.js';
import {
  orderQuad, PLATE_GEOMETRY, quadSize, quadToRect,
  type DetectionResult, type PlateCandidate, type PlateDetector, type Point,
} from './detector.js';

const log = logger('plate-nn');

export const PLATE_MODEL_FILE = 'plate_det.onnx';

/** Longest side the frame is resized to before inference. */
const INFERENCE_SIZE = Number(process.env.ARGUS_PLATE_INFER_SIZE ?? 640);
/** Probability above which a pixel is considered part of a text region. */
const MASK_THRESHOLD = 0.3;
/** Regions scoring below this are dropped. */
const MIN_REGION_SCORE = 0.5;
/**
 * DBNet predicts shrunk regions, so a detection taken at face value clips the
 * characters. The growth is applied along and across the text separately: a
 * plate needs a little room at its ends and rather more above and below, and
 * growing both by the same amount drags in the plate's border and the bodywork
 * behind it — which the recogniser then reads as extra characters.
 */
const GROW_ALONG = 0.04;
const GROW_ACROSS = 0.22;

/** ImageNet normalisation, as PP-OCR was trained with. */
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

type OrtModule = typeof import('onnxruntime-web');

/**
 * A trained text detector (DBNet, PP-OCRv4) standing in for the gradient
 * heuristic.
 *
 * It finds text as oriented quadrilaterals rather than upright boxes, which is
 * the part that matters: a plate photographed from the side is still a
 * quadrilateral the network can outline, and outlining it is what lets the
 * crop be warped square before the recogniser sees it.
 *
 * The model detects text in general, not plates specifically, so plate geometry
 * still does the filtering. That is a deliberate trade: a general text detector
 * is obtainable and robust, where a plate-specific network would be neither
 * without shipping somebody else's weights.
 */
export class NeuralPlateDetector implements PlateDetector {
  readonly id = 'neural' as const;
  readonly label = 'Neural text detector (DBNet)';

  private ort: OrtModule | null = null;
  private cv: OpenCv | null = null;
  private session: import('onnxruntime-web').InferenceSession | null = null;
  private loading: Promise<boolean> | null = null;
  private failure = '';

  get modelPath(): string {
    return path.join(config.modelDir, PLATE_MODEL_FILE);
  }

  async ready(): Promise<{ ok: boolean; detail: string }> {
    if (!fs.existsSync(this.modelPath)) {
      return { ok: false, detail: `${PLATE_MODEL_FILE} not in ${config.modelDir} — run "npm run fetch-models"` };
    }
    const loaded = await this.load();
    if (!loaded) return { ok: false, detail: this.failure || 'the runtime failed to initialise' };
    return { ok: true, detail: `DBNet on WASM at ${INFERENCE_SIZE}px, about half a second a frame` };
  }

  private load(): Promise<boolean> {
    if (this.loading) return this.loading;
    this.loading = (async () => {
      try {
        const ort = await import('onnxruntime-web');
        // One thread: the analytics worker is already serialised, and WASM
        // threading needs cross-origin isolation that Node does not give us.
        ort.env.wasm.numThreads = 1;
        ort.env.logLevel = 'error';
        this.ort = ort;

        const started = Date.now();
        this.session = await ort.InferenceSession.create(this.modelPath, { executionProviders: ['wasm'] });
        this.cv = await loadOpenCv();
        log.info(`detector ready in ${Date.now() - started} ms`);
        return true;
      } catch (error) {
        this.failure = error instanceof Error ? error.message : String(error);
        log.warn('could not start the neural detector', error);
        this.session = null;
        return false;
      }
    })();
    return this.loading;
  }

  async detect(jpeg: Buffer, maxCandidates: number): Promise<DetectionResult> {
    if (!await this.load() || !this.session || !this.ort || !this.cv) {
      return { candidates: [], width: 0, height: 0 };
    }

    const metadata = await sharp(jpeg).metadata();
    const frameWidth = metadata.width ?? 0;
    const frameHeight = metadata.height ?? 0;
    if (frameWidth === 0 || frameHeight === 0) return { candidates: [], width: 0, height: 0 };

    // DBNet needs both sides to be multiples of 32.
    const scale = Math.min(1, INFERENCE_SIZE / Math.max(frameWidth, frameHeight));
    const inputWidth = Math.max(32, Math.round((frameWidth * scale) / 32) * 32);
    const inputHeight = Math.max(32, Math.round((frameHeight * scale) / 32) * 32);

    const { data } = await sharp(jpeg)
      .resize(inputWidth, inputHeight, { fit: 'fill' })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const pixels = inputWidth * inputHeight;
    const tensorData = new Float32Array(3 * pixels);
    for (let i = 0; i < pixels; i += 1) {
      const offset = i * 3;
      tensorData[i] = (data[offset]! / 255 - MEAN[0]!) / STD[0]!;
      tensorData[pixels + i] = (data[offset + 1]! / 255 - MEAN[1]!) / STD[1]!;
      tensorData[pixels * 2 + i] = (data[offset + 2]! / 255 - MEAN[2]!) / STD[2]!;
    }

    const input = new this.ort.Tensor('float32', tensorData, [1, 3, inputHeight, inputWidth]);
    const output = await this.session.run({ [this.session.inputNames[0]!]: input });
    const probability = output[this.session.outputNames[0]!];
    if (!probability) return { candidates: [], width: frameWidth, height: frameHeight };

    const map = probability.data as Float32Array;
    const candidates = this.regionsFromProbabilityMap(
      map, inputWidth, inputHeight, frameWidth / inputWidth, frameHeight / inputHeight, frameWidth, frameHeight,
    );

    candidates.sort((a, b) => b.score - a.score);
    return { candidates: candidates.slice(0, maxCandidates), width: frameWidth, height: frameHeight };
  }

  /**
   * Turn the probability map into oriented boxes.
   *
   * The map is thresholded into a mask, each connected region is enclosed by
   * its minimum-area rotated rectangle, and that rectangle is grown back out —
   * DBNet is trained to predict shrunk regions, so a detection taken at face
   * value clips the characters at the edges.
   */
  private regionsFromProbabilityMap(
    map: Float32Array,
    width: number,
    height: number,
    scaleX: number,
    scaleY: number,
    frameWidth: number,
    frameHeight: number,
  ): PlateCandidate[] {
    const cv = this.cv!;
    const mask = new Uint8Array(width * height);
    for (let i = 0; i < mask.length; i += 1) mask[i] = map[i]! > MASK_THRESHOLD ? 255 : 0;

    // Writing straight into the Mat's heap view avoids marshalling a
    // four-hundred-thousand element JavaScript array on every frame.
    const binary = new cv.Mat(height, width, cv.CV_8UC1);
    binary.data.set(mask);
    const contours = new cv.MatVector();
    const hierarchy = new cv.Mat();
    const found: PlateCandidate[] = [];

    try {
      cv.findContours(binary, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

      for (let i = 0; i < contours.size(); i += 1) {
        const contour = contours.get(i);
        try {
          if (contour.rows < 4) continue;

          const rotated = cv.minAreaRect(contour);
          if (rotated.size.width < 3 || rotated.size.height < 3) continue;

          const score = this.regionScore(map, width, height, contour);
          if (score < MIN_REGION_SCORE) continue;

          // OpenCV reports a rotated rectangle's sides in whichever order the
          // rotation produced, so the long side has to be identified rather
          // than assumed to be the width.
          const longSide = Math.max(rotated.size.width, rotated.size.height);
          const shortSide = Math.min(rotated.size.width, rotated.size.height);
          const widthIsLong = rotated.size.width >= rotated.size.height;
          const grownLong = longSide * (1 + GROW_ALONG * 2);
          const grownShort = shortSide * (1 + GROW_ACROSS * 2);

          const expanded = {
            center: rotated.center,
            size: {
              width: widthIsLong ? grownLong : grownShort,
              height: widthIsLong ? grownShort : grownLong,
            },
            angle: rotated.angle,
          };

          const corners = cv.RotatedRect.points(expanded) as Point[];
          const quad = orderQuad(corners.map((point) => ({
            x: point.x * scaleX,
            y: point.y * scaleY,
          })));

          const size = quadSize(quad);
          const aspect = size.width / Math.max(size.height, 1);
          if (size.width < PLATE_GEOMETRY.minWidth) continue;
          if (aspect < PLATE_GEOMETRY.minAspect || aspect > PLATE_GEOMETRY.maxAspect) continue;

          const rect = quadToRect(quad, frameWidth, frameHeight);
          found.push({
            quad,
            rect,
            bbox: {
              x: rect.left / frameWidth,
              y: rect.top / frameHeight,
              w: rect.width / frameWidth,
              h: rect.height / frameHeight,
            },
            score,
          });
        } finally {
          contour.delete();
        }
      }
    } finally {
      // WASM memory is not garbage collected; every Mat has to be released.
      binary.delete();
      contours.delete();
      hierarchy.delete();
    }

    return found;
  }

  /**
   * Mean probability inside the region itself.
   *
   * Averaging over an upright bounding box works only for upright text: a
   * slanted region's box is mostly background, and the confident detection
   * inside it averages down into something that looks like noise. Filling the
   * contour into a mask and averaging under that measures the region the
   * network actually predicted, whatever angle it sits at.
   */
  private regionScore(
    map: Float32Array,
    width: number,
    height: number,
    contour: unknown,
  ): number {
    const cv = this.cv!;
    const box = cv.boundingRect(contour);
    const left = Math.max(0, box.x);
    const top = Math.max(0, box.y);
    const right = Math.min(width, box.x + box.width);
    const bottom = Math.min(height, box.y + box.height);
    if (right <= left || bottom <= top) return 0;

    let mask;
    let contours;
    try {
      mask = new cv.Mat.zeros(height, width, cv.CV_8UC1);
      contours = new cv.MatVector();
      contours.push_back(contour);
      cv.drawContours(mask, contours, 0, new cv.Scalar(255), -1);

      const view = mask.data as Uint8Array;
      let total = 0;
      let count = 0;
      for (let y = top; y < bottom; y += 1) {
        const row = y * width;
        for (let x = left; x < right; x += 1) {
          if (view[row + x] === 0) continue;
          total += map[row + x]!;
          count += 1;
        }
      }
      return count > 0 ? total / count : 0;
    } catch {
      return 0;
    } finally {
      mask?.delete();
      contours?.delete();
    }
  }
}
