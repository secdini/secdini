import { Router } from 'express';
import { z } from 'zod';
import { assertCameraAccess, handle, requireAuth, requirePermission } from '../auth/middleware.js';
import { all, get, run } from '../db/index.js';
import type { Investigation, InvestigationClip } from '../domain/types.js';
import { recordAudit } from '../domain/users.js';
import { getExport, queueExport } from '../media/exporter.js';
import { newId } from '../util/ids.js';
import { badRequest, notFound } from '../util/errors.js';

export const investigationRouter = Router();

investigationRouter.use(requireAuth);

interface InvestigationRow {
  id: string;
  name: string;
  description: string;
  status: string;
  created_by: string | null;
  created_at: number;
  updated_at: number;
  author?: string | null;
}

interface ClipRow {
  id: string;
  investigation_id: string;
  camera_id: string;
  name: string;
  start_ts: number;
  end_ts: number;
  export_id: string | null;
  created_at: number;
  camera_name?: string | null;
}

function mapClip(row: ClipRow): InvestigationClip {
  const job = row.export_id ? getExport(row.export_id) : undefined;
  return {
    id: row.id,
    investigationId: row.investigation_id,
    cameraId: row.camera_id,
    cameraName: row.camera_name ?? undefined,
    name: row.name,
    startTs: row.start_ts,
    endTs: row.end_ts,
    exportId: row.export_id,
    exportStatus: job?.status,
    createdAt: row.created_at,
  };
}

function clipsFor(investigationId: string): InvestigationClip[] {
  return all<ClipRow>(
    `SELECT c.*, cam.name AS camera_name
     FROM investigation_clips c LEFT JOIN cameras cam ON cam.id = c.camera_id
     WHERE c.investigation_id = ? ORDER BY c.start_ts`,
    investigationId,
  ).map(mapClip);
}

function mapInvestigation(row: InvestigationRow, withClips: boolean): Investigation {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    status: row.status === 'closed' ? 'closed' : 'open',
    createdBy: row.created_by,
    createdByName: row.author ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(withClips ? { clips: clipsFor(row.id) } : {}),
  };
}

const SELECT = `
  SELECT i.*, u.display_name AS author
  FROM investigations i LEFT JOIN users u ON u.id = i.created_by`;

investigationRouter.get('/', requirePermission('investigations.view'), handle(async (_req, res) => {
  res.json(all<InvestigationRow>(`${SELECT} ORDER BY i.updated_at DESC LIMIT 200`)
    .map((row) => mapInvestigation(row, false)));
}));

investigationRouter.get('/:id', requirePermission('investigations.view'), handle(async (req, res) => {
  const row = get<InvestigationRow>(`${SELECT} WHERE i.id = ?`, req.params.id!);
  if (!row) throw notFound('No such investigation.');
  res.json(mapInvestigation(row, true));
}));

const createSchema = z.object({
  name: z.string().min(1).max(160),
  description: z.string().max(2000).default(''),
});

investigationRouter.post('/', requirePermission('investigations.manage'), handle(async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid investigation', parsed.error.flatten());
  const id = newId('inv');
  const now = Date.now();
  run(
    `INSERT INTO investigations (id, name, description, status, created_by, created_at, updated_at)
     VALUES (?,?,?, 'open', ?,?,?)`,
    id, parsed.data.name, parsed.data.description, req.auth!.userId, now, now,
  );
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'investigation.created', target: id, detail: parsed.data.name, ip: req.ip ?? '',
  });
  res.status(201).json(mapInvestigation(get<InvestigationRow>(`${SELECT} WHERE i.id = ?`, id)!, true));
}));

investigationRouter.patch('/:id', requirePermission('investigations.manage'), handle(async (req, res) => {
  const row = get<InvestigationRow>(`${SELECT} WHERE i.id = ?`, req.params.id!);
  if (!row) throw notFound('No such investigation.');
  const parsed = z.object({
    name: z.string().min(1).max(160).optional(),
    description: z.string().max(2000).optional(),
    status: z.enum(['open', 'closed']).optional(),
  }).safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid investigation', parsed.error.flatten());

  run(
    'UPDATE investigations SET name = ?, description = ?, status = ?, updated_at = ? WHERE id = ?',
    parsed.data.name ?? row.name,
    parsed.data.description ?? row.description,
    parsed.data.status ?? row.status,
    Date.now(),
    row.id,
  );
  res.json(mapInvestigation(get<InvestigationRow>(`${SELECT} WHERE i.id = ?`, row.id)!, true));
}));

investigationRouter.delete('/:id', requirePermission('investigations.manage'), handle(async (req, res) => {
  if (run('DELETE FROM investigations WHERE id = ?', req.params.id!).changes === 0) {
    throw notFound('No such investigation.');
  }
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'investigation.deleted', target: req.params.id!, ip: req.ip ?? '',
  });
  res.json({ ok: true });
}));

const clipSchema = z.object({
  cameraId: z.string().min(1),
  name: z.string().min(1).max(160),
  startTs: z.number().int(),
  endTs: z.number().int(),
});

investigationRouter.post('/:id/clips', requirePermission('investigations.manage'), handle(async (req, res) => {
  const investigation = get<InvestigationRow>('SELECT * FROM investigations WHERE id = ?', req.params.id!);
  if (!investigation) throw notFound('No such investigation.');
  const parsed = clipSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid clip', parsed.error.flatten());
  if (parsed.data.endTs <= parsed.data.startTs) throw badRequest('The clip must end after it starts.');
  assertCameraAccess(req, parsed.data.cameraId);

  const id = newId('clip');
  run(
    `INSERT INTO investigation_clips (id, investigation_id, camera_id, name, start_ts, end_ts, created_at)
     VALUES (?,?,?,?,?,?,?)`,
    id, investigation.id, parsed.data.cameraId, parsed.data.name,
    parsed.data.startTs, parsed.data.endTs, Date.now(),
  );
  run('UPDATE investigations SET updated_at = ? WHERE id = ?', Date.now(), investigation.id);
  res.status(201).json(clipsFor(investigation.id));
}));

investigationRouter.delete('/:id/clips/:clipId', requirePermission('investigations.manage'), handle(async (req, res) => {
  run('DELETE FROM investigation_clips WHERE id = ? AND investigation_id = ?', req.params.clipId!, req.params.id!);
  res.json(clipsFor(req.params.id!));
}));

/** Queue an export for every clip that does not already have one. */
investigationRouter.post('/:id/export', requirePermission('video.export'), handle(async (req, res) => {
  const investigation = get<InvestigationRow>('SELECT * FROM investigations WHERE id = ?', req.params.id!);
  if (!investigation) throw notFound('No such investigation.');
  const format = req.body?.format === 'mp4-annotated' ? 'mp4-annotated' : 'mp4';

  const queued: string[] = [];
  for (const clip of clipsFor(investigation.id)) {
    const existing = clip.exportId ? getExport(clip.exportId) : undefined;
    if (existing && ['queued', 'running', 'done'].includes(existing.status)) continue;
    assertCameraAccess(req, clip.cameraId);
    const job = queueExport({
      cameraId: clip.cameraId,
      startTs: clip.startTs,
      endTs: clip.endTs,
      format,
      label: `${investigation.name} — ${clip.name}`,
      createdBy: req.auth!.userId,
    });
    run('UPDATE investigation_clips SET export_id = ? WHERE id = ?', job.id, clip.id);
    queued.push(job.id);
  }
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'investigation.exported', target: investigation.id,
    detail: `${queued.length} clip(s)`, ip: req.ip ?? '',
  });
  res.status(202).json({ queued, clips: clipsFor(investigation.id) });
}));
