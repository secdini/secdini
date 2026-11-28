import { Router } from 'express';
import { handle, requireAuth, requirePermission } from '../auth/middleware.js';
import { listBookmarks, listEvents } from '../domain/events.js';
import { recordedBlocks } from '../domain/segments.js';
import { badRequest } from '../util/errors.js';
import { DAY } from '../util/time.js';

export const timelineRouter = Router();

timelineRouter.use(requireAuth);

/**
 * Everything a timeline strip needs for one time window: where video exists,
 * what happened, and what somebody marked. One call keeps the client from
 * fanning out per camera while the user drags the scrubber.
 */
timelineRouter.get('/', requirePermission('video.playback'), handle(async (req, res) => {
  const from = Number(req.query.from);
  const to = Number(req.query.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
    throw badRequest('from and to must be epoch milliseconds, with to after from.');
  }
  if (to - from > 31 * DAY) throw badRequest('A timeline window may not exceed 31 days.');

  const requested = String(req.query.cameraIds ?? '').split(',').map((id) => id.trim()).filter(Boolean);
  if (requested.length === 0) throw badRequest('At least one cameraId is required.');
  if (requested.length > 16) throw badRequest('At most 16 cameras per timeline request.');

  const scope = req.auth!.cameraScope;
  const cameraIds = requested.filter((id) => !scope || scope.has(id));

  // Coarser windows do not need every micro-gap resolved.
  const span = to - from;
  const tolerance = span > 6 * 3600_000 ? 60_000 : span > 3600_000 ? 10_000 : 3000;

  const tracks = cameraIds.map((cameraId) => ({
    cameraId,
    blocks: recordedBlocks(cameraId, from, to, tolerance),
    events: listEvents({ cameraIds: [cameraId], from, to, limit: 500 }).events.map((event) => ({
      id: event.id,
      type: event.type,
      severity: event.severity,
      startedAt: event.startedAt,
      endedAt: event.endedAt,
      message: event.message,
      acknowledged: event.ackAt !== null,
    })),
    bookmarks: listBookmarks({ cameraIds: [cameraId], from, to, limit: 200 }).map((bookmark) => ({
      id: bookmark.id,
      atTs: bookmark.atTs,
      durationMs: bookmark.durationMs,
      name: bookmark.name,
      locked: bookmark.locked,
    })),
  }));

  res.json({ from, to, tracks });
}));
