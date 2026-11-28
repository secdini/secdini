import { all, bool, get, run } from '../db/index.js';
import { newId } from '../util/ids.js';
import type { Bookmark, EventSeverity, VmsEvent } from './types.js';

interface EventRow {
  id: string;
  camera_id: string | null;
  type: string;
  severity: string;
  started_at: number;
  ended_at: number | null;
  message: string;
  meta: string;
  thumb: string | null;
  ack_by: string | null;
  ack_at: number | null;
  camera_name?: string | null;
  ack_name?: string | null;
}

function mapEvent(row: EventRow): VmsEvent {
  let meta: Record<string, unknown> = {};
  try { meta = JSON.parse(row.meta) as Record<string, unknown>; } catch { meta = {}; }
  return {
    id: row.id,
    cameraId: row.camera_id,
    cameraName: row.camera_name ?? undefined,
    type: row.type,
    severity: row.severity as EventSeverity,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    message: row.message,
    meta,
    thumb: row.thumb,
    ackBy: row.ack_by,
    ackByName: row.ack_name ?? null,
    ackAt: row.ack_at,
  };
}

const SELECT_EVENT = `
  SELECT e.*, c.name AS camera_name, u.display_name AS ack_name
  FROM events e
  LEFT JOIN cameras c ON c.id = e.camera_id
  LEFT JOIN users u ON u.id = e.ack_by`;

export function createEvent(input: {
  cameraId?: string | null;
  type: string;
  severity?: EventSeverity;
  startedAt?: number;
  endedAt?: number | null;
  message?: string;
  meta?: Record<string, unknown>;
  thumb?: string | null;
}): VmsEvent {
  const id = newId('evt');
  run(
    `INSERT INTO events (id, camera_id, type, severity, started_at, ended_at, message, meta, thumb)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    id,
    input.cameraId ?? null,
    input.type,
    input.severity ?? 'info',
    input.startedAt ?? Date.now(),
    input.endedAt ?? null,
    input.message ?? '',
    JSON.stringify(input.meta ?? {}),
    input.thumb ?? null,
  );
  return getEvent(id)!;
}

export function getEvent(id: string): VmsEvent | undefined {
  const row = get<EventRow>(`${SELECT_EVENT} WHERE e.id = ?`, id);
  return row ? mapEvent(row) : undefined;
}

export function closeEvent(id: string, endedAt: number, meta?: Record<string, unknown>): VmsEvent | undefined {
  if (meta) {
    run('UPDATE events SET ended_at = ?, meta = ? WHERE id = ?', endedAt, JSON.stringify(meta), id);
  } else {
    run('UPDATE events SET ended_at = ? WHERE id = ?', endedAt, id);
  }
  return getEvent(id);
}

export interface EventQuery {
  cameraIds?: string[] | null;
  types?: string[];
  severities?: string[];
  from?: number;
  to?: number;
  unacknowledgedOnly?: boolean;
  search?: string;
  limit?: number;
  offset?: number;
}

export function listEvents(query: EventQuery): { events: VmsEvent[]; total: number } {
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (query.cameraIds) {
    if (query.cameraIds.length === 0) return { events: [], total: 0 };
    where.push(`e.camera_id IN (${query.cameraIds.map(() => '?').join(',')})`);
    params.push(...query.cameraIds);
  }
  if (query.types?.length) {
    where.push(`e.type IN (${query.types.map(() => '?').join(',')})`);
    params.push(...query.types);
  }
  if (query.severities?.length) {
    where.push(`e.severity IN (${query.severities.map(() => '?').join(',')})`);
    params.push(...query.severities);
  }
  if (query.from !== undefined) { where.push('e.started_at >= ?'); params.push(query.from); }
  if (query.to !== undefined) { where.push('e.started_at <= ?'); params.push(query.to); }
  if (query.unacknowledgedOnly) where.push('e.ack_at IS NULL');
  if (query.search) {
    where.push('(e.message LIKE ? OR e.type LIKE ?)');
    params.push(`%${query.search}%`, `%${query.search}%`);
  }

  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM events e ${clause}`,
    ...params,
  )?.n ?? 0;
  const rows = all<EventRow>(
    `${SELECT_EVENT} ${clause} ORDER BY e.started_at DESC LIMIT ? OFFSET ?`,
    ...params,
    query.limit ?? 100,
    query.offset ?? 0,
  );
  return { events: rows.map(mapEvent), total };
}

export function acknowledgeEvent(id: string, userId: string): VmsEvent | undefined {
  run('UPDATE events SET ack_by = ?, ack_at = ? WHERE id = ? AND ack_at IS NULL', userId, Date.now(), id);
  return getEvent(id);
}

