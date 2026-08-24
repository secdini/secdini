import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../src/config.js';
import { REQUIRED_MODELS } from '../src/analytics/face/engine.js';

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

async function main(): Promise<void> {
  fs.mkdirSync(config.modelDir, { recursive: true });
  console.log(`fetching face recognition models into ${config.modelDir}`);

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

  console.log(total > 0 ? `done, ${(total / 1024 / 1024).toFixed(1)} MB fetched` : 'done, everything was already present');
  console.log('Face recognition also needs the system biometric switch turned on in Admin → Analytics.');
}

void main().catch((error) => {
  console.error('could not fetch models:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
