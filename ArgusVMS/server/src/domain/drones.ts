import { all, bool, get, run } from '../db/index.js';
import { newId } from '../util/ids.js';
import type { LatLon } from '../util/geo.js';

export type DroneState =
  | 'offline' | 'docked' | 'preflight' | 'launching' | 'enroute'
  | 'on_station' | 'returning' | 'landing' | 'fault';

export type MissionStatus =
  | 'proposed' | 'declined' | 'expired' | 'authorised' | 'flying'
  | 'returning' | 'complete' | 'aborted' | 'failed';

export interface Drone {
  id: string;
  name: string;
  adapter: string;
  endpoint: string;
  home: LatLon;
  homeAltitude: number;
  cameraId: string | null;
  cameraName?: string;
  enabled: boolean;
  limits: {
    maxRangeM: number;
    cruiseAltitudeM: number;
    maxAltitudeM: number;
    cruiseSpeedMs: number;
    enduranceSeconds: number;
    reservePercent: number;
    maxMissionSeconds: number;
    curfewStartMinute: number;
    curfewEndMinute: number;
  };
  state: DroneState;
  batteryPercent: number;
  position: LatLon;
  altitudeM: number;
  headingDeg: number;
  lastContactAt: number | null;
  lastError: string;
  activeMissionId?: string | null;
}

interface DroneRow {
  id: string;
  name: string;
  adapter: string;
  endpoint: string;
  home_latitude: number;
  home_longitude: number;
  home_altitude: number;
  camera_id: string | null;
  enabled: number;
  max_range_m: number;
  cruise_altitude_m: number;
  max_altitude_m: number;
  cruise_speed_ms: number;
  endurance_seconds: number;
  reserve_percent: number;
  max_mission_seconds: number;
  curfew_start_minute: number;
  curfew_end_minute: number;
  state: string;
  battery_percent: number;
  latitude: number;
  longitude: number;
  altitude_m: number;
  heading_deg: number;
  last_contact_at: number | null;
  last_error: string;
  camera_name?: string | null;
}

function mapDrone(row: DroneRow): Drone {
  return {
    id: row.id,
    name: row.name,
    adapter: row.adapter,
    endpoint: row.endpoint,
    home: { latitude: row.home_latitude, longitude: row.home_longitude },
    homeAltitude: row.home_altitude,
    cameraId: row.camera_id,
    cameraName: row.camera_name ?? undefined,
    enabled: row.enabled === 1,
    limits: {
      maxRangeM: row.max_range_m,
      cruiseAltitudeM: row.cruise_altitude_m,
      maxAltitudeM: row.max_altitude_m,
      cruiseSpeedMs: row.cruise_speed_ms,
      enduranceSeconds: row.endurance_seconds,
      reservePercent: row.reserve_percent,
      maxMissionSeconds: row.max_mission_seconds,
      curfewStartMinute: row.curfew_start_minute,
      curfewEndMinute: row.curfew_end_minute,
    },
    state: row.state as DroneState,
    batteryPercent: row.battery_percent,
    position: { latitude: row.latitude, longitude: row.longitude },
    altitudeM: row.altitude_m,
    headingDeg: row.heading_deg,
    lastContactAt: row.last_contact_at,
    lastError: row.last_error,
  };
}

const SELECT_DRONE = `
  SELECT d.*, c.name AS camera_name
  FROM drones d LEFT JOIN cameras c ON c.id = d.camera_id`;

export function listDrones(): Drone[] {
  const active = new Map(
    all<{ id: string; drone_id: string }>(
      "SELECT id, drone_id FROM drone_missions WHERE status IN ('authorised','flying','returning')",
    ).map((row) => [row.drone_id, row.id]),
  );
  return all<DroneRow>(`${SELECT_DRONE} ORDER BY d.name COLLATE NOCASE`).map((row) => ({
    ...mapDrone(row),
    activeMissionId: active.get(row.id) ?? null,
  }));
}

export function getDrone(id: string): Drone | undefined {
  const row = get<DroneRow>(`${SELECT_DRONE} WHERE d.id = ?`, id);
  return row ? mapDrone(row) : undefined;
}

export interface DroneInput {
  name: string;
  adapter?: string;
  endpoint?: string;
  home?: LatLon;
  homeAltitude?: number;
  cameraId?: string | null;
  enabled?: boolean;
  limits?: Partial<Drone['limits']>;
}

