import { localisePlates } from './localise.js';
import type { DetectionResult, PlateDetector } from './detector.js';

/**
 * The dependency-free detector: horizontal-gradient density, filtered on plate
 * geometry. It needs no model and no runtime, which is why it stays the
 * fallback, but it only finds plates roughly square-on to the camera.
 */
export class GradientPlateDetector implements PlateDetector {
  readonly id = 'gradient' as const;
  readonly label = 'Gradient heuristic';

  async ready(): Promise<{ ok: boolean; detail: string }> {
    return { ok: true, detail: 'built in; no model required' };
  }

  async detect(jpeg: Buffer, maxCandidates: number): Promise<DetectionResult> {
    const located = await localisePlates(jpeg, maxCandidates);
    return {
      candidates: located.candidates.map((candidate) => ({
        rect: candidate.rect,
        bbox: candidate.bbox,
        score: Math.min(1, candidate.score / 3000),
      })),
      width: located.width,
      height: located.height,
    };
  }
}
