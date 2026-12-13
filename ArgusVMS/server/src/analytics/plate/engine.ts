import { logger } from '../../util/log.js';
import type { AnalyticsEngine, AnalyticsFrame, DetectedObject } from '../types.js';
import type { PlateDetector } from './detector.js';
import { GradientPlateDetector } from './gradient.js';
import { applyGrammar, bestGrammarFit, grammarById } from './grammar.js';
import { NeuralPlateDetector } from './neural.js';
import { ocrAvailable, readPlate } from './ocr.js';
import { cropUpright, encodeCropForStorage, rectifyQuad } from './rectify.js';

const log = logger('plate');

const MIN_CONFIDENCE = 0.35;
const MAX_CANDIDATES = 4;

export type DetectorChoice = 'auto' | 'neural' | 'gradient';

export interface PlateEngineOptions {
  grammarId?: string;
  minConfidence?: number;
  /** Which localiser to try, from the system policy. */
  detector?: DetectorChoice;
}

/**
 * Licence plate reading: detect, rectify, OCR, then hold the result against the
 * plate grammar. One frame produces a candidate reading, not an answer — the
 * dispatcher votes across the frames of a track before anything is claimed.
 */
export class PlateEngine implements AnalyticsEngine<PlateEngineOptions> {
  readonly id = 'plate' as const;
  readonly label = 'Licence plate reader';
  readonly permission = 'analytics.view' as const;

  private readonly gradient = new GradientPlateDetector();
  private readonly neural = new NeuralPlateDetector();
  private neuralReady: { ok: boolean; detail: string } | null = null;
  private lastChoice: DetectorChoice | null = null;

  constructor(private readonly options: PlateEngineOptions = {}) {}

  async ready(): Promise<{ ok: boolean; detail: string }> {
    const ocr = await ocrAvailable();
    if (!ocr) {
      return { ok: false, detail: 'Tesseract is not installed; install tesseract-ocr to read plates' };
    }
    const order = await this.detectorOrder();
    const names = order.map((detector) => detector.label.toLowerCase()).join(', then ');
    return { ok: true, detail: `Tesseract, reading behind ${names}` };
  }

  /** Detector status, for the admin screen. */
  async detectors(): Promise<Array<{ id: string; label: string; ok: boolean; detail: string; active: boolean }>> {
    const order = await this.detectorOrder();
    const active = new Set(order.map((detector) => detector.id));
    const gradientState = await this.gradient.ready();
    const neuralState = this.neuralReady ?? await this.neural.ready();
    return [
      { id: 'gradient', label: this.gradient.label, ...gradientState, active: active.has('gradient') },
      { id: 'neural', label: this.neural.label, ...neuralState, active: active.has('neural') },
    ];
  }

  /**
   * The detectors to try, in order.
   *
   * On every scene this repository can generate and measure, the heuristic
   * reads plates that the neural detector misses, so `auto` runs it first and
   * only reaches for the network when the heuristic comes back with nothing.
   * Ordered that way the network can add a read but never take one away, which
   * is the only claim the evidence here supports.
   */
  private async detectorOrder(): Promise<PlateDetector[]> {
    const choice = this.options.detector ?? 'auto';
    if (choice === 'gradient') return [this.gradient];

    if (this.neuralReady === null || this.lastChoice !== choice) {
      this.lastChoice = choice;
      this.neuralReady = await this.neural.ready();
      log.info(`neural detector ${this.neuralReady.ok ? 'available' : 'unavailable'} — ${this.neuralReady.detail}`);
    }

    if (!this.neuralReady.ok) {
      if (choice === 'neural') log.warn('the neural detector was asked for but is unavailable');
      return [this.gradient];
    }
    return choice === 'neural' ? [this.neural] : [this.gradient, this.neural];
  }

  async analyse(frame: AnalyticsFrame, options: PlateEngineOptions = {}): Promise<DetectedObject[]> {
    const settings = { ...this.options, ...options };
    const minConfidence = settings.minConfidence ?? MIN_CONFIDENCE;

    for (const detector of await this.detectorOrder()) {
      const results = await this.readWith(detector, frame, settings, minConfidence);
      if (results.length > 0) return results;
    }
    return [];
  }

  private async readWith(
    detector: PlateDetector,
    frame: AnalyticsFrame,
    settings: PlateEngineOptions,
    minConfidence: number,
  ): Promise<DetectedObject[]> {
    const detected = await detector.detect(frame.jpeg, MAX_CANDIDATES);
    if (detected.candidates.length === 0) return [];

    const results: DetectedObject[] = [];

    for (const candidate of detected.candidates) {
      // A quad means the plate's corners are known, so it can be warped square
      // before the recogniser sees it; without one, an upright crop is all
      // there is.
      const rectified = candidate.quad
        ? await rectifyQuad(frame.jpeg, candidate.quad, candidate.rect)
        : null;
      const crop = rectified ?? await cropUpright(frame.jpeg, candidate.rect);
      if (!crop) continue;

      const reading = await readPlate(crop);
      if (!reading) continue;

      const grammar = settings.grammarId
        ? {
          grammar: grammarById(settings.grammarId),
          result: applyGrammar(reading.text, grammarById(settings.grammarId)),
        }
        : bestGrammarFit(reading.text);

      // A reading that does not fit any plate shape is usually a sign, a
      // banner, or the back of a lorry — drop it rather than reporting a plate.
      const confidence = reading.confidence * (0.4 + 0.6 * grammar.result.fit);
      if (confidence < minConfidence || grammar.result.text.length < 4) continue;

      results.push({
        class: 'plate',
        confidence,
        bbox: candidate.bbox,
        text: grammar.result.text,
        rawText: reading.text,
        attributes: {
          detector: detector.id,
          rectified: rectified !== null ? 1 : 0,
          grammar: grammar.grammar.id,
          ocrConfidence: Number(reading.confidence.toFixed(3)),
          grammarFit: Number(grammar.result.fit.toFixed(3)),
          corrections: grammar.result.corrections,
        },
        thumbnail: await encodeCropForStorage(crop),
      });
    }

    return results;
  }
}
