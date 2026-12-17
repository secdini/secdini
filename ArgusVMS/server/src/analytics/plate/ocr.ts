import { spawn } from 'node:child_process';
import { logger } from '../../util/log.js';

const log = logger('ocr');

const CHARSET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

export interface OcrReading {
  text: string;
  /** 0..1, from Tesseract's own per-word confidence. */
  confidence: number;
}

let available: boolean | null = null;

export async function ocrAvailable(binary = 'tesseract'): Promise<boolean> {
  if (available !== null) return available;
  available = await new Promise<boolean>((resolve) => {
    const child = spawn(binary, ['--version']);
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  });
  return available;
}

/**
 * Read a rectified plate crop.
 *
 * The crop arrives as a PNG on stdin and the reading comes back as TSV, which
 * is the only Tesseract output that carries per-word confidence — and the
 * confidence is what later lets a clear frame outvote a blurred one.
 */
export function readPlate(png: Buffer, binary = 'tesseract'): Promise<OcrReading | null> {
  return new Promise((resolve) => {
    const child = spawn(binary, [
      'stdin', 'stdout',
      '--psm', '7',
      '--oem', '1',
      '-c', `tessedit_char_whitelist=${CHARSET}`,
      '-c', 'classify_bln_numeric_mode=0',
      'tsv',
    ]);

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    child.on('error', (error) => {
      log.warn('tesseract failed to start', error);
      resolve(null);
    });
    child.on('close', () => {
      if (!stdout) {
        if (stderr) log.debug('tesseract produced nothing', stderr.trim().slice(0, 120));
        resolve(null);
        return;
      }
      resolve(parseTsv(stdout));
    });

    child.stdin.on('error', () => undefined);
    child.stdin.end(png);
  });
}

function parseTsv(tsv: string): OcrReading | null {
  const lines = tsv.split('\n').slice(1);
  let text = '';
  let confidenceSum = 0;
  let words = 0;

  for (const line of lines) {
    const columns = line.split('\t');
    if (columns.length < 12) continue;
    const confidence = Number(columns[10]);
    const word = (columns[11] ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!word || !Number.isFinite(confidence) || confidence < 0) continue;
    text += word;
    confidenceSum += confidence;
    words += 1;
  }

  if (words === 0 || text.length < 4) return null;
  return { text, confidence: Math.min(1, confidenceSum / words / 100) };
}
