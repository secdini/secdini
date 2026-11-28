import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { config } from '../config.js';
import { assertCameraAccess, handle, requireAuth, requirePermission } from '../auth/middleware.js';
import { getCamera } from '../domain/cameras.js';
import { segmentAt } from '../domain/segments.js';
import { getExport } from '../media/exporter.js';
import { streamManager } from '../media/manager.js';
import { buildVodPlaylist } from '../media/playlist.js';
import { badRequest, notFound } from '../util/errors.js';

export const mediaRouter = Router();

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const SEGMENT_PATTERN = /^[A-Za-z0-9._-]+\.ts$/;

function safeId(value: string | undefined): string {
  if (!value || !ID_PATTERN.test(value)) throw badRequest('Invalid identifier.');
  return value;
}

function safeSegment(value: string | undefined): string {
  if (!value || !SEGMENT_PATTERN.test(value)) throw badRequest('Invalid segment name.');
  return value;
}

/**
 * Media elements cannot attach an Authorization header to the segment requests
 * a playlist triggers, so when a caller authenticated with `?t=` the same token
 * is stamped onto every URI in the playlist we hand back.
 */
function withToken(body: string, token: string | null): string {
  if (!token) return body;
  const suffix = `?t=${encodeURIComponent(token)}`;
  return body
    .split('\n')
    .map((line) => (line.length > 0 && !line.startsWith('#') ? `${line}${line.includes('?') ? '' : suffix}` : line))
    .join('\n');
}

mediaRouter.use(requireAuth);

mediaRouter.get('/live/:cameraId/index.m3u8', requirePermission('video.live'), handle(async (req, res) => {
  const cameraId = safeId(req.params.cameraId);
  assertCameraAccess(req, cameraId);

  const playlist = streamManager.livePlaylistPath(cameraId);
  if (!fs.existsSync(playlist)) throw notFound('That camera is not streaming yet.');

  const queryToken = typeof req.query.t === 'string' ? req.query.t : null;
  const body = withToken(fs.readFileSync(playlist, 'utf8'), queryToken);
  res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
  res.setHeader('Cache-Control', 'no-store');
  res.send(body);
}));

mediaRouter.get('/live/:cameraId/:file', requirePermission('video.live'), handle(async (req, res) => {
  const cameraId = safeId(req.params.cameraId);
  assertCameraAccess(req, cameraId);
  const file = safeSegment(req.params.file);
  const full = path.join(config.liveDir, cameraId, file);
  if (!fs.existsSync(full)) throw notFound('Segment has already rolled out of the live window.');
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(full);
}));

mediaRouter.get('/playback/:cameraId/index.m3u8', requirePermission('video.playback'), handle(async (req, res) => {
  const cameraId = safeId(req.params.cameraId);
  assertCameraAccess(req, cameraId);

  const from = Number(req.query.from);
  const to = Number(req.query.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
    throw badRequest('from and to must be epoch milliseconds, with to after from.');
  }
  const queryToken = typeof req.query.t === 'string' ? req.query.t : null;
  const playlist = buildVodPlaylist(cameraId, from, Math.min(to, from + 6 * 3600_000), queryToken);

  res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Argus-Seek-Offset', playlist.seekOffset.toFixed(3));
  res.setHeader('X-Argus-First-Segment', String(playlist.firstSegmentStart));
  res.send(playlist.body);
}));

mediaRouter.get('/rec/:cameraId/:file', requirePermission('video.playback'), handle(async (req, res) => {
  const cameraId = safeId(req.params.cameraId);
  assertCameraAccess(req, cameraId);
  const file = safeSegment(req.params.file);
  const full = path.join(config.recordDir, cameraId, file);
  if (!fs.existsSync(full)) throw notFound('That segment is no longer on disk.');
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.sendFile(full);
}));

/**
 * A single decoded frame at an arbitrary instant. This is what makes hovering
 * the timeline show the footage under the cursor instead of a blank strip.
 */
mediaRouter.get('/frame/:cameraId.jpg', requirePermission('video.playback'), handle(async (req, res) => {
  const cameraId = safeId(req.params.cameraId);
  assertCameraAccess(req, cameraId);
  const at = Number(req.query.at);
  if (!Number.isFinite(at)) throw badRequest('at must be epoch milliseconds.');

  const segment = segmentAt(cameraId, at);
  if (!segment) throw notFound('Nothing was recorded at that moment.');

  // Cache on 2-second buckets: scrubbing hits the same frame repeatedly.
  const bucket = Math.floor(at / 2000) * 2000;
  const cacheFile = path.join(config.thumbDir, `frame_${cameraId}_${bucket}.jpg`);
  if (fs.existsSync(cacheFile)) {
    res.setHeader('Cache-Control', 'private, max-age=600');
    res.sendFile(cacheFile);
    return;
  }

  const offset = Math.max(0, (bucket - segment.startedAt) / 1000);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(config.ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-ss', offset.toFixed(3),
      '-i', path.join(config.recordDir, segment.file),
      '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '6',
      cacheFile,
    ]);
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exit ${code}`))));
  }).catch(() => undefined);

  if (!fs.existsSync(cacheFile)) throw notFound('Could not decode a frame there.');
  res.setHeader('Cache-Control', 'private, max-age=600');
  res.sendFile(cacheFile);
}));

mediaRouter.get('/exports/:id/download', requirePermission('video.export'), handle(async (req, res) => {
  const job = getExport(safeId(req.params.id));
  if (!job || job.status !== 'done' || !job.file) throw notFound('That export is not ready.');
  if (job.cameraId) assertCameraAccess(req, job.cameraId);

  const camera = job.cameraId ? getCamera(job.cameraId) : undefined;
  const stamp = new Date(job.startTs).toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const name = `${(camera?.name ?? 'export').replace(/[^A-Za-z0-9_-]+/g, '_')}_${stamp}.mp4`;
  res.download(path.join(config.exportDir, job.file), name);
}));

mediaRouter.get('/thumbs/:file', requirePermission('events.view'), handle(async (req, res) => {
  const file = req.params.file;
  if (!file || !/^[A-Za-z0-9._-]+\.jpg$/.test(file)) throw badRequest('Invalid thumbnail.');
  const full = path.join(config.thumbDir, file);
  if (!fs.existsSync(full)) throw notFound('No thumbnail.');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.sendFile(full);
}));
