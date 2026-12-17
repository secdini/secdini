import { all, bool, get, run, transaction } from '../db/index.js';
import { newId } from '../util/ids.js';
import { DAY } from '../util/time.js';
import type { BoundingBox } from '../analytics/types.js';

export type ObjectClass = 'plate' | 'face';

export interface DetectionRecord {
  id: string;
  cameraId: string | null;
  cameraName?: string;
  trackId: string;
  class: ObjectClass;
  at: number;
  endedAt: number | null;
  confidence: number;
  text: string;
  rawText: string;
  bbox: BoundingBox;
  attributes: Record<string, unknown>;
  thumb: string | null;
  frames: number;
  eventId: string | null;
  expiresAt: number | null;
}

interface ObjectRow {
  id: string;
  camera_id: string | null;
  track_id: string;
  class: string;
  at: number;
  ended_at: number | null;
  confidence: number;
  text: string;
  raw_text: string;
  bbox: string;
  attributes: string;
  thumb: string | null;
  frames: number;
  event_id: string | null;
  expires_at: number | null;
  camera_name?: string | null;
}

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapObject(row: ObjectRow): DetectionRecord {
  return {
    id: row.id,
    cameraId: row.camera_id,
    cameraName: row.camera_name ?? undefined,
    trackId: row.track_id,
    class: row.class as ObjectClass,
    at: row.at,
    endedAt: row.ended_at,
    confidence: row.confidence,
    text: row.text,
    rawText: row.raw_text,
    bbox: parseJson<BoundingBox>(row.bbox, { x: 0, y: 0, w: 0, h: 0 }),
    attributes: parseJson<Record<string, unknown>>(row.attributes, {}),
    thumb: row.thumb,
    frames: row.frames,
    eventId: row.event_id,
    expiresAt: row.expires_at,
  };
}

const SELECT_OBJECT = `
  SELECT o.*, c.name AS camera_name
  FROM objects o LEFT JOIN cameras c ON c.id = o.camera_id`;

/* ------------------------------ detections ------------------------------- */