export function createDrone(input: DroneInput): Drone {
  const id = newId('drn');
  const now = Date.now();
  const limits = input.limits ?? {};
  run(
    `INSERT INTO drones (id, name, adapter, endpoint, home_latitude, home_longitude, home_altitude,
      camera_id, enabled, max_range_m, cruise_altitude_m, max_altitude_m, cruise_speed_ms,
      endurance_seconds, reserve_percent, max_mission_seconds, curfew_start_minute, curfew_end_minute,
      state, battery_percent, latitude, longitude, altitude_m, heading_deg, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'offline',100,?,?,0,0,?,?)`,
    id,
    input.name,
    input.adapter ?? 'simulator',
    input.endpoint ?? '',
    input.home?.latitude ?? 0,
    input.home?.longitude ?? 0,
    input.homeAltitude ?? 0,
    input.cameraId ?? null,
    bool(input.enabled ?? true),
    limits.maxRangeM ?? 500,
    limits.cruiseAltitudeM ?? 50,
    limits.maxAltitudeM ?? 120,
    limits.cruiseSpeedMs ?? 15,
    limits.enduranceSeconds ?? 1200,
    limits.reservePercent ?? 30,
    limits.maxMissionSeconds ?? 600,
    limits.curfewStartMinute ?? 0,
    limits.curfewEndMinute ?? 1440,
    input.home?.latitude ?? 0,
    input.home?.longitude ?? 0,
    now,
    now,
  );
  return getDrone(id)!;
}

export function updateDrone(id: string, input: Partial<DroneInput>): Drone | undefined {
  const existing = getDrone(id);
  if (!existing) return undefined;
  const limits = { ...existing.limits, ...(input.limits ?? {}) };
  run(
    `UPDATE drones SET name = ?, adapter = ?, endpoint = ?, home_latitude = ?, home_longitude = ?,
      home_altitude = ?, camera_id = ?, enabled = ?, max_range_m = ?, cruise_altitude_m = ?,
      max_altitude_m = ?, cruise_speed_ms = ?, endurance_seconds = ?, reserve_percent = ?,
      max_mission_seconds = ?, curfew_start_minute = ?, curfew_end_minute = ?, updated_at = ?
     WHERE id = ?`,
    input.name ?? existing.name,
    input.adapter ?? existing.adapter,
    input.endpoint ?? existing.endpoint,
    input.home?.latitude ?? existing.home.latitude,
    input.home?.longitude ?? existing.home.longitude,
    input.homeAltitude ?? existing.homeAltitude,
    input.cameraId === undefined ? existing.cameraId : input.cameraId,
    bool(input.enabled ?? existing.enabled),
    limits.maxRangeM, limits.cruiseAltitudeM, limits.maxAltitudeM, limits.cruiseSpeedMs,
    limits.enduranceSeconds, limits.reservePercent, limits.maxMissionSeconds,
    limits.curfewStartMinute, limits.curfewEndMinute,
    Date.now(),
    id,
  );
  return getDrone(id);
}

export function deleteDrone(id: string): boolean {
  return run('DELETE FROM drones WHERE id = ?', id).changes > 0;
}

/** Telemetry write. Called often, so it touches only the live columns. */
export function writeTelemetry(id: string, telemetry: {
  state?: DroneState;
  batteryPercent?: number;
  position?: LatLon;
  altitudeM?: number;
  headingDeg?: number;
  lastError?: string;
}): void {
  const existing = getDrone(id);
  if (!existing) return;
  run(
    `UPDATE drones SET state = ?, battery_percent = ?, latitude = ?, longitude = ?, altitude_m = ?,
      heading_deg = ?, last_contact_at = ?, last_error = ? WHERE id = ?`,
    telemetry.state ?? existing.state,
    telemetry.batteryPercent ?? existing.batteryPercent,
    telemetry.position?.latitude ?? existing.position.latitude,
    telemetry.position?.longitude ?? existing.position.longitude,
    telemetry.altitudeM ?? existing.altitudeM,
    telemetry.headingDeg ?? existing.headingDeg,
    Date.now(),
    telemetry.lastError ?? existing.lastError,
    id,
  );
}

/* -------------------------------- missions -------------------------------- */

