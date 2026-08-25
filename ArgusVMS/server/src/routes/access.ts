import { Router } from 'express';
import { z } from 'zod';
import { handle, requireAuth, requirePermission } from '../auth/middleware.js';
import {
  assessTag, createGate, createTag, deleteGate, deleteTag, getGate, listGates, listTags,
  recentReads, recordTagRead, updateGate,
} from '../domain/gates.js';
import { createEvent } from '../domain/events.js';
import { recordAudit } from '../domain/users.js';
import { bus } from '../events/bus.js';
import { badRequest, notFound } from '../util/errors.js';
import { DAY } from '../util/time.js';

export const accessRouter = Router();

accessRouter.use(requireAuth);

accessRouter.get('/gates', requirePermission('access.view'), handle(async (_req, res) => {
  res.json(listGates());
}));

const gateSchema = z.object({
  name: z.string().min(1).max(120),
  cameraId: z.string().nullable().optional(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  tagWindowSeconds: z.number().int().min(1).max(300).optional(),
  enabled: z.boolean().optional(),
});

accessRouter.post('/gates', requirePermission('access.manage'), handle(async (req, res) => {
  const parsed = gateSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid gate', parsed.error.flatten());
  const gate = createGate(parsed.data);
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'gate.created', target: gate.id, detail: gate.name, ip: req.ip ?? '',
  });
  res.status(201).json(gate);
}));

accessRouter.patch('/gates/:id', requirePermission('access.manage'), handle(async (req, res) => {
  const parsed = gateSchema.partial().safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid gate', parsed.error.flatten());
  const gate = updateGate(req.params.id!, parsed.data);
  if (!gate) throw notFound('No such gate.');
  res.json(gate);
}));

accessRouter.delete('/gates/:id', requirePermission('access.manage'), handle(async (req, res) => {
  if (!deleteGate(req.params.id!)) throw notFound('No such gate.');
  res.json({ ok: true });
}));

/* ---------------------------------- tags ---------------------------------- */

accessRouter.get('/tags', requirePermission('access.view'), handle(async (_req, res) => {
  res.json(listTags());
}));

accessRouter.post('/tags', requirePermission('access.manage'), handle(async (req, res) => {
  const parsed = z.object({
    tagId: z.string().min(1).max(64),
    label: z.string().min(1).max(160),
    plate: z.string().max(16).optional(),
    expiresInDays: z.number().int().min(1).max(3650).optional(),
  }).safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid tag', parsed.error.flatten());

  const tag = createTag({
    tagId: parsed.data.tagId,
    label: parsed.data.label,
    plate: parsed.data.plate,
    expiresAt: parsed.data.expiresInDays ? Date.now() + parsed.data.expiresInDays * DAY : null,
  });
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'access.tag.registered', target: tag.id, detail: `${tag.label} (${tag.tagId})`, ip: req.ip ?? '',
  });
  res.status(201).json(tag);
}));

accessRouter.delete('/tags/:id', requirePermission('access.manage'), handle(async (req, res) => {
  if (!deleteTag(req.params.id!)) throw notFound('No such tag.');
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'access.tag.removed', target: req.params.id!, ip: req.ip ?? '',
  });
  res.json({ ok: true });
}));

/* -------------------------------- tag reads ------------------------------- */

accessRouter.get('/reads', requirePermission('access.view'), handle(async (req, res) => {
  const gateId = typeof req.query.gateId === 'string' && req.query.gateId ? req.query.gateId : null;
  res.json(recentReads(gateId, Math.min(500, Number(req.query.limit ?? 100))));
}));

const readSchema = z.object({
  gateId: z.string().min(1),
  tagId: z.string().min(1).max(64),
  at: z.number().int().optional(),
});

/**
 * Where the access control system posts what its readers saw.
 *
 * This is the integration point: a barrier controller, an RFID head or a
 * middleware bridge posts a tag read, and the correlation with what the camera
 * saw happens here. A read that names no registered tag is still recorded —
 * knowing an unknown credential was presented is worth as much as knowing a
 * valid one was.
 */
accessRouter.post('/reads', requirePermission('access.manage'), handle(async (req, res) => {
  const parsed = readSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid tag read', parsed.error.flatten());

  const gate = getGate(parsed.data.gateId);
  if (!gate) throw notFound('No such gate.');

  const at = parsed.data.at ?? Date.now();
  const assessment = assessTag(parsed.data.tagId, at);
  const read = recordTagRead({
    gateId: gate.id,
    tagId: parsed.data.tagId,
    at,
    valid: assessment.valid,
    reason: assessment.reason,
  });

  if (!assessment.valid) {
    const event = createEvent({
      cameraId: gate.cameraId,
      type: 'gate.tag.rejected',
      severity: 'warning',
      startedAt: at,
      endedAt: at,
      message: `Tag ${parsed.data.tagId} rejected at ${gate.name}: ${assessment.reason}`,
      meta: { gateId: gate.id, tagId: parsed.data.tagId, reason: assessment.reason },
    });
    bus.emit('event.new', event);
  }

  res.status(201).json(read);
}));
