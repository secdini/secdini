import { Router } from 'express';
import { z } from 'zod';
import { handle, requireAuth, requirePermission, scopedCameraIds } from '../auth/middleware.js';
import { acknowledgeAll, acknowledgeEvent, createEvent, getEvent, listEvents } from '../domain/events.js';
import { recordAudit } from '../domain/users.js';
import { bus } from '../events/bus.js';
import { badRequest, notFound } from '../util/errors.js';

export const eventRouter = Router();

eventRouter.use(requireAuth);

function splitParam(value: unknown): string[] | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  return value.split(',').map((entry) => entry.trim()).filter(Boolean);
}

/** Intersect a caller's requested cameras with the cameras their role allows. */
function resolveCameraFilter(req: Parameters<typeof scopedCameraIds>[0], requested?: string[]): string[] | null {
  const scope = scopedCameraIds(req);
  if (!requested) return scope;
  if (!scope) return requested;
  return requested.filter((id) => scope.includes(id));
}

eventRouter.get('/', requirePermission('events.view'), handle(async (req, res) => {
  const limit = Math.min(500, Math.max(1, Number(req.query.limit ?? 100)));
  const offset = Math.max(0, Number(req.query.offset ?? 0));
  const result = listEvents({
    cameraIds: resolveCameraFilter(req, splitParam(req.query.cameraIds)),
    types: splitParam(req.query.types),
    severities: splitParam(req.query.severities),
    from: req.query.from ? Number(req.query.from) : undefined,
    to: req.query.to ? Number(req.query.to) : undefined,
    unacknowledgedOnly: req.query.unacknowledged === 'true',
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    limit,
    offset,
  });
  res.json({ ...result, limit, offset });
}));

eventRouter.get('/:id', requirePermission('events.view'), handle(async (req, res) => {
  const event = getEvent(req.params.id!);
  if (!event) throw notFound('No such event.');
  res.json(event);
}));

eventRouter.post('/:id/ack', requirePermission('events.ack'), handle(async (req, res) => {
  const event = acknowledgeEvent(req.params.id!, req.auth!.userId);
  if (!event) throw notFound('No such event.');
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'event.acknowledged', target: event.id, detail: event.type, ip: req.ip ?? '',
  });
  bus.emit('event.updated', event);
  res.json(event);
}));

eventRouter.post('/ack-all', requirePermission('events.ack'), handle(async (req, res) => {
  const count = acknowledgeAll(req.auth!.userId, scopedCameraIds(req));
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'event.acknowledged.bulk', detail: `${count} events`, ip: req.ip ?? '',
  });
  res.json({ acknowledged: count });
}));

const manualSchema = z.object({
  cameraId: z.string().optional(),
  type: z.string().min(1).max(60).default('manual'),
  severity: z.enum(['info', 'warning', 'alarm', 'critical']).default('info'),
  message: z.string().min(1).max(500),
});

/** Operators raising an alarm by hand — a panic button, a radio call. */
eventRouter.post('/', requirePermission('events.ack'), handle(async (req, res) => {
  const parsed = manualSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid event', parsed.error.flatten());
  const event = createEvent({
    cameraId: parsed.data.cameraId ?? null,
    type: parsed.data.type,
    severity: parsed.data.severity,
    message: parsed.data.message,
    meta: { raisedBy: req.auth!.username },
  });
  bus.emit('event.new', event);
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'event.raised', target: event.id, detail: event.message, ip: req.ip ?? '',
  });
  res.status(201).json(event);
}));