export interface Mission {
  id: string;
  droneId: string | null;
  droneName?: string;
  status: MissionStatus;
  reason: string;
  triggerEventId: string | null;
  subjectPlate: string;
  target: LatLon;
  targetLabel: string;
  proposedAt: number;
  expiresAt: number;
  authorisedBy: string | null;
  authorisedByName?: string | null;
  authorisedAt: number | null;
  authority: string;
  launchedAt: number | null;
  endedAt: number | null;
  outcome: string;
  distanceM: number;
}

interface MissionRow {
  id: string;
  drone_id: string | null;
  status: string;
  reason: string;
  trigger_event_id: string | null;
  subject_plate: string;
  target_latitude: number;
  target_longitude: number;
  target_label: string;
  proposed_at: number;
  expires_at: number;
  authorised_by: string | null;
  authorised_at: number | null;
  authority: string;
  launched_at: number | null;
  ended_at: number | null;
  outcome: string;
  distance_m: number;
  drone_name?: string | null;
  authoriser?: string | null;
}

const mapMission = (row: MissionRow): Mission => ({
  id: row.id,
  droneId: row.drone_id,
  droneName: row.drone_name ?? undefined,
  status: row.status as MissionStatus,
  reason: row.reason,
  triggerEventId: row.trigger_event_id,
  subjectPlate: row.subject_plate,
  target: { latitude: row.target_latitude, longitude: row.target_longitude },
  targetLabel: row.target_label,
  proposedAt: row.proposed_at,
  expiresAt: row.expires_at,
  authorisedBy: row.authorised_by,
  authorisedByName: row.authoriser ?? null,
  authorisedAt: row.authorised_at,
  authority: row.authority,
  launchedAt: row.launched_at,
  endedAt: row.ended_at,
  outcome: row.outcome,
  distanceM: row.distance_m,
});

const SELECT_MISSION = `
  SELECT m.*, d.name AS drone_name, u.display_name AS authoriser
  FROM drone_missions m
  LEFT JOIN drones d ON d.id = m.drone_id
  LEFT JOIN users u ON u.id = m.authorised_by`;

export function createMission(input: {
  droneId: string;
  reason: string;
  triggerEventId?: string | null;
  subjectPlate?: string;
  target: LatLon;
  targetLabel: string;
  expiresInMs: number;
}): Mission {
  const id = newId('msn');
  const now = Date.now();
  run(
    `INSERT INTO drone_missions (id, drone_id, status, reason, trigger_event_id, subject_plate,
      target_latitude, target_longitude, target_label, proposed_at, expires_at)
     VALUES (?,?, 'proposed', ?,?,?,?,?,?,?,?)`,
    id, input.droneId, input.reason, input.triggerEventId ?? null, input.subjectPlate ?? '',
    input.target.latitude, input.target.longitude, input.targetLabel, now, now + input.expiresInMs,
  );
  return getMission(id)!;
}

export function getMission(id: string): Mission | undefined {
  const row = get<MissionRow>(`${SELECT_MISSION} WHERE m.id = ?`, id);
  return row ? mapMission(row) : undefined;
}

export function listMissions(limit = 100): Mission[] {
  return all<MissionRow>(`${SELECT_MISSION} ORDER BY m.proposed_at DESC LIMIT ?`, limit).map(mapMission);
}

export function pendingProposals(now = Date.now()): Mission[] {
  return all<MissionRow>(
    `${SELECT_MISSION} WHERE m.status = 'proposed' AND m.expires_at > ? ORDER BY m.proposed_at`,
    now,
  ).map(mapMission);
}

/**
 * A proposal already standing for this subject at this place.
 *
 * A vehicle that keeps passing the same gate raises a breach every time, and
 * without this an operator is handed a stack of identical decisions instead of
 * one.
 */
export function pendingProposalFor(subjectPlate: string, targetLabel: string, now = Date.now()): Mission | undefined {
  const row = get<MissionRow>(
    `${SELECT_MISSION} WHERE m.status = 'proposed' AND m.expires_at > ?
       AND m.subject_plate = ? AND m.target_label = ? LIMIT 1`,
    now, subjectPlate, targetLabel,
  );
  return row ? mapMission(row) : undefined;
}

