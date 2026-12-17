import sharp from 'sharp';
import { logger } from '../../util/log.js';
import { loadOpenCv } from './opencv.js';
import { quadSize, type Point } from './detector.js';

const log = logger('rectify');

/** Height the rectified plate is produced at, before OCR. */
const TARGET_HEIGHT = 96;
const MAX_WIDTH = 900;
/**
 * Quiet space left around the rectified plate, as a fraction of its height.
 *
 * A crop whose glyphs touch the edge reads badly: the line segmenter has
 * nothing to anchor on and starts splitting characters or inventing them at
 * the border. The margin costs nothing and it is the difference between
 * "7ABC123" and "7FJABC123".
 */
const MARGIN_RATIO = 0.18;

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Warp a plate's quadrilateral onto a square-on rectangle.
 *
 * A plate seen from an angle is a trapezium: the far end is smaller, the
 * characters lean, and the baseline slopes. OCR trained on flat text loses
 * badly on that. Mapping the four corners onto a rectangle undoes the
 * projection and hands the recogniser something close to what it expects.
 *
 * The warp runs on the cropped region rather than the whole frame — the
 * homography is the same either way, and the crop is two orders of magnitude
 * smaller.
 */
export async function rectifyQuad(
  jpeg: Buffer,
  quad: readonly Point[],
  rect: Rect,
): Promise<Buffer | null> {
  let cv;
  try {
    cv = await loadOpenCv();
  } catch (error) {
    log.debug('OpenCV unavailable, falling back to an upright crop', error);
    return null;
  }

  const { width: quadWidth, height: quadHeight } = quadSize(quad);
  if (quadWidth < 8 || quadHeight < 4) return null;

  const scale = TARGET_HEIGHT / quadHeight;
  const plateWidth = Math.min(MAX_WIDTH, Math.max(32, Math.round(quadWidth * scale)));
  const margin = Math.round(TARGET_HEIGHT * MARGIN_RATIO);

  let source;
  let destination;
  let transform;
  let sourcePoints;
  let destinationPoints;

  try {
    const { data, info } = await sharp(jpeg)
      .extract(rect)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    source = new cv.Mat(info.height, info.width, cv.CV_8UC3);
    source.data.set(data);

    // Corners relative to the crop, in the same order the destination expects.
    const local = quad.map((point) => [point.x - rect.left, point.y - rect.top]).flat();
    sourcePoints = cv.matFromArray(4, 1, cv.CV_32FC2, local);
    // The plate fills the output exactly; the quiet border is added afterwards
    // as flat colour. Warping into an inset rectangle instead would fill the
    // margin by replicating edge pixels, and those streaks read as characters.
    destinationPoints = cv.matFromArray(4, 1, cv.CV_32FC2, [
      0, 0,
      plateWidth, 0,
      plateWidth, TARGET_HEIGHT,
      0, TARGET_HEIGHT,
    ]);

    transform = cv.getPerspectiveTransform(sourcePoints, destinationPoints);
    destination = new cv.Mat();
    cv.warpPerspective(
      source,
      destination,
      transform,
      new cv.Size(plateWidth, TARGET_HEIGHT),
      cv.INTER_LINEAR,
      cv.BORDER_REPLICATE,
      new cv.Scalar(),
    );

    const warped = Buffer.from(destination.data);
    const plate = await sharp(warped, { raw: { width: plateWidth, height: TARGET_HEIGHT, channels: 3 } })
      .greyscale()
      .normalise()
      .toBuffer();

    // A flat, light quiet zone: the recogniser needs somewhere to decide the
    // line begins and ends.
    return await sharp(plate, { raw: { width: plateWidth, height: TARGET_HEIGHT, channels: 1 } })
      .extend({
        top: margin, bottom: margin, left: margin, right: margin,
        background: { r: 255, g: 255, b: 255 },
      })
      .png()
      .toBuffer();
  } catch (error) {
    log.debug('perspective warp failed', error);
    return null;
  } finally {
    // Nothing in WASM is garbage collected.
    source?.delete();
    destination?.delete();
    transform?.delete();
    sourcePoints?.delete();
    destinationPoints?.delete();
  }
}

/**
 * An upright crop, enlarged for OCR. Used when no quad is available — the
 * gradient detector produces none, and it is the fallback if the warp fails.
 */
export async function cropUpright(jpeg: Buffer, rect: Rect): Promise<Buffer | null> {
  // Enlarging a small plate helps; shrinking a large one only throws away the
  // detail the recogniser needs.
  const scale = Math.max(1, TARGET_HEIGHT / Math.max(1, rect.height));
  try {
    return await sharp(jpeg)
      .extract(rect)
      .greyscale()
      .resize({
        width: Math.max(64, Math.round(rect.width * scale)),
        height: Math.max(24, Math.round(rect.height * scale)),
        kernel: 'lanczos3',
      })
      .normalise()
      .sharpen()
      .png()
      .toBuffer();
  } catch (error) {
    log.debug('crop failed', error);
    return null;
  }
}

/**
 * The crop handed to OCR is PNG, because the reader should see the pixels the
 * warp produced rather than an encoder's approximation of them. The crop that
 * gets stored is a different job: it is evidence a person looks at, it is
 * named `.jpg` and it is served as `image/jpeg`, so it is encoded to match.
 * Writing PNG bytes under that name works in a browser, which sniffs content,
 * and fails anywhere that believes the header.
 */
export async function encodeCropForStorage(crop: Buffer): Promise<Buffer | undefined> {
  try {
    return await sharp(crop).jpeg({ quality: 88 }).toBuffer();
  } catch {
    // Better no crop than one whose bytes contradict how it is served.
    return undefined;
  }
}
