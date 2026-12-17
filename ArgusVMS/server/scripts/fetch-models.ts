import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../src/config.js';
import { REQUIRED_MODELS } from '../src/analytics/face/engine.js';
import { PLATE_MODEL_FILE } from '../src/analytics/plate/neural.js';
import { extractFromZip } from '../src/util/zip.js';

/**
 * Face recognition weights are not vendored into the repository: they are
 * several megabytes, they are somebody else's work, and a system that does not
 * do face recognition should not carry them around. This fetches them on
 * request into the data directory.
 */
const BASE = process.env.ARGUS_MODEL_BASE
  ?? 'https://raw.githubusercontent.com/justadudewhohacks/face-api.js/master/weights';

async function download(url: string, target: string): Promise<number> {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    fs.writeFileSync(target, bytes);
    return bytes.length;
  } catch (error) {
    // Node's fetch ignores HTTPS_PROXY; curl does not, and a proxy is exactly
    // the situation where the first attempt fails.
    const viaCurl = await curl(url, target);
    if (viaCurl > 0) return viaCurl;
    throw error;
  }
}

function curl(url: string, target: string): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn('curl', ['-sSL', '--max-time', '120', '-o', target, url]);
    child.on('error', () => resolve(0));
    child.on('close', (code) => {
      if (code !== 0 || !fs.existsSync(target)) return resolve(0);
      resolve(fs.statSync(target).size);
    });
  });
}

/**
 * The plate detector is a text-detection network published inside a Python
 * wheel. Fetching it from there is not elegant, but it is a stable, versioned
 * home for the weights that does not depend on a release asset staying put.
 */
const PLATE_PACKAGE = process.env.ARGUS_PLATE_PACKAGE ?? 'rapidocr-onnxruntime';
const PLATE_ENTRY = /ch_PP-OCRv4_det_infer\.onnx$/;

async function fetchPlateModel(): Promise<number> {
  const target = path.join(config.modelDir, PLATE_MODEL_FILE);
  if (fs.existsSync(target) && fs.statSync(target).size > 0) {
    console.log(`  have    ${PLATE_MODEL_FILE}`);
    return 0;
  }

  const direct = process.env.ARGUS_PLATE_MODEL_URL;
  if (direct) {
    const bytes = await download(direct, target);
    console.log(`  fetched ${PLATE_MODEL_FILE} (${(bytes / 1024 / 1024).toFixed(1)} MB)`);
    return bytes;
  }

  const index = `https://pypi.org/pypi/${PLATE_PACKAGE}/json`;
  const metadata = JSON.parse((await fetchText(index)) || '{}') as {
    urls?: Array<{ filename: string; url: string; packagetype: string }>;
  };
  const wheel = metadata.urls?.find((entry) => entry.packagetype === 'bdist_wheel');
  if (!wheel) throw new Error(`no wheel published for ${PLATE_PACKAGE}`);

  const archivePath = path.join(config.modelDir, `.${PLATE_PACKAGE}.whl`);
  console.log(`  fetching ${wheel.filename}`);
  await download(wheel.url, archivePath);

  const archive = fs.readFileSync(archivePath);
  const model = extractFromZip(archive, (name) => PLATE_ENTRY.test(name));
  fs.rmSync(archivePath, { force: true });
  if (!model) throw new Error('the wheel did not contain the detection model');

  fs.writeFileSync(target, model);
  console.log(`  fetched ${PLATE_MODEL_FILE} (${(model.length / 1024 / 1024).toFixed(1)} MB)`);
  return model.length;
}

async function fetchText(url: string): Promise<string> {
  try {
    const response = await fetch(url);
    if (response.ok) return await response.text();
  } catch {
    /* fall through to curl, which honours a proxy */
  }
  const temporary = path.join(config.modelDir, '.index.json');
  const bytes = await curl(url, temporary);
  if (bytes === 0) throw new Error(`could not read ${url}`);
  const text = fs.readFileSync(temporary, 'utf8');
  fs.rmSync(temporary, { force: true });
  return text;
}

async function main(): Promise<void> {
  fs.mkdirSync(config.modelDir, { recursive: true });
  console.log(`fetching models into ${config.modelDir}`);
  console.log('plate detector:');
  let plateBytes = 0;
  try {
    plateBytes = await fetchPlateModel();
  } catch (error) {
    console.error(`  could not fetch the plate detector: ${error instanceof Error ? error.message : error}`);
    console.error('  plate reading still works without it, using the built-in heuristic detector.');
  }
  console.log('face recognition:');

  let total = 0;
  for (const file of REQUIRED_MODELS) {
    const target = path.join(config.modelDir, file);
    if (fs.existsSync(target) && fs.statSync(target).size > 0) {
      console.log(`  have    ${file}`);
      continue;
    }
    const bytes = await download(`${BASE}/${file}`, target);
    total += bytes;
    console.log(`  fetched ${file} (${(bytes / 1024).toFixed(0)} KB)`);
  }

  total += plateBytes;
  console.log(total > 0 ? `done, ${(total / 1024 / 1024).toFixed(1)} MB fetched` : 'done, everything was already present');
  console.log('Face recognition also needs the system biometric switch turned on in Admin → Analytics.');
}

void main().catch((error) => {
  console.error('could not fetch models:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
