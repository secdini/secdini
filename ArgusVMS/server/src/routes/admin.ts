import os from 'node:os';
import { Router } from 'express';
import { z } from 'zod';
import { handle, requireAuth, requirePermission } from '../auth/middleware.js';
import { passwordProblem } from '../auth/password.js';
import { PERMISSIONS } from '../auth/permissions.js';
import { all, get, run } from '../db/index.js';
import { listCameras } from '../domain/cameras.js';
import { storageStats } from '../domain/segments.js';
import type { Layout, LayoutCell } from '../domain/types.js';
import {
  createRole, createUser, deleteRole, deleteUser, getRole, getUser, listAudit,
  listRoles, listUsers, recordAudit, updateRole, updateUser,
} from '../domain/users.js';
import { listRules, saveRules, type AlarmRule } from '../events/rules.js';
import { streamManager } from '../media/manager.js';
import { config } from '../config.js';
import { newId } from '../util/ids.js';
import { badRequest, conflict, forbidden, notFound } from '../util/errors.js';

/* --------------------------------- users --------------------------------- */

export const userRouter = Router();
userRouter.use(requireAuth);

userRouter.get('/', requirePermission('users.manage'), handle(async (_req, res) => {
  res.json(listUsers());
}));

const userSchema = z.object({
  username: z.string().min(2).max(60).regex(/^[A-Za-z0-9._-]+$/, 'Letters, numbers, dot, dash and underscore only.'),
  displayName: z.string().min(1).max(120).optional(),
  email: z.string().email().or(z.literal('')).optional(),
  password: z.string().min(1),
  roleId: z.string().min(1),
  mustChange: z.boolean().optional(),
});

userRouter.post('/', requirePermission('users.manage'), handle(async (req, res) => {
  const parsed = userSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid user', parsed.error.flatten());
  const problem = passwordProblem(parsed.data.password);
  if (problem) throw badRequest(problem);
  if (!getRole(parsed.data.roleId)) throw badRequest('That role does not exist.');
  if (get('SELECT id FROM users WHERE username = ?', parsed.data.username)) {
    throw conflict('That username is already taken.');
  }

  const user = createUser(parsed.data);
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'user.created', target: user.id, detail: user.username, ip: req.ip ?? '',
  });
  res.status(201).json(user);
}));

userRouter.patch('/:id', requirePermission('users.manage'), handle(async (req, res) => {
  const target = getUser(req.params.id!);
  if (!target) throw notFound('No such user.');
  const parsed = z.object({
    displayName: z.string().min(1).max(120).optional(),
    email: z.string().email().or(z.literal('')).optional(),
    roleId: z.string().optional(),
    disabled: z.boolean().optional(),
    password: z.string().optional(),
  }).safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid user', parsed.error.flatten());

  if (parsed.data.password) {
    const problem = passwordProblem(parsed.data.password);
    if (problem) throw badRequest(problem);
  }
  if (parsed.data.roleId && !getRole(parsed.data.roleId)) throw badRequest('That role does not exist.');
  // Locking yourself out of your own session is never what you meant.
  if (parsed.data.disabled && target.id === req.auth!.userId) {
    throw badRequest('You cannot disable your own account.');
  }

  const user = updateUser(target.id, parsed.data);
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'user.updated', target: target.id, detail: Object.keys(parsed.data).join(','), ip: req.ip ?? '',
  });
  res.json(user);
}));

userRouter.delete('/:id', requirePermission('users.manage'), handle(async (req, res) => {
  if (req.params.id === req.auth!.userId) throw badRequest('You cannot delete your own account.');
  const target = getUser(req.params.id!);
  if (!target) throw notFound('No such user.');
  const admins = listUsers().filter((user) => user.roleName === 'Administrator' && !user.disabled);
  if (target.roleName === 'Administrator' && admins.length <= 1) {
    throw badRequest('That is the last administrator; promote somebody else first.');
  }
  deleteUser(target.id);
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'user.deleted', target: target.id, detail: target.username, ip: req.ip ?? '',
  });
  res.json({ ok: true });
}));

/* --------------------------------- roles --------------------------------- */

export const roleRouter = Router();
roleRouter.use(requireAuth);

roleRouter.get('/', requirePermission('roles.manage'), handle(async (_req, res) => {
  res.json(listRoles());
}));

const roleSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(400).default(''),
  permissions: z.array(z.string()).default([]),
  tagScope: z.array(z.string()).default([]),
});

function rejectUnknownPermissions(permissions: string[]): void {
  const known = new Set<string>([...PERMISSIONS, '*']);
  const unknown = permissions.filter((permission) => !known.has(permission));
  if (unknown.length > 0) throw badRequest(`Unknown permission(s): ${unknown.join(', ')}`);
}

roleRouter.post('/', requirePermission('roles.manage'), handle(async (req, res) => {
  const parsed = roleSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid role', parsed.error.flatten());
  rejectUnknownPermissions(parsed.data.permissions);
  // Only somebody who already holds everything can mint another such role.
  if (parsed.data.permissions.includes('*') && !req.auth!.permissions.includes('*')) {
    throw forbidden('Only an administrator can grant full access.');
  }
  const role = createRole(parsed.data);
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'role.created', target: role.id, detail: role.name, ip: req.ip ?? '',
  });
  res.status(201).json(role);
}));

roleRouter.patch('/:id', requirePermission('roles.manage'), handle(async (req, res) => {
  const existing = getRole(req.params.id!);
  if (!existing) throw notFound('No such role.');
  if (existing.builtin) throw badRequest('Built-in roles cannot be edited. Copy it instead.');

  const parsed = roleSchema.partial().safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid role', parsed.error.flatten());
  if (parsed.data.permissions) {
    rejectUnknownPermissions(parsed.data.permissions);
    if (parsed.data.permissions.includes('*') && !req.auth!.permissions.includes('*')) {
      throw forbidden('Only an administrator can grant full access.');
    }
  }
  const role = updateRole(existing.id, parsed.data);
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'role.updated', target: existing.id, detail: existing.name, ip: req.ip ?? '',
  });
  res.json(role);
}));

roleRouter.delete('/:id', requirePermission('roles.manage'), handle(async (req, res) => {
  const existing = getRole(req.params.id!);
  if (!existing) throw notFound('No such role.');
  if (existing.builtin) throw badRequest('Built-in roles cannot be deleted.');
  if ((existing.userCount ?? 0) > 0 || listUsers().some((user) => user.roleId === existing.id)) {
    throw conflict('That role still has users assigned.');
  }
  deleteRole(existing.id);
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'role.deleted', target: existing.id, detail: existing.name, ip: req.ip ?? '',
  });
  res.json({ ok: true });
}));

/* -------------------------------- layouts -------------------------------- */

export const layoutRouter = Router();
layoutRouter.use(requireAuth);

interface LayoutRow {
  id: string;
  name: string;
  template: string;
  cells: string;
  owner_id: string | null;
  shared: number;
  created_at: number;
  updated_at: number;
}

