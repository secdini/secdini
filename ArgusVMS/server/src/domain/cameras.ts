import { all, bool, get, run, transaction } from '../db/index.js';
import { newId } from '../util/ids.js';
import type { Camera, CameraAnalyticsConfig, CameraRow, CameraState, Tag } from './types.js';

function parseAnalytics(raw: string): CameraAnalyticsConfig {
  try {
    const parsed = JSON.parse(raw || '{}') as CameraAnalyticsConfig;
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

export function mapCamera(row: CameraRow, tags: string[]): Camera {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    location: row.location,
    sourceKind: row.source_kind as Camera['sourceKind'],
    sourceUrl: row.source_url,
    username: row.username,
    hasPassword: row.password.length > 0,
    transport: row.transport === 'udp' ? 'udp' : 'tcp',
    enabled: row.enabled === 1,
    recordingMode: row.recording_mode as Camera['recordingMode'],
    retentionDays: row.retention_days,
    transcode: row.transcode === 1,
    motionEnabled: row.motion_enabled === 1,
    motionSensitivity: row.motion_sensitivity,
    ptzKind: row.ptz_kind as Camera['ptzKind'],
    ptzUrl: row.ptz_url,
    state: row.state as CameraState,
    stateChangedAt: row.state_changed_at,
    lastError: row.last_error,
    latitude: row.latitude ?? 0,
    longitude: row.longitude ?? 0,
    analytics: parseAnalytics(row.analytics ?? '{}'),
    tags,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function tagsFor(cameraId: string): string[] {
  return all<{ tag_id: string }>('SELECT tag_id FROM camera_tags WHERE camera_id = ?', cameraId)
    .map((row) => row.tag_id);
}

export function listCameraRows(): CameraRow[] {
  return all<CameraRow>('SELECT * FROM cameras ORDER BY name COLLATE NOCASE');
}

export function listCameras(): Camera[] {
  const tagPairs = all<{ camera_id: string; tag_id: string }>('SELECT camera_id, tag_id FROM camera_tags');
  const byCamera = new Map<string, string[]>();
  for (const pair of tagPairs) {
    const bucket = byCamera.get(pair.camera_id);
    if (bucket) bucket.push(pair.tag_id);
    else byCamera.set(pair.camera_id, [pair.tag_id]);
  }
  return listCameraRows().map((row) => mapCamera(row, byCamera.get(row.id) ?? []));
}

export function getCameraRow(id: string): CameraRow | undefined {
  return get<CameraRow>('SELECT * FROM cameras WHERE id = ?', id);
}

export function getCamera(id: string): Camera | undefined {
  const row = getCameraRow(id);
  return row ? mapCamera(row, tagsFor(id)) : undefined;
}

export interface CameraInput {
  name: string;
  description?: string;
  location?: string;
  sourceKind?: Camera['sourceKind'];
  sourceUrl?: string;
  username?: string;
  password?: string | null;
  transport?: 'tcp' | 'udp';
  enabled?: boolean;
  recordingMode?: Camera['recordingMode'];
  retentionDays?: number;
  transcode?: boolean;
  motionEnabled?: boolean;
  motionSensitivity?: number;
  ptzKind?: Camera['ptzKind'];
  ptzUrl?: string;
  latitude?: number;
  longitude?: number;
  analytics?: CameraAnalyticsConfig;
  tags?: string[];
}

export function createCamera(input: CameraInput): Camera {
  const id = newId('cam');
  const now = Date.now();
  transaction(() => {
    run(
      `INSERT INTO cameras (id, name, description, location, source_kind, source_url, username, password,
        transport, enabled, recording_mode, retention_days, transcode, motion_enabled, motion_sensitivity,
        ptz_kind, ptz_url, analytics, latitude, longitude, state, state_changed_at, last_error,
        created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'',?,?)`,
      id,
      input.name,
      input.description ?? '',
      input.location ?? '',
      input.sourceKind ?? 'rtsp',
      input.sourceUrl ?? '',
      input.username ?? '',
      input.password ?? '',
      input.transport ?? 'tcp',
      bool(input.enabled ?? true),
      input.recordingMode ?? 'continuous',
      input.retentionDays ?? 7,
      bool(input.transcode ?? false),
      bool(input.motionEnabled ?? true),
      input.motionSensitivity ?? 55,
      input.ptzKind ?? 'none',
      input.ptzUrl ?? '',
      JSON.stringify(input.analytics ?? {}),
      input.latitude ?? 0,
      input.longitude ?? 0,
      'offline',
      now,
      now,
      now,
    );
    setCameraTags(id, input.tags ?? []);
  });
  return getCamera(id)!;
}

const UPDATABLE: Array<[keyof CameraInput, string, (value: unknown) => string | number]> = [
  ['name', 'name', (v) => String(v)],
  ['description', 'description', (v) => String(v)],
  ['location', 'location', (v) => String(v)],
  ['sourceKind', 'source_kind', (v) => String(v)],
  ['sourceUrl', 'source_url', (v) => String(v)],
  ['username', 'username', (v) => String(v)],
  ['transport', 'transport', (v) => String(v)],
  ['enabled', 'enabled', (v) => bool(v)],
  ['recordingMode', 'recording_mode', (v) => String(v)],
  ['retentionDays', 'retention_days', (v) => Number(v)],
  ['transcode', 'transcode', (v) => bool(v)],
  ['motionEnabled', 'motion_enabled', (v) => bool(v)],
  ['motionSensitivity', 'motion_sensitivity', (v) => Number(v)],
  ['ptzKind', 'ptz_kind', (v) => String(v)],
  ['ptzUrl', 'ptz_url', (v) => String(v)],
  ['analytics', 'analytics', (v) => JSON.stringify(v ?? {})],
  ['latitude', 'latitude', (v) => Number(v)],
  ['longitude', 'longitude', (v) => Number(v)],
];

export function updateCamera(id: string, input: Partial<CameraInput>): Camera | undefined {
  if (!getCameraRow(id)) return undefined;
  const sets: string[] = [];
  const params: Array<string | number> = [];
  for (const [key, column, cast] of UPDATABLE) {
    const value = input[key];
    if (value === undefined) continue;
    sets.push(`${column} = ?`);
    params.push(cast(value));
  }
  // A null password means "leave it alone"; an empty string clears it.
  if (input.password !== undefined && input.password !== null) {
    sets.push('password = ?');
    params.push(input.password);
  }
  transaction(() => {
    if (sets.length > 0) {
      sets.push('updated_at = ?');
      params.push(Date.now());
      run(`UPDATE cameras SET ${sets.join(', ')} WHERE id = ?`, ...params, id);
    }
    if (input.tags) setCameraTags(id, input.tags);
  });
  return getCamera(id);
}

export function deleteCamera(id: string): boolean {
  return run('DELETE FROM cameras WHERE id = ?', id).changes > 0;
}

export function setCameraState(id: string, state: CameraState, lastError = ''): void {
  run(
    'UPDATE cameras SET state = ?, state_changed_at = ?, last_error = ? WHERE id = ?',
    state,
    Date.now(),
    lastError,
    id,
  );
}

export function setCameraTags(cameraId: string, tagIds: string[]): void {
  run('DELETE FROM camera_tags WHERE camera_id = ?', cameraId);
  const known = new Set(all<{ id: string }>('SELECT id FROM tags').map((row) => row.id));
  for (const tagId of new Set(tagIds)) {
    if (!known.has(tagId)) continue;
    run('INSERT INTO camera_tags (camera_id, tag_id) VALUES (?, ?)', cameraId, tagId);
  }
}

export function listTags(): Tag[] {
  const counts = new Map<string, number>();
  for (const row of all<{ tag_id: string; n: number }>(
    'SELECT tag_id, COUNT(*) AS n FROM camera_tags GROUP BY tag_id',
  )) {
    counts.set(row.tag_id, row.n);
  }
  return all<{ id: string; name: string; kind: string; parent_id: string | null }>(
    'SELECT id, name, kind, parent_id FROM tags ORDER BY name COLLATE NOCASE',
  ).map((row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind === 'tag' ? 'tag' : 'group',
    parentId: row.parent_id,
    cameraCount: counts.get(row.id) ?? 0,
  }));
}

export function createTag(name: string, kind: 'group' | 'tag', parentId: string | null): Tag {
  const id = newId('tag');
  run(
    'INSERT INTO tags (id, name, kind, parent_id, created_at) VALUES (?,?,?,?,?)',
    id, name, kind, parentId, Date.now(),
  );
  return { id, name, kind, parentId, cameraCount: 0 };
}

export function deleteTag(id: string): boolean {
  return run('DELETE FROM tags WHERE id = ?', id).changes > 0;
}

/**
 * A role may be scoped to a set of tags. An empty scope means every camera;
 * otherwise the user only ever sees cameras carrying one of those tags.
 */
export function visibleCameraIds(tagScope: string[]): Set<string> | null {
  if (tagScope.length === 0) return null;
  const placeholders = tagScope.map(() => '?').join(',');
  const rows = all<{ camera_id: string }>(
    `SELECT DISTINCT camera_id FROM camera_tags WHERE tag_id IN (${placeholders})`,
    ...tagScope,
  );
  return new Set(rows.map((row) => row.camera_id));
}
