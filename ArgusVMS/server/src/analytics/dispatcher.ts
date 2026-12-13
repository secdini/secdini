import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { run } from '../db/index.js';
import {
  attachEvent, findOverlappingReading, findRecentReading, insertObject, matchFace, matchPlate,
  mergeReading, purgeExpiredObjects, recordHit,
} from '../domain/analytics.js';
import { createEvent } from '../domain/events.js';
import { recordAudit } from '../domain/users.js';
import { bus } from '../events/bus.js';
import { streamManager } from '../media/manager.js';
import { logger } from '../util/log.js';
import { MINUTE } from '../util/time.js';
import { analyticsPool } from './pool.js';
import { readPolicy } from './policy.js';
import { addVote, associate, tally, type Track } from './tracks.js';
import type { CameraAnalytics, DetectedObject } from './types.js';
import type { WorkerPolicy, WorkerStatus } from './protocol.js';

const log = logger('analytics');

const TICK_MS = 400;
/** A track with nothing new for this long is finished and gets written out. */
const TRACK_IDLE_MS = 5000;
/** The same reading again on the same camera inside this window is the same pass. */
const SAME_PASS_MS = 25_000;
/** Reads below this agreement across a track are not reported as a plate. */
const MIN_AGREEMENT = 0.55;

/** The policy values recognition needs, read here and passed to the worker. */
function workerPolicy(): WorkerPolicy {
  const policy = readPolicy();
  return { faceEnabled: policy.faceEnabled, plateDetector: policy.plateDetector };
}

let timer: NodeJS.Timeout | null = null;
let purgeTimer: NodeJS.Timeout | null = null;
let busy = false;
const tracks = new Map<string, Track[]>();
const lastAnalysed = new Map<string, number>();
let cursor = 0;

/** The worker's last word on the engines, refreshed on a cadence. */
let status: WorkerStatus | null = null;
let lastStatusCheck = 0;
const STATUS_RECHECK_MS = 60_000;

/**
 * An engine that was not ready at boot may become ready later — models get
 * fetched, the biometric switch gets turned on — so the worker is asked again
 * rather than written off until the next restart. An answer it gave without
 * loading anything is marked provisional and asked again on the same cadence.
 */
async function refreshStatus(force = false): Promise<WorkerStatus | null> {
  const stale = Date.now() - lastStatusCheck >= STATUS_RECHECK_MS;
  const provisional = status?.face.provisional === true || status?.plate.provisional === true;
  if (!force && status && !stale && !provisional) return status;
  if (!force && !stale) return status;

  lastStatusCheck = Date.now();
  const next = await analyticsPool.refreshStatus(workerPolicy());
  if (next) {
    for (const [id, before, after] of [
      ['Licence plate reader', status?.plate, next.plate],
      ['Face recognition', status?.face, next.face],
    ] as const) {
      if (after?.ok && !before?.ok) log.info(`${id} became available — ${after.detail}`);
    }
    status = next;
  }
  return status;
}

export async function startAnalytics(): Promise<void> {
  analyticsPool.start();
  const first = await refreshStatus(true);
  for (const [label, state] of [
    ['Licence plate reader', first?.plate],
    ['Face recognition', first?.face],
  ] as const) {
    log.info(`${label}: ${state?.ok ? 'ready' : 'unavailable'} — ${state?.detail ?? 'the recognition worker did not answer'}`);
  }

  timer = setInterval(() => { void tick(); }, TICK_MS);
  purgeTimer = setInterval(() => {
    const purged = purgeExpiredObjects();
    if (purged.objects > 0 || purged.entries > 0) {
      log.info(`retention purged ${purged.objects} detection(s) and ${purged.entries} expired watchlist entr(ies)`);
    }
  }, 10 * MINUTE);

  // Expiry is a promise to the people in frame, so it is also enforced at boot
  // rather than only on the timer.
  purgeExpiredObjects();
  log.info('analytics dispatcher started');
}

export function stopAnalytics(): void {
  analyticsPool.stop();
  if (timer) clearInterval(timer);
  if (purgeTimer) clearInterval(purgeTimer);
  timer = null;
  purgeTimer = null;
  tracks.clear();
}

/** Per-camera view of whether analytics is actually seeing anything. */
export function analyticsActivity(): Array<{
  cameraId: string;
  motionActive: boolean;
  framesCaptured: number;
  framesDropped: number;
  frameWaiting: boolean;
  openTracks: number;
  lastAnalysedAt: number | null;
}> {
  return streamManager.analyticsSources().map((source) => ({
    cameraId: source.cameraId,
    motionActive: source.motionActive,
    framesCaptured: source.frames.captured,
    framesDropped: source.frames.dropped,
    frameWaiting: source.frames.waiting,
    openTracks: (tracks.get(source.cameraId) ?? []).length,
    lastAnalysedAt: lastAnalysed.get(source.cameraId) ?? null,
  }));
}

/** Which plate detectors exist, whether each is usable, and which are in play. */
export function plateDetectorStatus() {
  return status?.detectors ?? [];
}