/** A flight already under way for this vehicle, wherever it is heading. */
export function missionForSubject(subjectPlate: string): Mission | undefined {
  if (!subjectPlate) return undefined;
  const row = get<MissionRow>(
    `${SELECT_MISSION} WHERE m.subject_plate = ? AND m.status IN ('authorised','flying','returning') LIMIT 1`,
    subjectPlate,
  );
  return row ? mapMission(row) : undefined;
}

export function activeMission(droneId: string): Mission | undefined {
  const row = get<MissionRow>(
    `${SELECT_MISSION} WHERE m.drone_id = ? AND m.status IN ('authorised','flying','returning')
     ORDER BY m.proposed_at DESC LIMIT 1`,
    droneId,
  );
  return row ? mapMission(row) : undefined;
}

export function anyMissionInFlight(): Mission | undefined {
  const row = get<MissionRow>(
    `${SELECT_MISSION} WHERE m.status IN ('authorised','flying','returning') ORDER BY m.proposed_at LIMIT 1`,
  );
  return row ? mapMission(row) : undefined;
}

export function setMissionStatus(id: string, status: MissionStatus, outcome = ''): Mission | undefined {
  const ending = ['complete', 'aborted', 'failed', 'declined', 'expired'].includes(status);
  run(
    `UPDATE drone_missions SET status = ?, outcome = ?, ended_at = CASE WHEN ? THEN ? ELSE ended_at END
     WHERE id = ?`,
    status, outcome, ending ? 1 : 0, Date.now(), id,
  );
  return getMission(id);
}

export function authoriseMission(id: string, userId: string, authority: string): Mission | undefined {
  run(
    `UPDATE drone_missions SET status = 'authorised', authorised_by = ?, authorised_at = ?, authority = ?
     WHERE id = ? AND status = 'proposed'`,
    userId, Date.now(), authority, id,
  );
  return getMission(id);
}

export function markLaunched(id: string): void {
  run("UPDATE drone_missions SET status = 'flying', launched_at = ? WHERE id = ?", Date.now(), id);
}

export function retarget(id: string, target: LatLon, label: string): Mission | undefined {
  run(
    'UPDATE drone_missions SET target_latitude = ?, target_longitude = ?, target_label = ? WHERE id = ?',
    target.latitude, target.longitude, label, id,
  );
  return getMission(id);
}

export function addDistance(id: string, metres: number): void {
  run('UPDATE drone_missions SET distance_m = distance_m + ? WHERE id = ?', metres, id);
}

export function expireProposals(now = Date.now()): Mission[] {
  const stale = all<MissionRow>(
    `${SELECT_MISSION} WHERE m.status = 'proposed' AND m.expires_at <= ?`, now,
  ).map(mapMission);
  for (const mission of stale) {
    setMissionStatus(mission.id, 'expired', 'nobody authorised the flight in time');
  }
  return stale;
}

/* ------------------------------- mission log ------------------------------ */

export interface MissionLogEntry {
  id: number;
  missionId: string;
  at: number;
  kind: string;
  latitude: number | null;
  longitude: number | null;
  altitudeM: number | null;
  batteryPercent: number | null;
  detail: string;
}

export function logMission(input: {
  missionId: string;
  kind: string;
  position?: LatLon;
  altitudeM?: number;
  batteryPercent?: number;
  detail?: string;
}): void {
  run(
    `INSERT INTO mission_log (mission_id, at, kind, latitude, longitude, altitude_m, battery_percent, detail)
     VALUES (?,?,?,?,?,?,?,?)`,
    input.missionId,
    Date.now(),
    input.kind,
    input.position?.latitude ?? null,
    input.position?.longitude ?? null,
    input.altitudeM ?? null,
    input.batteryPercent ?? null,
    input.detail ?? '',
  );
}

export function missionLog(missionId: string, limit = 2000): MissionLogEntry[] {
  return all<{
    id: number; mission_id: string; at: number; kind: string; latitude: number | null;
    longitude: number | null; altitude_m: number | null; battery_percent: number | null; detail: string;
  }>('SELECT * FROM mission_log WHERE mission_id = ? ORDER BY at LIMIT ?', missionId, limit)
    .map((row) => ({
      id: row.id,
      missionId: row.mission_id,
      at: row.at,
      kind: row.kind,
      latitude: row.latitude,
      longitude: row.longitude,
      altitudeM: row.altitude_m,
      batteryPercent: row.battery_percent,
      detail: row.detail,
    }));
}
