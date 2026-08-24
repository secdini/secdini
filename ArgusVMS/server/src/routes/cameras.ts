import { Router, type Request } from 'express';
import { z } from 'zod';
import { readPolicy } from '../analytics/policy.js';
import { hasPermission } from '../auth/permissions.js';
import {
  assertCameraAccess, handle, requireAuth, requirePermission,
} from '../auth/middleware.js';
import {
  createCamera, createTag, deleteCamera, deleteTag, getCamera, getCameraRow,
  listCameras, listTags, updateCamera, type CameraInput,
} from '../domain/cameras.js';
import { recordAudit } from '../domain/users.js';
import { streamManager } from '../media/manager.js';
import {
  continuousMove, deletePreset, getPreset, gotoPreset, listPresets, ptzPosition, savePreset, stopMove,
} from '../media/ptz.js';
import { bus } from '../events/bus.js';
import { badRequest, forbidden, notFound } from '../util/errors.js';

export const cameraRouter = Router();

const cameraSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional(),
  location: z.string().max(200).optional(),
  sourceKind: z.enum(['rtsp', 'rtmp', 'http', 'file', 'simulated']).optional(),
  sourceUrl: z.string().max(500).optional(),
  username: z.string().max(120).optional(),
  password: z.string().max(200).nullable().optional(),
  transport: z.enum(['tcp', 'udp']).optional(),
  enabled: z.boolean().optional(),
  recordingMode: z.enum(['continuous', 'motion', 'off']).optional(),
  retentionDays: z.number().int().min(1).max(365).optional(),
  transcode: z.boolean().optional(),
  motionEnabled: z.boolean().optional(),
  motionSensitivity: z.number().int().min(0).max(100).optional(),
  ptzKind: z.enum(['none', 'onvif', 'simulated']).optional(),
  ptzUrl: z.string().max(500).optional(),
  analytics: z.object({
    plate: z.object({
      enabled: z.boolean(),
      minConfidence: z.number().min(0).max(1).optional(),
      grammar: z.string().max(40).optional(),
    }).optional(),
    face: z.object({
      enabled: z.boolean(),
      purpose: z.string().max(500).optional(),
      minConfidence: z.number().min(0).max(1).optional(),
      storeAllDetections: z.boolean().optional(),
    }).optional(),
  }).optional(),
  tags: z.array(z.string()).optional(),
});

/**
 * Switching biometric identification on for a camera is not an ordinary camera
 * edit: it needs the analytics grant, a stated purpose, and the system-wide
 * switch already turned on by somebody who could see what it means.
 */
function guardAnalytics(req: Request, analytics: unknown): void {
  const requested = analytics as CameraInput['analytics'];
  if (!requested?.face?.enabled) return;

  if (!hasPermission(req.auth?.permissions ?? [], 'analytics.manage')) {
    throw forbidden('Turning face recognition on for a camera needs the analytics management permission.');
  }
  if ((requested.face.purpose ?? '').trim().length < 10) {
    throw badRequest('State the purpose for running face recognition on this camera before enabling it.');
  }
  if (!readPolicy().faceEnabled) {
    throw badRequest('Face recognition is switched off system-wide. Turn it on under Admin → Analytics first.');
  }
}

cameraRouter.use(requireAuth);

cameraRouter.get('/', requirePermission('camera.view'), handle(async (req, res) => {
  const scope = req.auth!.cameraScope;
  const cameras = listCameras().filter((camera) => !scope || scope.has(camera.id));
  res.json(cameras.map((camera) => ({ ...camera, live: streamManager.isRunning(camera.id) })));
}));

cameraRouter.get('/:id', requirePermission('camera.view'), handle(async (req, res) => {
  const camera = getCamera(req.params.id!);
  if (!camera) throw notFound('No such camera.');
  assertCameraAccess(req, camera.id);
  res.json({ ...camera, live: streamManager.isRunning(camera.id) });
}));

cameraRouter.post('/', requirePermission('camera.manage'), handle(async (req, res) => {
  const parsed = cameraSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid camera', parsed.error.flatten());
  if (parsed.data.sourceKind !== 'simulated' && !parsed.data.sourceUrl) {
    throw badRequest('A source URL is required for this source type.');
  }
  guardAnalytics(req, parsed.data.analytics);
  const camera = createCamera(parsed.data);
  streamManager.syncOne(camera.id);
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'camera.created', target: camera.id, detail: camera.name, ip: req.ip ?? '',
  });
  bus.emit('camera.changed', { cameraId: camera.id });
  res.status(201).json(camera);
}));

cameraRouter.patch('/:id', requirePermission('camera.manage'), handle(async (req, res) => {
  const parsed = cameraSchema.partial().safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid camera', parsed.error.flatten());
  assertCameraAccess(req, req.params.id!);
  guardAnalytics(req, parsed.data.analytics);
  const camera = updateCamera(req.params.id!, parsed.data);
  if (!camera) throw notFound('No such camera.');
  streamManager.syncOne(camera.id);
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'camera.updated', target: camera.id, detail: JSON.stringify(Object.keys(parsed.data)), ip: req.ip ?? '',
  });
  bus.emit('camera.changed', { cameraId: camera.id });
  res.json(camera);
}));

