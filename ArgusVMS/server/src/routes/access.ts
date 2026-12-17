import { Router } from 'express';
import { z } from 'zod';
import { handle, requireAuth, requirePermission } from '../auth/middleware.js';
import {
  assessTag, createGate, createTag, deleteGate, deleteTag, getGate, getTag, listGates, listTags,
  recentReads, recordTagRead, updateGate,
} from '../domain/gates.js';
import { createEvent } from '../domain/events.js';
import { recordAudit } from '../domain/users.js';
import { bus } from '../events/bus.js';
import { badRequest, notFound } from '../util/errors.js';
import { DAY } from '../util/time.js';
import { readLenelConfig, writeLenelConfig } from '../access/providers/lenel.js';
import { listMappings, mapReaderToGate, readState } from '../access/state.js';
import { providerById, providers, restartAccessSync, syncCredentials } from '../access/sync.js';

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
  const existing = getTag(req.params.id!);
  if (!existing) throw notFound('No such tag.');
  // A credential the access control system owns is withdrawn there, not here.
  // Deleting the row would only make a live badge read as unregistered until
  // the next sync put it back — long enough to raise a breach on a lawful
  // entry. Hiding the button in the UI is not enough; this is the guard.
  if (existing.source !== 'manual') {
    throw badRequest(
      `That credential belongs to ${existing.source}. Revoke it there — a row removed here `
      + 'comes back on the next sync, and until it does a valid badge reads as unregistered.',
    );
  }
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

/* ------------------------------- providers -------------------------------- */

/**
 * Access control system integration.
 *
 * The webhook above always works and needs nothing configured. A provider goes
 * further: it owns the credential register and streams its own events, so the
 * VMS knows which badges are valid without anybody retyping them.
 */
accessRouter.get('/providers', requirePermission('access.view'), handle(async (_req, res) => {
  const config = readLenelConfig();
  res.json(providers().map((provider) => ({
    id: provider.id,
    label: provider.label,
    configured: provider.configured(),
    state: readState(provider.id),
    ...(provider.id === 'lenel' ? {
      // The password is never sent back; the client only needs to know whether
      // one is stored.
      config: { ...config, password: '', hasPassword: config.password.length > 0 },
    } : {}),
  })));
}));

accessRouter.put('/providers/lenel/config', requirePermission('access.manage'), handle(async (req, res) => {
  const parsed = z.object({
    enabled: z.boolean().optional(),
    baseUrl: z.string().max(300).optional(),
    username: z.string().max(120).optional(),
    password: z.string().max(200).optional(),
    directory: z.string().max(120).optional(),
    verifyTls: z.boolean().optional(),
    pollSeconds: z.number().int().min(2).max(300).optional(),
    syncMinutes: z.number().int().min(1).max(1440).optional(),
    applicationId: z.string().max(120).optional(),
  }).safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid OnGuard settings', parsed.error.flatten());

  const config = writeLenelConfig(parsed.data);
  // The poll and sync timers are built from these settings, so rebuild them.
  restartAccessSync();
  recordAudit({
    userId: req.auth!.userId,
    username: req.auth!.username,
    action: 'access.provider.configured',
    target: 'lenel',
    detail: Object.keys(parsed.data).filter((key) => key !== 'password').join(','),
    ip: req.ip ?? '',
  });
  res.json({ ...config, password: '', hasPassword: config.password.length > 0 });
}));

accessRouter.post('/providers/:id/test', requirePermission('access.manage'), handle(async (req, res) => {
  const provider = providerById(req.params.id!);
  if (!provider) throw notFound('No such provider.');
  res.json(await provider.test());
}));

accessRouter.post('/providers/:id/sync', requirePermission('access.manage'), handle(async (req, res) => {
  const provider = providerById(req.params.id!);
  if (!provider) throw notFound('No such provider.');
  if (!provider.configured()) throw badRequest('That provider is not configured yet.');
  try {
    const result = await syncCredentials(provider, { id: req.auth!.userId, username: req.auth!.username });
    res.json(result);
  } catch (error) {
    throw badRequest(error instanceof Error ? error.message : 'The sync failed.');
  }
}));

accessRouter.get('/providers/:id/readers', requirePermission('access.view'), handle(async (req, res) => {
  res.json(listMappings(req.params.id!));
}));

accessRouter.put('/providers/:id/readers/:externalId', requirePermission('access.manage'), handle(async (req, res) => {
  const parsed = z.object({ gateId: z.string().nullable() }).safeParse(req.body);
  if (!parsed.success) throw badRequest('A gate id, or null to unmap, is required.');

  const mapping = mapReaderToGate(req.params.id!, req.params.externalId!, parsed.data.gateId);
  if (!mapping) throw notFound('No such reader.');
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'access.reader.mapped', target: mapping.externalId,
    detail: `${mapping.externalName} → ${mapping.gateName ?? 'unmapped'}`, ip: req.ip ?? '',
  });
  res.json(mapping);
}));