export function engineStatus(): Array<{ id: string; label: string; ok: boolean; detail: string }> {
  const unknown = { ok: false, detail: 'the recognition worker has not answered yet' };
  return [
    { id: 'plate', label: 'Licence plate reader', ...(status?.plate ?? unknown) },
    { id: 'face', label: 'Face recognition', ...(status?.face ?? unknown) },
  ].map(({ id, label, ok, detail }) => ({ id, label, ok, detail }));
}

/**
 * One frame at a time, round-robin across cameras.
 *
 * Recognition is the most expensive thing the server does, so it runs on a
 * single worker and takes whichever camera is next in line. A camera that is
 * busy with motion cannot crowd out the others, and when the queue cannot keep
 * up the frames are simply not collected — never queued.
 */
async function tick(): Promise<void> {
  if (busy) return;
  const sources = streamManager.analyticsSources();
  if (sources.length === 0) return;

  busy = true;
  try {
    for (let attempt = 0; attempt < sources.length; attempt += 1) {
      cursor = (cursor + 1) % sources.length;
      const source = sources[cursor]!;

      // Recognition follows motion: an empty scene does not need looking at.
      if (config.analyticsMotionGated && !source.motionActive) continue;

      const frame = source.take();
      if (!frame) continue;

      lastAnalysed.set(source.cameraId, Date.now());
      await analyseFrame(source.cameraId, source.config, frame.jpeg, frame.at);
      break;
    }
    closeIdleTracks();
  } catch (error) {
    log.warn('analysis tick failed', error);
  } finally {
    busy = false;
  }
}

async function analyseFrame(
  cameraId: string,
  cameraConfig: CameraAnalytics,
  jpeg: Buffer,
  at: number,
): Promise<void> {
  const policy = workerPolicy();
  await refreshStatus();

  // Recognition happens in the worker thread. Biometric processing still needs
  // both the system switch and the camera to be on; the worker is told which,
  // and checks again itself before any template comes into existence.
  const detections: DetectedObject[] = await analyticsPool.analyse(
    cameraId, at, jpeg, cameraConfig, policy,
  );

  if (detections.length === 0) return;

  const open = tracks.get(cameraId) ?? [];
  for (const detection of detections) {
    const existing = associate(open, detection, at, TRACK_IDLE_MS);
    if (existing) {
      existing.lastSeenAt = at;
      existing.frames += 1;
      existing.bbox = detection.bbox;
      if (detection.confidence >= existing.bestConfidence) {
        existing.attributes = { ...(detection.attributes ?? {}) } as Record<string, string | number>;
      }
      existing.bestConfidence = Math.max(existing.bestConfidence, detection.confidence);
      if (detection.text) addVote(existing, detection.text, detection.confidence);
      if (detection.embedding && detection.confidence > existing.embeddingQuality) {
        existing.embedding = detection.embedding;
        existing.embeddingQuality = detection.confidence;
      }
      if (detection.thumbnail && detection.confidence >= existing.bestConfidence) {
        writeThumb(existing.objectId, detection.thumbnail);
      }
      continue;
    }

    const track: Track = {
      id: `${cameraId}:${at}:${Math.random().toString(36).slice(2, 8)}`,
      cameraId,
      class: detection.class,
      objectId: `pending_${Math.random().toString(36).slice(2, 10)}`,
      startedAt: at,
      lastSeenAt: at,
      frames: 1,
      bbox: detection.bbox,
      bestConfidence: detection.confidence,
      attributes: { ...(detection.attributes ?? {}) } as Record<string, string | number>,
      readings: [],
      embedding: detection.embedding ?? null,
      embeddingQuality: detection.embedding ? detection.confidence : 0,
      matched: false,
    };
    if (detection.text) addVote(track, detection.text, detection.confidence);
    if (detection.thumbnail) writeThumb(track.objectId, detection.thumbnail);
    open.push(track);
  }
  tracks.set(cameraId, open);
}

function closeIdleTracks(): void {
  const now = Date.now();
  for (const [cameraId, open] of tracks) {
    const still: Track[] = [];
    for (const track of open) {
      if (now - track.lastSeenAt < TRACK_IDLE_MS) {
        still.push(track);
        continue;
      }
      try {
        finaliseTrack(track);
      } catch (error) {
        log.warn(`finalising a ${track.class} track failed`, error);
      }
    }
    if (still.length > 0) tracks.set(cameraId, still);
    else tracks.delete(cameraId);
  }
}

/**
 * Turn a closed track into at most one stored detection.
 *
 * Everything up to this point is provisional. The vote decides the plate, the
 * watchlist decides whether anybody is told, and the storage policy decides
 * whether a record is kept at all — which for faces means that, by default,
 * somebody who is not on a list leaves no trace behind.
 */