cameraRouter.delete('/:id', requirePermission('camera.manage'), handle(async (req, res) => {
  const camera = getCamera(req.params.id!);
  if (!camera) throw notFound('No such camera.');
  assertCameraAccess(req, camera.id);
  streamManager.remove(camera.id);
  deleteCamera(camera.id);
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'camera.deleted', target: camera.id, detail: camera.name, ip: req.ip ?? '',
  });
  bus.emit('camera.changed', { cameraId: camera.id });
  res.json({ ok: true });
}));

cameraRouter.post('/:id/restart', requirePermission('camera.manage'), handle(async (req, res) => {
  const camera = getCamera(req.params.id!);
  if (!camera) throw notFound('No such camera.');
  assertCameraAccess(req, camera.id);
  streamManager.restart(camera.id);
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'camera.restarted', target: camera.id, ip: req.ip ?? '',
  });
  res.json({ ok: true });
}));

cameraRouter.get('/:id/snapshot.jpg', requirePermission('camera.view'), handle(async (req, res) => {
  assertCameraAccess(req, req.params.id!);
  const file = streamManager.snapshotPath(req.params.id!);
  if (!file) throw notFound('No snapshot yet.');
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(file);
}));

/* ---------------------------------- PTZ ---------------------------------- */

const moveSchema = z.object({
  pan: z.number().min(-1).max(1).default(0),
  tilt: z.number().min(-1).max(1).default(0),
  zoom: z.number().min(-1).max(1).default(0),
  speed: z.number().min(0.05).max(1).default(0.6),
});

function ptzCamera(req: { params: Record<string, string | undefined> }) {
  const row = getCameraRow(req.params.id!);
  if (!row) throw notFound('No such camera.');
  if (row.ptz_kind === 'none') throw badRequest('That camera is not a PTZ device.');
  return row;
}

cameraRouter.get('/:id/ptz', requirePermission('camera.view'), handle(async (req, res) => {
  assertCameraAccess(req, req.params.id!);
  res.json({ position: ptzPosition(req.params.id!), presets: listPresets(req.params.id!) });
}));

cameraRouter.post('/:id/ptz/move', requirePermission('ptz.control'), handle(async (req, res) => {
  assertCameraAccess(req, req.params.id!);
  const camera = ptzCamera(req);
  const parsed = moveSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw badRequest('Invalid PTZ vector', parsed.error.flatten());
  const { pan, tilt, zoom, speed } = parsed.data;
  await continuousMove(camera, { pan, tilt, zoom }, speed);
  res.json({ position: ptzPosition(camera.id) });
}));

cameraRouter.post('/:id/ptz/stop', requirePermission('ptz.control'), handle(async (req, res) => {
  assertCameraAccess(req, req.params.id!);
  const camera = ptzCamera(req);
  await stopMove(camera);
  res.json({ position: ptzPosition(camera.id) });
}));

cameraRouter.post('/:id/ptz/presets', requirePermission('ptz.control'), handle(async (req, res) => {
  assertCameraAccess(req, req.params.id!);
  const camera = ptzCamera(req);
  const parsed = z.object({ name: z.string().min(1).max(80), number: z.number().int().min(1).max(255).optional() })
    .safeParse(req.body);
  if (!parsed.success) throw badRequest('A preset name is required.');
  const preset = savePreset(camera.id, parsed.data);
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'ptz.preset.saved', target: camera.id, detail: preset.name, ip: req.ip ?? '',
  });
  res.status(201).json(preset);
}));

cameraRouter.post('/:id/ptz/presets/:presetId/go', requirePermission('ptz.control'), handle(async (req, res) => {
  assertCameraAccess(req, req.params.id!);
  const camera = ptzCamera(req);
  const preset = getPreset(req.params.presetId!);
  if (!preset || preset.cameraId !== camera.id) throw notFound('No such preset.');
  await gotoPreset(camera, preset);
  res.json({ position: ptzPosition(camera.id) });
}));

cameraRouter.delete('/:id/ptz/presets/:presetId', requirePermission('ptz.control'), handle(async (req, res) => {
  assertCameraAccess(req, req.params.id!);
  const preset = getPreset(req.params.presetId!);
  if (!preset || preset.cameraId !== req.params.id) throw notFound('No such preset.');
  deletePreset(preset.id);
  res.json({ ok: true });
}));

/* ---------------------------------- tags --------------------------------- */

export const tagRouter = Router();
tagRouter.use(requireAuth);

tagRouter.get('/', requirePermission('camera.view'), handle(async (_req, res) => {
  res.json(listTags());
}));

tagRouter.post('/', requirePermission('camera.manage'), handle(async (req, res) => {
  const parsed = z.object({
    name: z.string().min(1).max(80),
    kind: z.enum(['group', 'tag']).default('group'),
    parentId: z.string().nullable().default(null),
  }).safeParse(req.body);
  if (!parsed.success) throw badRequest('A tag name is required.');
  res.status(201).json(createTag(parsed.data.name, parsed.data.kind, parsed.data.parentId));
}));

tagRouter.delete('/:id', requirePermission('camera.manage'), handle(async (req, res) => {
  if (!deleteTag(req.params.id!)) throw notFound('No such tag.');
  res.json({ ok: true });
}));

/** Guard used by routes that must never leak a camera outside the role scope. */
export function requireCameraInScope(req: { auth?: { cameraScope: Set<string> | null } }, cameraId: string): void {
  const scope = req.auth?.cameraScope;
  if (scope && !scope.has(cameraId)) throw forbidden('That camera is outside your role scope.');
}
