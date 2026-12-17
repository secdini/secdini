import { logger } from '../../util/log.js';

const log = logger('opencv');

/** The slice of OpenCV.js this codebase uses. */
export type OpenCv = any;

let loading: Promise<OpenCv> | null = null;

/**
 * OpenCV.js initialises its WebAssembly asynchronously and only resolves once
 * the runtime is up, so the module is awaited rather than required.
 */
export function loadOpenCv(): Promise<OpenCv> {
  if (loading) return loading;
  loading = (async () => {
    const started = Date.now();
    const module = await import('@techstark/opencv-js');
    const cv = await ((module as unknown as { default?: unknown }).default ?? module);
    log.info(`runtime ready in ${Date.now() - started} ms`);
    return cv as OpenCv;
  })();
  return loading;
}

export async function openCvAvailable(): Promise<boolean> {
  try {
    const cv = await loadOpenCv();
    return typeof cv.warpPerspective === 'function';
  } catch {
    return false;
  }
}
