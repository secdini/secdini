import { all, bool, get, run } from '../db/index.js';
import { newId } from '../util/ids.js';
import type { LatLon } from '../util/geo.js';

export interface Gate {
  id: string;
  name: string;
  cameraId: string | null;
  cameraName?: string;
  latitude: number;
  longitude: number;
  tagWindowSeconds: number;
  enabled: boolean;
  createdAt: number;
}

interface GateRow {
  id: string;
  name: string;
  camera_id: string | null;
  latitude: number;
  longitude: number;
  tag_window_seconds: number;
  enabled: number;
  created_at: number;
  camera_name?: string | null;
}

const mapGate = (row: GateRow): Gate => ({
  id: row.id,
  name: row.name,
  cameraId: row.camera_id,
  cameraName: row.camera_name ?? undefined,
  latitude: row.latitude,
  longitude: row.longitude,
  tagWindowSeconds: row.tag_window_seconds,
  enabled: row.enabled === 1,
  createdAt: row.created_at,
});

const SELECT_GATE = `
  SELECT g.*, c.name AS camera_name
  FROM gates g LEFT JOIN cameras c ON c.id = g.camera_id`;

export function listGates(): Gate[] {
  return all<GateRow>(`${SELECT_GATE} ORDER BY g.name COLLATE NOCASE`).map(mapGate);
}

export function getGate(id: string): Gate | undefined {
  const row = get<GateRow>(`${SELECT_GATE} WHERE g.id = ?`, id);
  return row ? mapGate(row) : undefined;
}

export function gateForCamera(cameraId: string): Gate | undefined {
  const row = get<GateRow>(`${SELECT_GATE} WHERE g.camera_id = ? AND g.enabled = 1`, cameraId);
  return row ? mapGate(row) : undefined;
}

export function createGate(input: {
  name: string;
  cameraId?: string | null;
  latitude: number;
  longitude: number;
  tagWindowSeconds?: number;
}): Gate {
  const id = newId('gate');
  run(
    `INSERT INTO gates (id, name, camera_id, latitude, longitude, tag_window_seconds, enabled, created_at)
     VALUES (?,?,?,?,?,?,1,?)`,
    id, input.name, input.cameraId ?? null, input.latitude, input.longitude,
    input.tagWindowSeconds ?? 20, Date.now(),
  );
  return getGate(id)!;
}

export function updateGate(id: string, input: Partial<Omit<Gate, 'id' | 'createdAt'>>): Gate | undefined {
  const existing = getGate(id);
  if (!existing) return undefined;
  run(
    `UPDATE gates SET name = ?, camera_id = ?, latitude = ?, longitude = ?,
      tag_window_seconds = ?, enabled = ? WHERE id = ?`,
    input.name ?? existing.name,
    input.cameraId === undefined ? existing.cameraId : input.cameraId,
    input.latitude ?? existing.latitude,
    input.longitude ?? existing.longitude,
    input.tagWindowSeconds ?? existing.tagWindowSeconds,
    bool(input.enabled ?? existing.enabled),
    id,
  );
  return getGate(id);
}

export function deleteGate(id: string): boolean {
  return run('DELETE FROM gates WHERE id = ?', id).changes > 0;
}

/* ---------------------------------- tags ---------------------------------- */

export interface AccessTag {
  id: string;
  tagId: string;
  label: string;
  plate: string;
  active: boolean;
  expiresAt: number | null;
  createdAt: number;
  /** 'manual', or the id of the provider that owns this credential. */
  source: string;
  externalId: string;
  cardholder: string;
  syncedAt: number | null;
}

interface TagRow {
  id: string;
  tag_id: string;
  label: string;
  plate: string;
  active: number;
  expires_at: number | null;
  created_at: number;
  source: string;
  external_id: string;
  cardholder: string;
  synced_at: number | null;
}

const mapTag = (row: TagRow): AccessTag => ({
  id: row.id,
  tagId: row.tag_id,
  label: row.label,
  plate: row.plate,
  active: row.active === 1,
  expiresAt: row.expires_at,
  createdAt: row.created_at,
  source: row.source ?? 'manual',
  externalId: row.external_id ?? '',
  cardholder: row.cardholder ?? '',
  syncedAt: row.synced_at ?? null,
});

export function listTags(): AccessTag[] {
  return all<TagRow>('SELECT * FROM access_tags ORDER BY label COLLATE NOCASE').map(mapTag);
}

export function createTag(input: {
  tagId: string;
  label: string;
  plate?: string;
  expiresAt?: number | null;
}): AccessTag {
  const id = newId('tag');
  run(
    'INSERT INTO access_tags (id, tag_id, label, plate, active, expires_at, created_at) VALUES (?,?,?,?,1,?,?)',
    id, input.tagId, input.label, (input.plate ?? '').toUpperCase().replace(/[^A-Z0-9]/g, ''),
    input.expiresAt ?? null, Date.now(),
  );
  return mapTag(get<TagRow>('SELECT * FROM access_tags WHERE id = ?', id)!);
}

export function deleteTag(id: string): boolean {
  return run('DELETE FROM access_tags WHERE id = ?', id).changes > 0;
}

export function getTag(id: string): AccessTag | undefined {
  const row = get<TagRow>('SELECT * FROM access_tags WHERE id = ?', id);
  return row ? mapTag(row) : undefined;
}

export function getTagByTagId(tagId: string): AccessTag | undefined {
  const row = get<TagRow>('SELECT * FROM access_tags WHERE tag_id = ?', tagId);
  return row ? mapTag(row) : undefined;
}

