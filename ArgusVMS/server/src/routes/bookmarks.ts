import { Router } from 'express';
import { z } from 'zod';
import {
  assertCameraAccess, handle, requireAuth, requirePermission, scopedCameraIds,
} from '../auth/middleware.js';
import { createBookmark, deleteBookmark, getBookmark, listBookmarks, updateBookmark } from '../domain/events.js';
import { recordAudit } from '../domain/users.js';
import { badRequest, forbidden, notFound } from '../util/errors.js';

export const bookmarkRouter = Router();

bookmarkRouter.use(requireAuth);

bookmarkRouter.get('/', requirePermission('bookmarks.view'), handle(async (req, res) => {
  const requested = typeof req.query.cameraIds === 'string' && req.query.cameraIds.length > 0
    ? req.query.cameraIds.split(',').map((id) => id.trim()).filter(Boolean)
    : null;
  const scope = scopedCameraIds(req);
  const cameraIds = requested && scope ? requested.filter((id) => scope.includes(id)) : requested ?? scope;

  res.json(listBookmarks({
    cameraIds,
    from: req.query.from ? Number(req.query.from) : undefined,
    to: req.query.to ? Number(req.query.to) : undefined,
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    limit: Math.min(500, Number(req.query.limit ?? 200)),
  }));
}));

const createSchema = z.object({
  cameraId: z.string().min(1),
  atTs: z.number().int(),
  durationMs: z.number().int().min(1000).max(3600_000).default(30_000),
  name: z.string().min(1).max(160),
  description: z.string().max(1000).default(''),
  locked: z.boolean().default(false),
});

bookmarkRouter.post('/', requirePermission('bookmarks.manage'), handle(async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid bookmark', parsed.error.flatten());
  assertCameraAccess(req, parsed.data.cameraId);

  const bookmark = createBookmark({ ...parsed.data, createdBy: req.auth!.userId });
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'bookmark.created', target: bookmark.id, detail: bookmark.name, ip: req.ip ?? '',
  });
  res.status(201).json(bookmark);
}));

bookmarkRouter.patch('/:id', requirePermission('bookmarks.manage'), handle(async (req, res) => {
  const existing = getBookmark(req.params.id!);
  if (!existing) throw notFound('No such bookmark.');
  assertCameraAccess(req, existing.cameraId);

  const parsed = createSchema.partial().pick({
    name: true, description: true, durationMs: true, locked: true,
  }).safeParse(req.body);
  if (!parsed.success) throw badRequest('Invalid bookmark', parsed.error.flatten());

  res.json(updateBookmark(existing.id, parsed.data));
}));

bookmarkRouter.delete('/:id', requirePermission('bookmarks.manage'), handle(async (req, res) => {
  const existing = getBookmark(req.params.id!);
  if (!existing) throw notFound('No such bookmark.');
  assertCameraAccess(req, existing.cameraId);
  // A locked bookmark is holding footage against retention; unlock it first.
  if (existing.locked && !req.auth!.permissions.includes('*')) {
    throw forbidden('That bookmark is locked. An administrator must unlock it first.');
  }
  deleteBookmark(existing.id);
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'bookmark.deleted', target: existing.id, detail: existing.name, ip: req.ip ?? '',
  });
  res.json({ ok: true });
}));