function finaliseTrack(track: Track): void {
  const policy = readPolicy();

  if (track.class === 'plate') {
    const voted = tally(track);
    if (voted.text.length < 4 || voted.agreement < MIN_AGREEMENT) {
      dropThumb(track.objectId);
      return;
    }

    // The same plate again within seconds is the same vehicle still going past,
    // not a second one, so it extends the existing record. A partial read —
    // half a plate caught as the car leaves the frame — is the same vehicle
    // too, which is what keeps "MKX4" from becoming a record of its own
    // alongside "MKX4471".
    const recent = findRecentReading(track.cameraId, 'plate', voted.text, track.startedAt - SAME_PASS_MS)
      ?? findOverlappingReading(track.cameraId, voted.text, track.startedAt - SAME_PASS_MS);
    if (recent) {
      mergeReading(recent.id, {
        endedAt: track.lastSeenAt,
        frames: track.frames,
        confidence: track.bestConfidence,
      });
      dropThumb(track.objectId);
      return;
    }

    const matches = matchPlate(voted.text);
    const record = insertObject({
      cameraId: track.cameraId,
      trackId: track.id,
      class: 'plate',
      at: track.startedAt,
      endedAt: track.lastSeenAt,
      frames: track.frames,
      confidence: track.bestConfidence,
      text: voted.text,
      rawText: voted.text,
      bbox: track.bbox,
      attributes: {
        ...track.attributes,
        agreement: Number(voted.agreement.toFixed(3)),
        frames: track.frames,
      },
      retentionDays: policy.plateRetentionDays,
    });
    adoptThumb(track.objectId, record.id);
    bus.emit('object.detected', {
      cameraId: track.cameraId, objectId: record.id, class: 'plate', text: record.text, at: record.at,
    });

    for (const match of matches) {
      raiseHit(record.id, track.cameraId, match, record.at, `Plate ${voted.text}`);
    }
    return;
  }

  // Faces.
  const matches = track.embedding ? matchFace(track.embedding) : [];
  const cameraStoresAll = policy.faceEnabled
    && streamManager.analyticsSources()
      .find((source) => source.cameraId === track.cameraId)?.config.face?.storeAllDetections === true;

  if (matches.length === 0 && !cameraStoresAll) {
    // Nobody on a list, and this camera is not keeping a record of passers-by.
    dropThumb(track.objectId);
    return;
  }

  const record = insertObject({
    cameraId: track.cameraId,
    trackId: track.id,
    class: 'face',
    at: track.startedAt,
    endedAt: track.lastSeenAt,
    frames: track.frames,
    confidence: track.bestConfidence,
    bbox: track.bbox,
    attributes: { ...track.attributes, frames: track.frames },
    retentionDays: policy.faceRetentionDays,
    embedding: track.embedding,
  });
  adoptThumb(track.objectId, record.id);
  bus.emit('object.detected', {
    cameraId: track.cameraId, objectId: record.id, class: 'face', text: '', at: record.at,
  });

  for (const match of matches.slice(0, 1)) {
    raiseHit(record.id, track.cameraId, match, record.at, 'Possible face match');
  }
}

function raiseHit(
  objectId: string,
  cameraId: string,
  match: { entryId: string; watchlistId: string; label: string; score: number; severity: string },
  at: number,
  prefix: string,
): void {
  const isFace = prefix.startsWith('Possible');
  const event = createEvent({
    cameraId,
    type: isFace ? 'analytic.face.match' : 'analytic.plate.match',
    severity: match.severity as 'info' | 'warning' | 'alarm' | 'critical',
    startedAt: at,
    endedAt: at,
    // The wording is deliberate: a match is a candidate for a person to check,
    // never the system asserting who somebody is.
    message: isFace
      ? `Possible match for "${match.label}" — needs review`
      : `${prefix} matched watchlist entry "${match.label}"`,
    meta: { objectId, entryId: match.entryId, score: Number(match.score.toFixed(3)), reviewed: false },
  });

  const hit = recordHit({
    watchlistId: match.watchlistId,
    entryId: match.entryId,
    objectId,
    cameraId,
    at,
    score: match.score,
    eventId: event.id,
  });
  attachEvent(objectId, event.id);

  bus.emit('event.new', event);
  bus.emit('watchlist.hit', hit);
  recordAudit({
    username: 'system',
    action: isFace ? 'analytics.face.candidate' : 'analytics.plate.match',
    target: hit.id,
    detail: `${match.label} on ${cameraId} (score ${match.score.toFixed(2)})`,
  });
  log.info(`${isFace ? 'face candidate' : 'plate match'}: ${match.label} (${match.score.toFixed(2)})`);
}

/* --------------------------- thumbnail handling --------------------------- */

const thumbPath = (id: string): string => path.join(config.thumbDir, `${id}.jpg`);

function writeThumb(id: string, jpeg: Buffer): void {
  try {
    fs.writeFileSync(thumbPath(id), jpeg);
  } catch (error) {
    log.debug('thumbnail write failed', error);
  }
}

/** Rename the provisional crop onto the object id once the row exists. */
function adoptThumb(pendingId: string, objectId: string): void {
  try {
    if (!fs.existsSync(thumbPath(pendingId))) return;
    fs.renameSync(thumbPath(pendingId), thumbPath(objectId));
    run('UPDATE objects SET thumb = ? WHERE id = ?', `thumbs/${objectId}.jpg`, objectId);
  } catch (error) {
    log.debug('thumbnail adopt failed', error);
  }
}

function dropThumb(id: string): void {
  fs.rmSync(thumbPath(id), { force: true });
}