export function insertObject(input: {
  cameraId: string;
  trackId: string;
  class: ObjectClass;
  at: number;
  confidence: number;
  text?: string;
  rawText?: string;
  bbox: BoundingBox;
  attributes?: Record<string, unknown>;
  thumb?: string | null;
  endedAt?: number;
  frames?: number;
  retentionDays: number;
  embedding?: Float32Array | null;
}): DetectionRecord {
  const id = newId('obj');
  transaction(() => {
    run(
      `INSERT INTO objects (id, camera_id, track_id, class, at, ended_at, confidence, text, raw_text,
        bbox, attributes, thumb, frames, expires_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      input.cameraId,
      input.trackId,
      input.class,
      input.at,
      input.endedAt ?? input.at,
      input.confidence,
      input.text ?? '',
      input.rawText ?? '',
      JSON.stringify(input.bbox),
      JSON.stringify(input.attributes ?? {}),
      input.thumb ?? null,
      input.frames ?? 1,
      input.at + input.retentionDays * DAY,
    );
    if (input.embedding) {
      run(
        'INSERT INTO object_templates (object_id, vector, dims) VALUES (?,?,?)',
        id,
        toBlob(input.embedding),
        input.embedding.length,
      );
    }
  });
  return getObject(id)!;
}

/**
 * A recent record of the same reading on the same camera.
 *
 * One vehicle passing a camera is one event, but the reader does not see its
 * plate in every frame — a wiper, a reflection or the edge of the view breaks
 * the run, and the track closes early. Merging identical readings inside a
 * short window keeps the detection list to one row per pass rather than one
 * per unbroken run of luck.
 */
export function findRecentReading(
  cameraId: string,
  objectClass: ObjectClass,
  text: string,
  since: number,
): DetectionRecord | undefined {
  if (!text) return undefined;
  const row = get<ObjectRow>(
    `${SELECT_OBJECT} WHERE o.camera_id = ? AND o.class = ? AND o.text = ? AND o.ended_at >= ?
     ORDER BY o.ended_at DESC LIMIT 1`,
    cameraId, objectClass, text, since,
  );
  return row ? mapObject(row) : undefined;
}

/**
 * A recent record whose reading contains this one, or is contained by it.
 *
 * A plate leaving the frame gives a few frames of half a plate. Those readings
 * are not wrong, they are incomplete, and left alone each becomes a record of a
 * vehicle that never existed.
 */
export function findOverlappingReading(
  cameraId: string,
  text: string,
  since: number,
): DetectionRecord | undefined {
  if (text.length < 3) return undefined;
  const recent = all<ObjectRow>(
    `${SELECT_OBJECT} WHERE o.camera_id = ? AND o.class = 'plate' AND o.ended_at >= ?
     ORDER BY o.ended_at DESC LIMIT 12`,
    cameraId, since,
  ).map(mapObject);

  return recent.find((candidate) => (
    candidate.text.length >= 3
    && (candidate.text.includes(text) || text.includes(candidate.text))
  ));
}

/** Fold a repeat sighting into the record that is already open for it. */
export function mergeReading(id: string, input: {
  endedAt: number;
  frames: number;
  confidence: number;
}): void {
  run(
    `UPDATE objects SET ended_at = MAX(ended_at, ?), frames = frames + ?, confidence = MAX(confidence, ?)
     WHERE id = ?`,
    input.endedAt, input.frames, input.confidence, id,
  );
}

export function attachEvent(objectId: string, eventId: string): void {
  run('UPDATE objects SET event_id = ? WHERE id = ?', eventId, objectId);
}

export function getObject(id: string): DetectionRecord | undefined {
  const row = get<ObjectRow>(`${SELECT_OBJECT} WHERE o.id = ?`, id);
  return row ? mapObject(row) : undefined;
}

export function getTemplate(objectId: string): Float32Array | null {
  const row = get<{ vector: Uint8Array; dims: number }>(
    'SELECT vector, dims FROM object_templates WHERE object_id = ?', objectId,
  );
  return row ? fromBlob(row.vector, row.dims) : null;
}

export interface ObjectQuery {
  classes?: ObjectClass[];
  cameraIds?: string[] | null;
  from?: number;
  to?: number;
  text?: string;
  minConfidence?: number;
  limit?: number;
  offset?: number;
}

export function listObjects(query: ObjectQuery): { objects: DetectionRecord[]; total: number } {
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (query.classes?.length) {
    where.push(`o.class IN (${query.classes.map(() => '?').join(',')})`);
    params.push(...query.classes);
  }
  if (query.cameraIds) {
    if (query.cameraIds.length === 0) return { objects: [], total: 0 };
    where.push(`o.camera_id IN (${query.cameraIds.map(() => '?').join(',')})`);
    params.push(...query.cameraIds);
  }
  if (query.from !== undefined) { where.push('o.at >= ?'); params.push(query.from); }
  if (query.to !== undefined) { where.push('o.at <= ?'); params.push(query.to); }
  if (query.minConfidence !== undefined) { where.push('o.confidence >= ?'); params.push(query.minConfidence); }
  if (query.text) {
    // Plate searches are partial by nature: half a plate is often all a
    // witness gives you.
    where.push('o.text LIKE ?');
    params.push(`%${query.text.toUpperCase().replace(/[^A-Z0-9]/g, '')}%`);
  }

  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = get<{ n: number }>(`SELECT COUNT(*) AS n FROM objects o ${clause}`, ...params)?.n ?? 0;
  const rows = all<ObjectRow>(
    `${SELECT_OBJECT} ${clause} ORDER BY o.at DESC LIMIT ? OFFSET ?`,
    ...params,
    query.limit ?? 100,
    query.offset ?? 0,
  );
  return { objects: rows.map(mapObject), total };
}

/** Detections in a window, for drawing analytics marks on the timeline. */
export function objectsInRange(cameraId: string, from: number, to: number, limit = 500): DetectionRecord[] {
  return all<ObjectRow>(
    `${SELECT_OBJECT} WHERE o.camera_id = ? AND o.at >= ? AND o.at <= ? ORDER BY o.at LIMIT ?`,
    cameraId, from, to, limit,
  ).map(mapObject);
}

/* ------------------------------ watchlists ------------------------------- */

export interface Watchlist {
  id: string;
  name: string;
  kind: ObjectClass;
  purpose: string;
  severity: string;
  threshold: number;
  enabled: boolean;
  entryCount?: number;
  createdAt: number;
}

interface WatchlistRow {
  id: string;
  name: string;
  kind: string;
  purpose: string;
  severity: string;
  threshold: number;
  enabled: number;
  created_at: number;
}

const mapWatchlist = (row: WatchlistRow, entryCount?: number): Watchlist => ({
  id: row.id,
  name: row.name,
  kind: row.kind as ObjectClass,
  purpose: row.purpose,
  severity: row.severity,
  threshold: row.threshold,
  enabled: row.enabled === 1,
  ...(entryCount === undefined ? {} : { entryCount }),
  createdAt: row.created_at,
});

export function listWatchlists(): Watchlist[] {
  const counts = new Map<string, number>();
  for (const row of all<{ watchlist_id: string; n: number }>(
    'SELECT watchlist_id, COUNT(*) AS n FROM watchlist_entries GROUP BY watchlist_id',
  )) counts.set(row.watchlist_id, row.n);
  return all<WatchlistRow>('SELECT * FROM watchlists ORDER BY name COLLATE NOCASE')
    .map((row) => mapWatchlist(row, counts.get(row.id) ?? 0));
}

export function getWatchlist(id: string): Watchlist | undefined {
  const row = get<WatchlistRow>('SELECT * FROM watchlists WHERE id = ?', id);
  return row ? mapWatchlist(row) : undefined;
}

export function createWatchlist(input: {
  name: string;
  kind: ObjectClass;
  purpose: string;
  severity?: string;
  threshold?: number;
  createdBy: string | null;
}): Watchlist {
  const id = newId('wl');
  run(
    `INSERT INTO watchlists (id, name, kind, purpose, severity, threshold, enabled, created_by, created_at)
     VALUES (?,?,?,?,?,?,1,?,?)`,
    id, input.name, input.kind, input.purpose,
    input.severity ?? 'alarm',
    input.threshold ?? (input.kind === 'face' ? 0.5 : 1),
    input.createdBy, Date.now(),
  );
  return getWatchlist(id)!;
}

export function updateWatchlist(id: string, input: Partial<Omit<Watchlist, 'id' | 'createdAt'>>): Watchlist | undefined {
  const existing = getWatchlist(id);
  if (!existing) return undefined;
  run(
    'UPDATE watchlists SET name = ?, purpose = ?, severity = ?, threshold = ?, enabled = ? WHERE id = ?',
    input.name ?? existing.name,
    input.purpose ?? existing.purpose,
    input.severity ?? existing.severity,
    input.threshold ?? existing.threshold,
    bool(input.enabled ?? existing.enabled),
    id,
  );
  return getWatchlist(id);
}

export function deleteWatchlist(id: string): boolean {
  return run('DELETE FROM watchlists WHERE id = ?', id).changes > 0;
}

export interface WatchlistEntry {
  id: string;
  watchlistId: string;
  label: string;
  plate: string;
  hasTemplate: boolean;
  notes: string;
  authority: string;
  expiresAt: number;
  createdAt: number;
}

interface EntryRow {
  id: string;
  watchlist_id: string;
  label: string;
  plate: string;
  vector: Uint8Array | null;
  dims: number;
  notes: string;
  authority: string;
  expires_at: number;
  created_at: number;
}

const mapEntry = (row: EntryRow): WatchlistEntry => ({
  id: row.id,
  watchlistId: row.watchlist_id,
  label: row.label,
  plate: row.plate,
  hasTemplate: row.dims > 0,
  notes: row.notes,
  authority: row.authority,
  expiresAt: row.expires_at,
  createdAt: row.created_at,
});

export function listEntries(watchlistId: string): WatchlistEntry[] {
  return all<EntryRow>(
    'SELECT * FROM watchlist_entries WHERE watchlist_id = ? ORDER BY label COLLATE NOCASE',
    watchlistId,
  ).map(mapEntry);
}

export function getEntry(id: string): WatchlistEntry | undefined {
  const row = get<EntryRow>('SELECT * FROM watchlist_entries WHERE id = ?', id);
  return row ? mapEntry(row) : undefined;
}

export function createEntry(input: {
  watchlistId: string;
  label: string;
  plate?: string;
  embedding?: Float32Array | null;
  notes?: string;
  authority: string;
  expiresAt: number;
  createdBy: string | null;
}): WatchlistEntry {
  const id = newId('wle');
  run(
    `INSERT INTO watchlist_entries (id, watchlist_id, label, plate, vector, dims, notes, authority,
      expires_at, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    input.watchlistId,
    input.label,
    normalisePlate(input.plate ?? ''),
    input.embedding ? toBlob(input.embedding) : null,
    input.embedding ? input.embedding.length : 0,
    input.notes ?? '',
    input.authority,
    input.expiresAt,
    input.createdBy,
    Date.now(),
  );
  return getEntry(id)!;
}

export function deleteEntry(id: string): boolean {
  return run('DELETE FROM watchlist_entries WHERE id = ?', id).changes > 0;
}

/* -------------------------------- matching -------------------------------- */

export function normalisePlate(text: string): string {
  return text.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export interface Match {
  entryId: string;
  watchlistId: string;
  label: string;
  score: number;
  severity: string;
}

/** Plate matching is exact on the normalised string — no fuzzy identification. */
export function matchPlate(plate: string): Match[] {
  const normalised = normalisePlate(plate);
  if (normalised.length < 2) return [];
  return all<EntryRow & { severity: string; enabled: number }>(
    `SELECT e.*, w.severity, w.enabled FROM watchlist_entries e
     JOIN watchlists w ON w.id = e.watchlist_id
     WHERE w.kind = 'plate' AND w.enabled = 1 AND e.plate = ? AND e.expires_at > ?`,
    normalised, Date.now(),
  ).map((row) => ({
    entryId: row.id,
    watchlistId: row.watchlist_id,
    label: row.label,
    score: 1,
    severity: row.severity,
  }));
}

/**
 * Face matching returns candidates ordered by distance. Nothing here decides
 * that a person *is* somebody: the caller records a candidate hit and a human
 * confirms or rejects it.
 */
export function matchFace(embedding: Float32Array): Match[] {
  const rows = all<EntryRow & { severity: string; threshold: number }>(
    `SELECT e.*, w.severity, w.threshold FROM watchlist_entries e
     JOIN watchlists w ON w.id = e.watchlist_id
     WHERE w.kind = 'face' AND w.enabled = 1 AND e.dims > 0 AND e.expires_at > ?`,
    Date.now(),
  );

  const matches: Match[] = [];
  for (const row of rows) {
    if (!row.vector || row.dims !== embedding.length) continue;
    const distance = euclidean(embedding, fromBlob(row.vector, row.dims));
    if (distance > row.threshold) continue;
    matches.push({
      entryId: row.id,
      watchlistId: row.watchlist_id,
      label: row.label,
      // Reported as a similarity, but it is only ever a distance in disguise.
      score: Math.max(0, 1 - distance / Math.max(row.threshold, 0.01)),
      severity: row.severity,
    });
  }
  return matches.sort((a, b) => b.score - a.score);
}

export function euclidean(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    const delta = a[i]! - b[i]!;
    sum += delta * delta;
  }
  return Math.sqrt(sum);
}

/* ---------------------------------- hits ---------------------------------- */

export interface WatchlistHit {
  id: string;
  watchlistId: string | null;
  watchlistName?: string;
  entryId: string | null;
  label?: string;
  objectId: string | null;
  cameraId: string | null;
  cameraName?: string;
  at: number;
  score: number;
  status: 'candidate' | 'confirmed' | 'rejected';
  reviewedBy: string | null;
  reviewedByName?: string | null;
  reviewedAt: number | null;
  thumb?: string | null;
  text?: string;
}

const SELECT_HIT = `
  SELECT h.*, w.name AS watchlist_name, e.label AS label, c.name AS camera_name,
         u.display_name AS reviewer, o.thumb AS thumb, o.text AS text
  FROM watchlist_hits h
  LEFT JOIN watchlists w ON w.id = h.watchlist_id
  LEFT JOIN watchlist_entries e ON e.id = h.entry_id
  LEFT JOIN cameras c ON c.id = h.camera_id
  LEFT JOIN users u ON u.id = h.reviewed_by
  LEFT JOIN objects o ON o.id = h.object_id`;

interface HitRow {
  id: string;
  watchlist_id: string | null;
  entry_id: string | null;
  object_id: string | null;
  camera_id: string | null;
  at: number;
  score: number;
  status: string;
  reviewed_by: string | null;
  reviewed_at: number | null;
  event_id: string | null;
  watchlist_name?: string | null;
  label?: string | null;
  camera_name?: string | null;
  reviewer?: string | null;
  thumb?: string | null;
  text?: string | null;
}

const mapHit = (row: HitRow): WatchlistHit => ({
  id: row.id,
  watchlistId: row.watchlist_id,
  watchlistName: row.watchlist_name ?? undefined,
  entryId: row.entry_id,
  label: row.label ?? undefined,
  objectId: row.object_id,
  cameraId: row.camera_id,
  cameraName: row.camera_name ?? undefined,
  at: row.at,
  score: row.score,
  status: row.status as WatchlistHit['status'],
  reviewedBy: row.reviewed_by,
  reviewedByName: row.reviewer ?? null,
  reviewedAt: row.reviewed_at,
  thumb: row.thumb ?? null,
  text: row.text ?? '',
});

export function recordHit(input: {
  watchlistId: string;
  entryId: string;
  objectId: string;
  cameraId: string;
  at: number;
  score: number;
  eventId?: string | null;
}): WatchlistHit {
  const id = newId('hit');
  run(
    `INSERT INTO watchlist_hits (id, watchlist_id, entry_id, object_id, camera_id, at, score, status, event_id)
     VALUES (?,?,?,?,?,?,?,'candidate',?)`,
    id, input.watchlistId, input.entryId, input.objectId, input.cameraId,
    input.at, input.score, input.eventId ?? null,
  );
  return getHit(id)!;
}

export function listHits(query: { status?: string; limit?: number; from?: number; to?: number }): WatchlistHit[] {
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (query.status) { where.push('h.status = ?'); params.push(query.status); }
  if (query.from !== undefined) { where.push('h.at >= ?'); params.push(query.from); }
  if (query.to !== undefined) { where.push('h.at <= ?'); params.push(query.to); }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return all<HitRow>(`${SELECT_HIT} ${clause} ORDER BY h.at DESC LIMIT ?`, ...params, query.limit ?? 100)
    .map(mapHit);
}

export function getHit(id: string): WatchlistHit | undefined {
  const row = get<HitRow>(`${SELECT_HIT} WHERE h.id = ?`, id);
  return row ? mapHit(row) : undefined;
}

export function reviewHit(id: string, status: 'confirmed' | 'rejected', userId: string): WatchlistHit | undefined {
  run(
    'UPDATE watchlist_hits SET status = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?',
    status, userId, Date.now(), id,
  );
  return getHit(id);
}

/* -------------------------------- retention ------------------------------- */

/** Detections past their expiry, and every template that belonged to them. */
export function purgeExpiredObjects(now = Date.now()): { objects: number; entries: number } {
  const objects = run('DELETE FROM objects WHERE expires_at IS NOT NULL AND expires_at < ?', now).changes;
  const entries = run('DELETE FROM watchlist_entries WHERE expires_at < ?', now).changes;
  // Templates cascade with their object, but sweep any that were orphaned by a
  // crash between the two writes.
  run('DELETE FROM object_templates WHERE object_id NOT IN (SELECT id FROM objects)');
  return { objects, entries };
}

export function expiringEntries(withinMs: number): WatchlistEntry[] {
  return all<EntryRow>(
    'SELECT * FROM watchlist_entries WHERE expires_at < ? ORDER BY expires_at',
    Date.now() + withinMs,
  ).map(mapEntry);
}

function toBlob(vector: Float32Array): Uint8Array {
  return new Uint8Array(vector.buffer.slice(vector.byteOffset, vector.byteOffset + vector.byteLength));
}

function fromBlob(blob: Uint8Array, dims: number): Float32Array {
  const copy = new Uint8Array(blob);
  return new Float32Array(copy.buffer, copy.byteOffset, dims);
}
