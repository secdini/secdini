import sharp from 'sharp';
import { logger } from '../../util/log.js';
import type { AnalyticsEngine, AnalyticsFrame, DetectedObject } from '../types.js';
import { applyGrammar, bestGrammarFit, grammarById } from './grammar.js';
import { localisePlates } from './localise.js';
import { ocrAvailable, readPlate } from './ocr.js';

const log = logger('plate');

/** Plate crops are enlarged to about this height before OCR, never shrunk. */
const TARGET_HEIGHT = 96;
const MIN_CONFIDENCE = 0.35;

export interface PlateEngineOptions {
  grammarId?: string;
  minConfidence?: number;
}

/**
 * Licence plate reading: localise, rectify, OCR, then hold the result against
 * the plate grammar. One frame produces a candidate reading, not an answer —
 * the dispatcher votes across the frames of a track before anything is claimed.
 */
export class PlateEngine implements AnalyticsEngine {
  readonly id = 'plate' as const;
  readonly label = 'Licence plate reader';
  readonly permission = 'analytics.view' as const;

  constructor(private readonly options: PlateEngineOptions = {}) {}

  async ready(): Promise<{ ok: boolean; detail: string }> {
    const ok = await ocrAvailable();
    return ok
      ? { ok: true, detail: 'Tesseract OCR available' }
      : { ok: false, detail: 'Tesseract is not installed; install tesseract-ocr to read plates' };
  }

  async analyse(frame: AnalyticsFrame, options: PlateEngineOptions = {}): Promise<DetectedObject[]> {
    const settings = { ...this.options, ...options };
    const minConfidence = settings.minConfidence ?? MIN_CONFIDENCE;

    const located = await localisePlates(frame.jpeg);
    if (located.candidates.length === 0) return [];

    const results: DetectedObject[] = [];

    for (const candidate of located.candidates) {
      // Enlarging a small plate helps; shrinking a large one only throws away
      // the detail the recogniser needs.
      const scale = Math.max(1, TARGET_HEIGHT / Math.max(1, candidate.rect.height));
      let crop: Buffer;
      try {
        crop = await sharp(frame.jpeg)
          .extract(candidate.rect)
          .greyscale()
          // Upscaling before OCR matters more than it looks: Tesseract is
          // trained on print-sized glyphs and falls apart under about 20 px.
          .resize({
            width: Math.max(64, Math.round(candidate.rect.width * scale)),
            height: Math.max(24, Math.round(candidate.rect.height * scale)),
            kernel: 'lanczos3',
          })
          .normalise()
          .sharpen()
          .png()
          .toBuffer();
      } catch (error) {
        log.debug('crop failed', error);
        continue;
      }

      const reading = await readPlate(crop);
      if (!reading) continue;

      const grammar = settings.grammarId
        ? { grammar: grammarById(settings.grammarId), result: applyGrammar(reading.text, grammarById(settings.grammarId)) }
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
          grammar: grammar.grammar.id,
          ocrConfidence: Number(reading.confidence.toFixed(3)),
          grammarFit: Number(grammar.result.fit.toFixed(3)),
          corrections: grammar.result.corrections,
        },
        thumbnail: crop,
      });
    }

    return results;
  }
}