function mapLayout(row: LayoutRow): Layout {
  let cells: LayoutCell[] = [];
  try { cells = JSON.parse(row.cells) as LayoutCell[]; } catch { cells = []; }
  return {
    id: row.id,
    name: row.name,
    template: row.template,
    cells,
    ownerId: row.owner_id,
    shared: row.shared === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

layoutRouter.get('/', handle(async (req, res) => {
  res.json(all<LayoutRow>(
    'SELECT * FROM layouts WHERE owner_id = ? OR shared = 1 ORDER BY name COLLATE NOCASE',
    req.auth!.userId,
  ).map(mapLayout));
}));

const layoutSchema = z.object({
  name: z.string().min(1).max(120),
  template: z.string().min(1).max(24),
  cells: z.array(z.object({ index: z.number().int().min(0), cameraId: z.string().nullable() })),
  shared: z.boolean().default(false),
});

layoutRouter.post('/', handle(async (req, res) => {
  const parsed = layoutSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid layout', parsed.error.flatten());
  if (parsed.data.shared && !req.auth!.permissions.some((p) => p === '*' || p === 'layouts.share')) {
    throw forbidden('Your role cannot publish shared layouts.');
  }
  const id = newId('lay');
  const now = Date.now();
  run(
    'INSERT INTO layouts (id, name, template, cells, owner_id, shared, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)',
    id, parsed.data.name, parsed.data.template, JSON.stringify(parsed.data.cells),
    req.auth!.userId, parsed.data.shared ? 1 : 0, now, now,
  );
  res.status(201).json(mapLayout(get<LayoutRow>('SELECT * FROM layouts WHERE id = ?', id)!));
}));

layoutRouter.patch('/:id', handle(async (req, res) => {
  const row = get<LayoutRow>('SELECT * FROM layouts WHERE id = ?', req.params.id!);
  if (!row) throw notFound('No such layout.');
  if (row.owner_id !== req.auth!.userId && !req.auth!.permissions.includes('*')) {
    throw forbidden('That layout belongs to somebody else.');
  }
  const parsed = layoutSchema.partial().safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid layout', parsed.error.flatten());
  run(
    'UPDATE layouts SET name = ?, template = ?, cells = ?, shared = ?, updated_at = ? WHERE id = ?',
    parsed.data.name ?? row.name,
    parsed.data.template ?? row.template,
    parsed.data.cells ? JSON.stringify(parsed.data.cells) : row.cells,
    parsed.data.shared === undefined ? row.shared : (parsed.data.shared ? 1 : 0),
    Date.now(),
    row.id,
  );
  res.json(mapLayout(get<LayoutRow>('SELECT * FROM layouts WHERE id = ?', row.id)!));
}));

layoutRouter.delete('/:id', handle(async (req, res) => {
  const row = get<LayoutRow>('SELECT * FROM layouts WHERE id = ?', req.params.id!);
  if (!row) throw notFound('No such layout.');
  if (row.owner_id !== req.auth!.userId && !req.auth!.permissions.includes('*')) {
    throw forbidden('That layout belongs to somebody else.');
  }
  run('DELETE FROM layouts WHERE id = ?', row.id);
  res.json({ ok: true });
}));

/* --------------------------------- system -------------------------------- */

export const systemRouter = Router();
systemRouter.use(requireAuth);

const bootedAt = Date.now();

systemRouter.get('/health', handle(async (_req, res) => {
  const cameras = listCameras();
  const stats = storageStats();
  const quotaBytes = config.storageQuotaGb * 1024 ** 3;
  const load = os.loadavg();

  res.json({
    server: {
      startedAt: bootedAt,
      uptimeMs: Date.now() - bootedAt,
      version: '1.0.0',
      node: process.version,
      hostname: os.hostname(),
      loadAverage: { one: load[0] ?? 0, five: load[1] ?? 0, fifteen: load[2] ?? 0 },
      cpus: os.cpus().length,
      memory: { totalBytes: os.totalmem(), freeBytes: os.freemem(), rssBytes: process.memoryUsage().rss },
    },
    cameras: {
      total: cameras.length,
      streaming: cameras.filter((camera) => camera.state === 'streaming').length,
      offline: cameras.filter((camera) => camera.state === 'offline' || camera.state === 'error').length,
      disabled: cameras.filter((camera) => !camera.enabled).length,
      pipelines: streamManager.runningCount,
    },
    storage: {
      usedBytes: stats.totalBytes,
      quotaBytes,
      usedFraction: quotaBytes > 0 ? stats.totalBytes / quotaBytes : 0,
      segmentCount: stats.segmentCount,
      perCamera: stats.perCamera,
      retentionSweepSeconds: config.retentionSweepSeconds,
    },
  });
}));

systemRouter.get('/rules', requirePermission('system.manage'), handle(async (_req, res) => {
  res.json(listRules());
}));

const ruleSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  enabled: z.boolean(),
  eventTypes: z.array(z.string()),
  cameraIds: z.array(z.string()),
  minSeverity: z.enum(['info', 'warning', 'alarm', 'critical']),
  actions: z.array(z.enum(['notify', 'bookmark'])),
});

systemRouter.put('/rules', requirePermission('system.manage'), handle(async (req, res) => {
  const parsed = z.array(ruleSchema).safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid rules', parsed.error.flatten());
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'rules.updated', detail: `${parsed.data.length} rule(s)`, ip: req.ip ?? '',
  });
  res.json(saveRules(parsed.data as AlarmRule[]));
}));

systemRouter.get('/audit', requirePermission('audit.view'), handle(async (req, res) => {
  const limit = Math.min(500, Math.max(1, Number(req.query.limit ?? 200)));
  const before = req.query.before ? Number(req.query.before) : undefined;
  res.json(listAudit(limit, before));
}));
