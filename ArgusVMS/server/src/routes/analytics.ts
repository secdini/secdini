import { Router } from 'express';
import { z } from 'zod';
import {
  assertCameraAccess, handle, requireAuth, requirePermission, scopedCameraIds,
} from '../auth/middleware.js';
import { hasPermission } from '../auth/permissions.js';
import {
  createEntry, createWatchlist, deleteEntry, deleteWatchlist, getEntry, getHit, getObject,
  getTemplate, getWatchlist, listEntries, listHits, listObjects, listWatchlists,
  normalisePlate, purgeExpiredObjects, reviewHit, updateWatchlist,
} from '../domain/analytics.js';
import { recordAudit } from '../domain/users.js';
import { analyticsActivity, engineStatus, plateDetectorStatus } from '../analytics/dispatcher.js';
import { GRAMMARS } from '../analytics/plate/grammar.js';
import { readPolicy, writePolicy } from '../analytics/policy.js';
import { bus } from '../events/bus.js';
import { badRequest, forbidden, notFound } from '../util/errors.js';
import { DAY } from '../util/time.js';

export const analyticsRouter = Router();

analyticsRouter.use(requireAuth);

/* --------------------------------- status --------------------------------- */

analyticsRouter.get('/status', requirePermission('analytics.view'), handle(async (_req, res) => {
  const policy = readPolicy();
  res.json({
    engines: engineStatus(),
    plateDetectors: await plateDetectorStatus(),
    grammars: GRAMMARS,
    policy,
    activity: analyticsActivity(),
  });
}));

const policySchema = z.object({
  faceEnabled: z.boolean().optional(),
  faceRetentionDays: z.number().int().min(1).max(365).optional(),
  plateRetentionDays: z.number().int().min(1).max(730).optional(),
  maxEntryDays: z.number().int().min(1).max(1095).optional(),
  noticeText: z.string().max(2000).optional(),
  plateDetector: z.enum(['auto', 'neural', 'gradient']).optional(),
});

analyticsRouter.put('/policy', requirePermission('analytics.manage'), handle(async (req, res) => {
  const parsed = policySchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid analytics policy', parsed.error.flatten());

  const before = readPolicy();
  const policy = writePolicy(parsed.data);

  // Turning biometric identification on or off is the single most consequential
  // switch in the system, so it is recorded as its own audit line.
  if (before.faceEnabled !== policy.faceEnabled) {
    recordAudit({
      userId: req.auth!.userId,
      username: req.auth!.username,
      action: policy.faceEnabled ? 'analytics.face.enabled' : 'analytics.face.disabled',
      detail: policy.faceEnabled
        ? 'Face recognition switched on system-wide'
        : 'Face recognition switched off system-wide',
      ip: req.ip ?? '',
    });
  } else {
    recordAudit({
      userId: req.auth!.userId, username: req.auth!.username,
      action: 'analytics.policy.updated', detail: Object.keys(parsed.data).join(','), ip: req.ip ?? '',
    });
  }
  res.json(policy);
}));

analyticsRouter.post('/purge', requirePermission('analytics.manage'), handle(async (req, res) => {
  const purged = purgeExpiredObjects();
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'analytics.purge', detail: `${purged.objects} detections, ${purged.entries} entries`, ip: req.ip ?? '',
  });
  res.json(purged);
}));

/* -------------------------------- objects --------------------------------- */

/** Face records are a separate grant from the rest of the detection database. */
function allowedClasses(req: Parameters<typeof scopedCameraIds>[0], requested?: string[]): Array<'plate' | 'face'> {
  const permissions = req.auth?.permissions ?? [];
  const available: Array<'plate' | 'face'> = ['plate'];
  if (hasPermission(permissions, 'analytics.face')) available.push('face');
  if (!requested || requested.length === 0) return available;
  const asked = requested.filter((entry): entry is 'plate' | 'face' => entry === 'plate' || entry === 'face');
  const denied = asked.filter((entry) => !available.includes(entry));
  if (denied.length > 0) throw forbidden('Your role cannot see face detections.');
  return asked;
}