/**
 * Bring the register into line with what a provider holds.
 *
 * Credentials the provider owns are inserted or updated; ones it no longer
 * lists are deactivated rather than deleted, so a badge that disappears from
 * the directory stops opening doors here without erasing the history of the
 * reads it made. Manually registered tags are never touched — an operator's own
 * entry is not the access system's to revoke.
 */
export function reconcileProviderCredentials(
  provider: string,
  credentials: Array<{
    tagId: string;
    externalId: string;
    label: string;
    cardholder: string;
    active: boolean;
    expiresAt: number | null;
    plate?: string;
  }>,
): { added: number; updated: number; deactivated: number } {
  const now = Date.now();
  const seen = new Set<string>();
  let added = 0;
  let updated = 0;

  for (const credential of credentials) {
    if (!credential.tagId) continue;
    seen.add(credential.tagId);

    const existing = get<TagRow>('SELECT * FROM access_tags WHERE tag_id = ?', credential.tagId);
    if (existing && existing.source !== provider && existing.source !== 'manual') continue;

    if (existing) {
      run(
        `UPDATE access_tags SET label = ?, plate = ?, active = ?, expires_at = ?, source = ?,
          external_id = ?, cardholder = ?, synced_at = ? WHERE id = ?`,
        credential.label,
        (credential.plate ?? existing.plate ?? '').toUpperCase().replace(/[^A-Z0-9]/g, ''),
        bool(credential.active),
        credential.expiresAt,
        provider,
        credential.externalId,
        credential.cardholder,
        now,
        existing.id,
      );
      updated += 1;
    } else {
      run(
        `INSERT INTO access_tags (id, tag_id, label, plate, active, expires_at, created_at,
          source, external_id, cardholder, synced_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        newId('tag'),
        credential.tagId,
        credential.label,
        (credential.plate ?? '').toUpperCase().replace(/[^A-Z0-9]/g, ''),
        bool(credential.active),
        credential.expiresAt,
        now,
        provider,
        credential.externalId,
        credential.cardholder,
        now,
      );
      added += 1;
    }
  }

  let deactivated = 0;
  for (const row of all<TagRow>('SELECT * FROM access_tags WHERE source = ? AND active = 1', provider)) {
    if (seen.has(row.tag_id)) continue;
    run('UPDATE access_tags SET active = 0, synced_at = ? WHERE id = ?', now, row.id);
    deactivated += 1;
  }

  return { added, updated, deactivated };
}

/** Why a presented tag was or was not accepted. */
export function assessTag(tagId: string, at = Date.now()): { valid: boolean; reason: string; tag?: AccessTag } {
  const row = get<TagRow>('SELECT * FROM access_tags WHERE tag_id = ?', tagId);
  if (!row) return { valid: false, reason: 'tag is not registered' };
  const tag = mapTag(row);
  if (!tag.active) return { valid: false, reason: 'tag has been deactivated', tag };
  if (tag.expiresAt !== null && tag.expiresAt < at) return { valid: false, reason: 'tag has expired', tag };
  return { valid: true, reason: 'accepted', tag };
}

/* -------------------------------- tag reads ------------------------------- */

export interface TagRead {
  id: string;
  gateId: string | null;
  tagId: string;
  at: number;
  valid: boolean;
  reason: string;
}

interface TagReadRow {
  id: string;
  gate_id: string | null;
  tag_id: string;
  at: number;
  valid: number;
  reason: string;
}

const mapRead = (row: TagReadRow): TagRead => ({
  id: row.id,
  gateId: row.gate_id,
  tagId: row.tag_id,
  at: row.at,
  valid: row.valid === 1,
  reason: row.reason,
});

export function recordTagRead(input: {
  gateId: string;
  tagId: string;
  at: number;
  valid: boolean;
  reason: string;
}): TagRead {
  const id = newId('trd');
  run(
    'INSERT INTO tag_reads (id, gate_id, tag_id, at, valid, reason) VALUES (?,?,?,?,?,?)',
    id, input.gateId, input.tagId, input.at, bool(input.valid), input.reason,
  );
  return mapRead(get<TagReadRow>('SELECT * FROM tag_reads WHERE id = ?', id)!);
}

/**
 * A valid tag presented at this gate close enough in time to count as the same
 * vehicle. The window is per gate because a barrier that lifts slowly needs a
 * wider one than a fast-read lane.
 */
export function validTagNear(gateId: string, at: number, windowSeconds: number): TagRead | undefined {
  const window = windowSeconds * 1000;
  const row = get<TagReadRow>(
    `SELECT * FROM tag_reads WHERE gate_id = ? AND valid = 1 AND at BETWEEN ? AND ?
     ORDER BY ABS(at - ?) LIMIT 1`,
    gateId, at - window, at + window, at,
  );
  return row ? mapRead(row) : undefined;
}

export function recentReads(gateId: string | null, limit = 100): TagRead[] {
  const rows = gateId
    ? all<TagReadRow>('SELECT * FROM tag_reads WHERE gate_id = ? ORDER BY at DESC LIMIT ?', gateId, limit)
    : all<TagReadRow>('SELECT * FROM tag_reads ORDER BY at DESC LIMIT ?', limit);
  return rows.map(mapRead);
}

export function gateLocation(gate: Gate): LatLon {
  return { latitude: gate.latitude, longitude: gate.longitude };
}