export function acknowledgeAll(userId: string, cameraIds: string[] | null): number {
  if (cameraIds && cameraIds.length === 0) return 0;
  const clause = cameraIds ? ` AND camera_id IN (${cameraIds.map(() => '?').join(',')})` : '';
  const params: Array<string | number> = [userId, Date.now()];
  if (cameraIds) params.push(...cameraIds);
  return run(`UPDATE events SET ack_by = ?, ack_at = ? WHERE ack_at IS NULL${clause}`, ...params).changes;
}

export function purgeEventsBefore(cutoff: number): number {
  return run('DELETE FROM events WHERE started_at < ?', cutoff).changes;
}

/* ------------------------------- bookmarks ------------------------------- */

interface BookmarkRow {
  id: string;
  camera_id: string;
  at_ts: number;
  duration_ms: number;
  name: string;
  description: string;
  locked: number;
  created_by: string | null;
  created_at: number;
  camera_name?: string | null;
  author?: string | null;
}

const SELECT_BOOKMARK = `
  SELECT b.*, c.name AS camera_name, u.display_name AS author
  FROM bookmarks b
  LEFT JOIN cameras c ON c.id = b.camera_id
  LEFT JOIN users u ON u.id = b.created_by`;

function mapBookmark(row: BookmarkRow): Bookmark {
  return {
    id: row.id,
    cameraId: row.camera_id,
    cameraName: row.camera_name ?? undefined,
    atTs: row.at_ts,
    durationMs: row.duration_ms,
    name: row.name,
    description: row.description,
    locked: row.locked === 1,
    createdBy: row.created_by,
    createdByName: row.author ?? null,
    createdAt: row.created_at,
  };
}

export function createBookmark(input: {
  cameraId: string;
  atTs: number;
  durationMs?: number;
  name: string;
  description?: string;
  locked?: boolean;
  createdBy: string | null;
}): Bookmark {
  const id = newId('bkm');
  run(
    `INSERT INTO bookmarks (id, camera_id, at_ts, duration_ms, name, description, locked, created_by, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    id,
    input.cameraId,
    input.atTs,
    input.durationMs ?? 30000,
    input.name,
    input.description ?? '',
    bool(input.locked ?? false),
    input.createdBy,
    Date.now(),
  );
  return getBookmark(id)!;
}

export function getBookmark(id: string): Bookmark | undefined {
  const row = get<BookmarkRow>(`${SELECT_BOOKMARK} WHERE b.id = ?`, id);
  return row ? mapBookmark(row) : undefined;
}

export function listBookmarks(query: {
  cameraIds?: string[] | null;
  from?: number;
  to?: number;
  search?: string;
  limit?: number;
}): Bookmark[] {
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (query.cameraIds) {
    if (query.cameraIds.length === 0) return [];
    where.push(`b.camera_id IN (${query.cameraIds.map(() => '?').join(',')})`);
    params.push(...query.cameraIds);
  }
  if (query.from !== undefined) { where.push('b.at_ts >= ?'); params.push(query.from); }
  if (query.to !== undefined) { where.push('b.at_ts <= ?'); params.push(query.to); }
  if (query.search) {
    where.push('(b.name LIKE ? OR b.description LIKE ?)');
    params.push(`%${query.search}%`, `%${query.search}%`);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return all<BookmarkRow>(
    `${SELECT_BOOKMARK} ${clause} ORDER BY b.at_ts DESC LIMIT ?`,
    ...params,
    query.limit ?? 200,
  ).map(mapBookmark);
}

export function updateBookmark(
  id: string,
  input: { name?: string; description?: string; durationMs?: number; locked?: boolean },
): Bookmark | undefined {
  const existing = getBookmark(id);
  if (!existing) return undefined;
  run(
    'UPDATE bookmarks SET name = ?, description = ?, duration_ms = ?, locked = ? WHERE id = ?',
    input.name ?? existing.name,
    input.description ?? existing.description,
    input.durationMs ?? existing.durationMs,
    bool(input.locked ?? existing.locked),
    id,
  );
  return getBookmark(id);
}

export function deleteBookmark(id: string): boolean {
  return run('DELETE FROM bookmarks WHERE id = ?', id).changes > 0;
}

/** Locked bookmarks pin their footage: retention must not delete underneath them. */
export function lockedWindows(cameraId: string): Array<{ start: number; end: number }> {
  return all<{ at_ts: number; duration_ms: number }>(
    'SELECT at_ts, duration_ms FROM bookmarks WHERE camera_id = ? AND locked = 1',
    cameraId,
  ).map((row) => ({ start: row.at_ts, end: row.at_ts + row.duration_ms }));
}