analyticsRouter.get('/objects', requirePermission('analytics.search'), handle(async (req, res) => {
  const requested = typeof req.query.classes === 'string' && req.query.classes.length > 0
    ? req.query.classes.split(',').map((entry) => entry.trim()).filter(Boolean)
    : undefined;
  const classes = allowedClasses(req, requested);

  const askedCameras = typeof req.query.cameraIds === 'string' && req.query.cameraIds.length > 0
    ? req.query.cameraIds.split(',').map((id) => id.trim()).filter(Boolean)
    : null;
  const scope = scopedCameraIds(req);
  const cameraIds = askedCameras && scope
    ? askedCameras.filter((id) => scope.includes(id))
    : askedCameras ?? scope;

  const text = typeof req.query.text === 'string' ? req.query.text : undefined;
  const result = listObjects({
    classes,
    cameraIds,
    from: req.query.from ? Number(req.query.from) : undefined,
    to: req.query.to ? Number(req.query.to) : undefined,
    text,
    minConfidence: req.query.minConfidence ? Number(req.query.minConfidence) : undefined,
    limit: Math.min(500, Number(req.query.limit ?? 100)),
    offset: Math.max(0, Number(req.query.offset ?? 0)),
  });

  // Searching for a person is worth a record of who asked; so is looking up a
  // particular plate. Idly paging the detection list is not, and logging it
  // would only bury the searches that matter.
  const askedForFaces = requested?.includes('face') ?? false;
  const returnedFaces = result.objects.some((object) => object.class === 'face');
  if (askedForFaces || returnedFaces) {
    recordAudit({
      userId: req.auth!.userId,
      username: req.auth!.username,
      action: 'analytics.face.search',
      detail: `${text ? `text="${text}" ` : ''}→ ${result.total} result(s)`,
      ip: req.ip ?? '',
    });
  } else if (text) {
    recordAudit({
      userId: req.auth!.userId,
      username: req.auth!.username,
      action: 'analytics.plate.search',
      detail: `text="${text}" → ${result.total} result(s)`,
      ip: req.ip ?? '',
    });
  }
  res.json(result);
}));

analyticsRouter.get('/objects/:id', requirePermission('analytics.search'), handle(async (req, res) => {
  const object = getObject(req.params.id!);
  if (!object) throw notFound('No such detection.');
  if (object.class === 'face' && !hasPermission(req.auth!.permissions, 'analytics.face')) {
    throw forbidden('Your role cannot see face detections.');
  }
  if (object.cameraId) assertCameraAccess(req, object.cameraId);
  res.json(object);
}));

/* ------------------------------- watchlists -------------------------------- */

analyticsRouter.get('/watchlists', requirePermission('analytics.view'), handle(async (req, res) => {
  const canFace = hasPermission(req.auth!.permissions, 'analytics.face');
  res.json(listWatchlists().filter((list) => list.kind !== 'face' || canFace));
}));

const watchlistSchema = z.object({
  name: z.string().min(1).max(120),
  kind: z.enum(['plate', 'face']),
  purpose: z.string().max(500).default(''),
  severity: z.enum(['info', 'warning', 'alarm', 'critical']).default('alarm'),
  threshold: z.number().min(0.1).max(1).optional(),
});

analyticsRouter.post('/watchlists', requirePermission('analytics.manage'), handle(async (req, res) => {
  const parsed = watchlistSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid watchlist', parsed.error.flatten());

  // A face watchlist without a stated purpose is exactly the thing that later
  // nobody can account for, so the field is required rather than encouraged.
  if (parsed.data.kind === 'face') {
    if (!hasPermission(req.auth!.permissions, 'analytics.face')) {
      throw forbidden('Your role cannot manage face watchlists.');
    }
    if (parsed.data.purpose.trim().length < 10) {
      throw badRequest('A face watchlist needs a stated purpose — why this list exists and under what authority.');
    }
  }

  const watchlist = createWatchlist({ ...parsed.data, createdBy: req.auth!.userId });
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'analytics.watchlist.created', target: watchlist.id,
    detail: `${watchlist.kind}: ${watchlist.name} — ${watchlist.purpose}`, ip: req.ip ?? '',
  });
  res.status(201).json(watchlist);
}));

analyticsRouter.patch('/watchlists/:id', requirePermission('analytics.manage'), handle(async (req, res) => {
  const existing = getWatchlist(req.params.id!);
  if (!existing) throw notFound('No such watchlist.');
  const parsed = watchlistSchema.partial().safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid watchlist', parsed.error.flatten());
  const updated = updateWatchlist(existing.id, parsed.data);
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'analytics.watchlist.updated', target: existing.id, detail: existing.name, ip: req.ip ?? '',
  });
  res.json(updated);
}));

analyticsRouter.delete('/watchlists/:id', requirePermission('analytics.manage'), handle(async (req, res) => {
  const existing = getWatchlist(req.params.id!);
  if (!existing) throw notFound('No such watchlist.');
  deleteWatchlist(existing.id);
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'analytics.watchlist.deleted', target: existing.id,
    detail: `${existing.name} and its entries`, ip: req.ip ?? '',
  });
  res.json({ ok: true });
}));

analyticsRouter.get('/watchlists/:id/entries', requirePermission('analytics.view'), handle(async (req, res) => {
  const watchlist = getWatchlist(req.params.id!);
  if (!watchlist) throw notFound('No such watchlist.');
  if (watchlist.kind === 'face' && !hasPermission(req.auth!.permissions, 'analytics.face')) {
    throw forbidden('Your role cannot see face watchlists.');
  }
  res.json(listEntries(watchlist.id));
}));

