import { Router } from 'express';
import { z } from 'zod';
import { handle, requireAuth, requirePermission } from '../auth/middleware.js';
import {
  deleteDrone, createDrone, getDrone, getMission, listDrones, listMissions, missionLog,
  pendingProposals, updateDrone,
} from '../domain/drones.js';
import { recordAudit } from '../domain/users.js';
import { chooseDrone } from '../drones/dispatch.js';
import { droneManager } from '../drones/manager.js';
import { readDispatchPolicy, writeDispatchPolicy } from '../drones/policy.js';
import { preflightChecks } from '../drones/safety.js';
import { isValidLatLon } from '../util/geo.js';
import { badRequest, notFound } from '../util/errors.js';

export const droneRouter = Router();

droneRouter.use(requireAuth);

droneRouter.get('/', requirePermission('drone.view'), handle(async (_req, res) => {
  res.json({
    drones: listDrones(),
    proposals: pendingProposals(),
    policy: readDispatchPolicy(),
  });
}));

droneRouter.get('/missions', requirePermission('drone.view'), handle(async (req, res) => {
  res.json(listMissions(Math.min(500, Number(req.query.limit ?? 100))));
}));

droneRouter.get('/missions/:id', requirePermission('drone.view'), handle(async (req, res) => {
  const mission = getMission(req.params.id!);
  if (!mission) throw notFound('No such mission.');
  res.json({ mission, log: missionLog(mission.id) });
}));

const targetSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  label: z.string().min(1).max(120),
  reason: z.string().min(3).max(300),
  droneId: z.string().optional(),
  subjectPlate: z.string().max(16).optional(),
});

/** An operator asking for a flight by hand still produces a proposal. */
droneRouter.post('/proposals', requirePermission('drone.launch'), handle(async (req, res) => {
  const parsed = targetSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid dispatch request', parsed.error.flatten());

  const target = { latitude: parsed.data.latitude, longitude: parsed.data.longitude };
  if (!isValidLatLon(target)) throw badRequest('That target position is not usable.');

  const drone = parsed.data.droneId ? getDrone(parsed.data.droneId) : chooseDrone(target);
  if (!drone) throw badRequest('No aircraft is available within range of that position.');

  const result = droneManager.propose({
    drone,
    target,
    targetLabel: parsed.data.label,
    reason: parsed.data.reason,
    subjectPlate: parsed.data.subjectPlate ?? '',
  });
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'drone.proposed', target: result.mission.id,
    detail: `${drone.name} to ${parsed.data.label} — ${parsed.data.reason}`, ip: req.ip ?? '',
  });
  res.status(201).json(result);
}));

droneRouter.get('/proposals/:id/checks', requirePermission('drone.view'), handle(async (req, res) => {
  const mission = getMission(req.params.id!);
  if (!mission?.droneId) throw notFound('No such mission.');
  const drone = getDrone(mission.droneId);
  if (!drone) throw notFound('That aircraft is no longer configured.');
  res.json(preflightChecks(drone, mission.target));
}));

const authoriseSchema = z.object({
  authority: z.string().min(3).max(200),
});

/**
 * Authorising a flight is the moment a person takes responsibility for it, so
 * it needs a stated authority and it is recorded against their account.
 */
droneRouter.post('/proposals/:id/authorise', requirePermission('drone.launch'), handle(async (req, res) => {
  const parsed = authoriseSchema.safeParse(req.body);
  if (!parsed.success) {
    throw badRequest('Authorising a flight requires an authority reference — who is the pilot in command.');
  }

  const result = await droneManager.authorise(
    req.params.id!,
    { id: req.auth!.userId, username: req.auth!.username },
    parsed.data.authority,
  );
  if (!result.mission) throw notFound('No such mission.');
  if (result.problem) {
    res.status(409).json({ error: result.problem, checks: result.checks, mission: result.mission });
    return;
  }
  res.json(result);
}));

droneRouter.post('/proposals/:id/decline', requirePermission('drone.view'), handle(async (req, res) => {
  const note = typeof req.body?.note === 'string' ? req.body.note.slice(0, 300) : '';
  const mission = droneManager.decline(
    req.params.id!,
    { id: req.auth!.userId, username: req.auth!.username },
    note,
  );
  if (!mission) throw notFound('No such mission.');
  res.json(mission);
}));

