import { Router } from 'express';
import { z } from 'zod';
import { assertCameraAccess, handle, requireAuth, requirePermission } from '../auth/middleware.js';
import { recordedBlocks } from '../domain/segments.js';
import { recordAudit } from '../domain/users.js';
import { cancelExport, deleteExport, getExport, listExports, queueExport } from '../media/exporter.js';
import { badRequest, notFound } from '../util/errors.js';
import { HOUR } from '../util/time.js';

export const exportRouter = Router();

exportRouter.use(requireAuth);

exportRouter.get('/', requirePermission('video.export'), handle(async (req, res) => {
  const scope = req.auth!.cameraScope;
  res.json(listExports(200).filter((job) => !job.cameraId || !scope || scope.has(job.cameraId)));
}));

const createSchema = z.object({
  cameraId: z.string().min(1),
  startTs: z.number().int(),
  endTs: z.number().int(),
  format: z.enum(['mp4', 'mp4-annotated']).default('mp4'),
  label: z.string().max(160).default(''),
});

exportRouter.post('/', requirePermission('video.export'), handle(async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid export request', parsed.error.flatten());
  const { cameraId, startTs, endTs } = parsed.data;
  assertCameraAccess(req, cameraId);

  if (endTs <= startTs) throw badRequest('The export must end after it starts.');
  if (endTs - startTs > 4 * HOUR) throw badRequest('A single export may not exceed four hours.');
  if (recordedBlocks(cameraId, startTs, endTs).length === 0) {
    throw badRequest('There is no recorded video in that range.');
  }

  const job = queueExport({ ...parsed.data, createdBy: req.auth!.userId });
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'export.requested', target: job.id,
    detail: `${cameraId} ${new Date(startTs).toISOString()} → ${new Date(endTs).toISOString()}`,
    ip: req.ip ?? '',
  });
  res.status(202).json(job);
}));

exportRouter.get('/:id', requirePermission('video.export'), handle(async (req, res) => {
  const job = getExport(req.params.id!);
  if (!job) throw notFound('No such export.');
  if (job.cameraId) assertCameraAccess(req, job.cameraId);
  res.json(job);
}));

exportRouter.post('/:id/cancel', requirePermission('video.export'), handle(async (req, res) => {
  const job = getExport(req.params.id!);
  if (!job) throw notFound('No such export.');
  if (job.cameraId) assertCameraAccess(req, job.cameraId);
  res.json({ cancelled: cancelExport(job.id) });
}));

exportRouter.delete('/:id', requirePermission('video.export'), handle(async (req, res) => {
  const job = getExport(req.params.id!);
  if (!job) throw notFound('No such export.');
  if (job.cameraId) assertCameraAccess(req, job.cameraId);
  deleteExport(job.id);
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'export.deleted', target: job.id, ip: req.ip ?? '',
  });
  res.json({ ok: true });
}));