const entrySchema = z.object({
  label: z.string().min(1).max(160),
  plate: z.string().max(16).optional(),
  /** Enrol a face from a detection the system already holds. */
  fromObjectId: z.string().optional(),
  notes: z.string().max(1000).default(''),
  authority: z.string().max(300).default(''),
  expiresInDays: z.number().int().min(1).max(1095).optional(),
});

analyticsRouter.post('/watchlists/:id/entries', requirePermission('analytics.enroll'), handle(async (req, res) => {
  const watchlist = getWatchlist(req.params.id!);
  if (!watchlist) throw notFound('No such watchlist.');
  const parsed = entrySchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid entry', parsed.error.flatten());

  const policy = readPolicy();
  const days = Math.min(parsed.data.expiresInDays ?? policy.maxEntryDays, policy.maxEntryDays);
  const expiresAt = Date.now() + days * DAY;

  let embedding: Float32Array | null = null;
  if (watchlist.kind === 'face') {
    if (!hasPermission(req.auth!.permissions, 'analytics.face')) {
      throw forbidden('Your role cannot enrol faces.');
    }
    // Enrolment must name the authority for holding somebody's biometrics —
    // a consent record, a case number, a policy reference.
    if (parsed.data.authority.trim().length < 3) {
      throw badRequest('Enrolling a face requires an authority reference: consent record, case number or policy.');
    }
    if (!parsed.data.fromObjectId) throw badRequest('Select the detection to enrol from.');

    const object = getObject(parsed.data.fromObjectId);
    if (!object || object.class !== 'face') throw notFound('No such face detection.');
    if (object.cameraId) assertCameraAccess(req, object.cameraId);
    embedding = getTemplate(object.id);
    if (!embedding) throw badRequest('That detection has no stored template to enrol.');
  } else if (!parsed.data.plate || normalisePlate(parsed.data.plate).length < 2) {
    throw badRequest('A plate entry needs a plate number.');
  }

  const entry = createEntry({
    watchlistId: watchlist.id,
    label: parsed.data.label,
    plate: parsed.data.plate ?? '',
    embedding,
    notes: parsed.data.notes,
    authority: parsed.data.authority,
    expiresAt,
    createdBy: req.auth!.userId,
  });

  recordAudit({
    userId: req.auth!.userId,
    username: req.auth!.username,
    action: watchlist.kind === 'face' ? 'analytics.face.enrolled' : 'analytics.plate.enrolled',
    target: entry.id,
    detail: `"${entry.label}" onto "${watchlist.name}", authority "${entry.authority}", `
      + `expires ${new Date(expiresAt).toISOString().slice(0, 10)}`,
    ip: req.ip ?? '',
  });
  res.status(201).json(entry);
}));

analyticsRouter.delete('/entries/:id', requirePermission('analytics.enroll'), handle(async (req, res) => {
  const entry = getEntry(req.params.id!);
  if (!entry) throw notFound('No such entry.');
  deleteEntry(entry.id);
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'analytics.entry.deleted', target: entry.id, detail: entry.label, ip: req.ip ?? '',
  });
  res.json({ ok: true });
}));

/* ---------------------------------- hits ---------------------------------- */

analyticsRouter.get('/hits', requirePermission('analytics.view'), handle(async (req, res) => {
  const canFace = hasPermission(req.auth!.permissions, 'analytics.face');
  const scope = req.auth!.cameraScope;
  const hits = listHits({
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
    from: req.query.from ? Number(req.query.from) : undefined,
    to: req.query.to ? Number(req.query.to) : undefined,
    limit: Math.min(500, Number(req.query.limit ?? 100)),
  }).filter((hit) => {
    if (hit.cameraId && scope && !scope.has(hit.cameraId)) return false;
    if (!canFace && hit.text === '') return false;
    return true;
  });
  res.json(hits);
}));

analyticsRouter.post('/hits/:id/review', requirePermission('analytics.view'), handle(async (req, res) => {
  const hit = getHit(req.params.id!);
  if (!hit) throw notFound('No such hit.');
  if (hit.cameraId) assertCameraAccess(req, hit.cameraId);

  const parsed = z.object({ status: z.enum(['confirmed', 'rejected']) }).safeParse(req.body);
  if (!parsed.success) throw badRequest('A review is either confirmed or rejected.');

  const updated = reviewHit(hit.id, parsed.data.status, req.auth!.userId);
  recordAudit({
    userId: req.auth!.userId,
    username: req.auth!.username,
    action: `analytics.hit.${parsed.data.status}`,
    target: hit.id,
    detail: `${hit.label ?? 'unknown'} on ${hit.cameraName ?? hit.cameraId ?? 'unknown camera'}`,
    ip: req.ip ?? '',
  });
  if (updated) bus.emit('watchlist.hit', updated);
  res.json(updated);
}));