/** Recall. Available to anybody who can control a flight, with no confirmation. */
droneRouter.post('/missions/:id/abort', requirePermission('drone.control'), handle(async (req, res) => {
  const reason = typeof req.body?.reason === 'string' && req.body.reason
    ? req.body.reason.slice(0, 200)
    : 'recalled by an operator';
  const mission = await droneManager.abort(req.params.id!, req.auth!.username, reason);
  if (!mission) throw notFound('No such mission.');
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'drone.abort', target: mission.id, detail: reason, ip: req.ip ?? '',
  });
  res.json(mission);
}));

droneRouter.post('/missions/:id/retask', requirePermission('drone.control'), handle(async (req, res) => {
  const parsed = z.object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    label: z.string().min(1).max(120),
    reason: z.string().max(200).default('operator retask'),
  }).safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid retask request', parsed.error.flatten());

  const accepted = await droneManager.retask(
    req.params.id!,
    { latitude: parsed.data.latitude, longitude: parsed.data.longitude },
    parsed.data.label,
    parsed.data.reason,
  );
  if (!accepted) throw badRequest('That retask was refused — check the mission is flying and inside the geofence.');
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'drone.retask', target: req.params.id!, detail: parsed.data.label, ip: req.ip ?? '',
  });
  res.json(getMission(req.params.id!));
}));

/* ------------------------------ configuration ----------------------------- */

const droneSchema = z.object({
  name: z.string().min(1).max(120),
  adapter: z.string().max(40).optional(),
  endpoint: z.string().max(300).optional(),
  home: z.object({ latitude: z.number(), longitude: z.number() }).optional(),
  homeAltitude: z.number().optional(),
  cameraId: z.string().nullable().optional(),
  enabled: z.boolean().optional(),
  limits: z.object({
    maxRangeM: z.number().min(10).max(20000).optional(),
    cruiseAltitudeM: z.number().min(5).max(400).optional(),
    maxAltitudeM: z.number().min(5).max(400).optional(),
    cruiseSpeedMs: z.number().min(1).max(50).optional(),
    enduranceSeconds: z.number().min(60).max(7200).optional(),
    reservePercent: z.number().min(5).max(80).optional(),
    maxMissionSeconds: z.number().min(30).max(7200).optional(),
    curfewStartMinute: z.number().min(0).max(1440).optional(),
    curfewEndMinute: z.number().min(0).max(1440).optional(),
  }).optional(),
});

droneRouter.post('/', requirePermission('drone.manage'), handle(async (req, res) => {
  const parsed = droneSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid aircraft', parsed.error.flatten());
  const drone = createDrone(parsed.data);
  await droneManager.sync();
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'drone.created', target: drone.id, detail: drone.name, ip: req.ip ?? '',
  });
  res.status(201).json(getDrone(drone.id));
}));

droneRouter.patch('/:id', requirePermission('drone.manage'), handle(async (req, res) => {
  const parsed = droneSchema.partial().safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid aircraft', parsed.error.flatten());
  const drone = updateDrone(req.params.id!, parsed.data);
  if (!drone) throw notFound('No such aircraft.');
  await droneManager.sync();
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'drone.updated', target: drone.id, detail: Object.keys(parsed.data).join(','), ip: req.ip ?? '',
  });
  res.json(getDrone(drone.id));
}));

droneRouter.delete('/:id', requirePermission('drone.manage'), handle(async (req, res) => {
  const drone = getDrone(req.params.id!);
  if (!drone) throw notFound('No such aircraft.');
  deleteDrone(drone.id);
  await droneManager.sync();
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'drone.deleted', target: drone.id, detail: drone.name, ip: req.ip ?? '',
  });
  res.json({ ok: true });
}));

droneRouter.put('/policy', requirePermission('drone.manage'), handle(async (req, res) => {
  const parsed = z.object({
    enabled: z.boolean().optional(),
    eventTypes: z.array(z.string().max(60)).max(20).optional(),
    proposalTtlSeconds: z.number().min(15).max(900).optional(),
    pursuitEnabled: z.boolean().optional(),
    noticeText: z.string().max(2000).optional(),
  }).safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid dispatch policy', parsed.error.flatten());

  const policy = writeDispatchPolicy(parsed.data);
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'drone.policy.updated', detail: Object.keys(parsed.data).join(','), ip: req.ip ?? '',
  });
  res.json(policy);
}));
