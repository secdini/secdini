import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const dataDir = path.resolve(process.env.ARGUS_DATA_DIR ?? path.join(process.cwd(), 'data'));

/**
 * The JWT secret is persisted next to the database so tokens survive a restart.
 * An operator can override it with ARGUS_JWT_SECRET; otherwise one is generated
 * on first boot rather than shipping a default that everybody shares.
 */
function resolveSecret(): string {
  const fromEnv = process.env.ARGUS_JWT_SECRET;
  if (fromEnv) return fromEnv;
  const secretFile = path.join(dataDir, '.jwt-secret');
  fs.mkdirSync(dataDir, { recursive: true });
  if (fs.existsSync(secretFile)) return fs.readFileSync(secretFile, 'utf8').trim();
  const generated = randomBytes(48).toString('hex');
  fs.writeFileSync(secretFile, generated, { mode: 0o600 });
  return generated;
}

export const config = {
  port: envInt('ARGUS_PORT', 4300),
  host: process.env.ARGUS_HOST ?? '0.0.0.0',
  dataDir,
  dbFile: path.join(dataDir, 'argus.db'),
  mediaDir: path.join(dataDir, 'media'),
  liveDir: path.join(dataDir, 'media', 'live'),
  recordDir: path.join(dataDir, 'media', 'rec'),
  snapshotDir: path.join(dataDir, 'media', 'snapshots'),
  exportDir: path.join(dataDir, 'media', 'exports'),
  thumbDir: path.join(dataDir, 'media', 'thumbs'),

  ffmpeg: process.env.ARGUS_FFMPEG ?? 'ffmpeg',
  ffprobe: process.env.ARGUS_FFPROBE ?? 'ffprobe',

  /** Seconds of video per recorded segment. Smaller = finer scrubbing, more files. */
  segmentSeconds: envInt('ARGUS_SEGMENT_SECONDS', 15),
  /** Live HLS target segment duration. */
  liveSegmentSeconds: envInt('ARGUS_LIVE_SEGMENT_SECONDS', 2),
  liveListSize: envInt('ARGUS_LIVE_LIST_SIZE', 6),
  /** Analytics frame geometry pushed down the raw pipe from ffmpeg. */
  motionWidth: 64,
  motionHeight: 48,
  motionFps: envInt('ARGUS_MOTION_FPS', 4),
  snapshotIntervalSeconds: envInt('ARGUS_SNAPSHOT_INTERVAL', 10),

  /** Colour frames per second handed to the recognition engines. */
  analyticsFps: Number(process.env.ARGUS_ANALYTICS_FPS ?? 2),
  /** Frames are capped to this width before recognition runs. */
  analyticsWidth: envInt('ARGUS_ANALYTICS_WIDTH', 960),
  /** Where face detection and embedding weights are kept. */
  modelDir: process.env.ARGUS_MODEL_DIR ?? path.join(dataDir, 'models'),
  /** Only run recognition while the motion detector says something is happening. */
  analyticsMotionGated: process.env.ARGUS_ANALYTICS_ALWAYS !== '1',

  tokenTtlSeconds: envInt('ARGUS_TOKEN_TTL', 12 * 3600),
  jwtSecret: resolveSecret(),

  /** Global ceiling for recorded video; oldest segments are dropped first. */
  storageQuotaGb: Number(process.env.ARGUS_STORAGE_QUOTA_GB ?? 20),
  retentionSweepSeconds: envInt('ARGUS_RETENTION_SWEEP_SECONDS', 300),
  corsOrigin: process.env.ARGUS_CORS_ORIGIN ?? 'http://localhost:5273',
} as const;

export function ensureDirs(): void {
  for (const dir of [
    config.dataDir, config.mediaDir, config.liveDir, config.recordDir,
    config.snapshotDir, config.exportDir, config.thumbDir,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
