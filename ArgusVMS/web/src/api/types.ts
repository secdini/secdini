export type CameraState = 'streaming' | 'connecting' | 'offline' | 'disabled' | 'error';
export type RecordingMode = 'continuous' | 'motion' | 'off';
export type EventSeverity = 'info' | 'warning' | 'alarm' | 'critical';

export interface CameraAnalytics {
  plate?: { enabled: boolean; minConfidence?: number; grammar?: string };
  face?: { enabled: boolean; purpose?: string; minConfidence?: number; storeAllDetections?: boolean };
}

export interface Camera {
  id: string;
  name: string;
  description: string;
  location: string;
  sourceKind: 'rtsp' | 'rtmp' | 'http' | 'file' | 'simulated';
  sourceUrl: string;
  username: string;
  hasPassword: boolean;
  transport: 'tcp' | 'udp';
  enabled: boolean;
  recordingMode: RecordingMode;
  retentionDays: number;
  transcode: boolean;
  motionEnabled: boolean;
  motionSensitivity: number;
  ptzKind: 'none' | 'onvif' | 'simulated';
  ptzUrl: string;
  state: CameraState;
  stateChangedAt: number | null;
  lastError: string;
  latitude: number;
  longitude: number;
  analytics: CameraAnalytics;
  tags: string[];
  createdAt: number;
  updatedAt: number;
  live?: boolean;
}

export interface Tag {
  id: string;
  name: string;
  kind: 'group' | 'tag';
  parentId: string | null;
  cameraCount?: number;
}

export interface Role {
  id: string;
  name: string;
  description: string;
  permissions: string[];
  tagScope: string[];
  builtin: boolean;
  userCount?: number;
}

export interface User {
  id: string;
  username: string;
  displayName: string;
  email: string;
  roleId: string;
  roleName?: string;
  disabled: boolean;
  mustChange: boolean;
  createdAt: number;
  lastLoginAt: number | null;
}

export interface VmsEvent {
  id: string;
  cameraId: string | null;
  cameraName?: string;
  type: string;
  severity: EventSeverity;
  startedAt: number;
  endedAt: number | null;
  message: string;
  meta: Record<string, unknown>;
  thumb: string | null;
  ackBy: string | null;
  ackByName?: string | null;
  ackAt: number | null;
}

export interface Bookmark {
  id: string;
  cameraId: string;
  cameraName?: string;
  atTs: number;
  durationMs: number;
  name: string;
  description: string;
  locked: boolean;
  createdBy: string | null;
  createdByName?: string | null;
  createdAt: number;
}

export interface TimelineTrack {
  cameraId: string;
  blocks: Array<{ start: number; end: number; bytes: number }>;
  events: Array<{
    id: string; type: string; severity: EventSeverity;
    startedAt: number; endedAt: number | null; message: string; acknowledged: boolean;
  }>;
  bookmarks: Array<{ id: string; atTs: number; durationMs: number; name: string; locked: boolean }>;
}

export interface ExportJob {
  id: string;
  cameraId: string | null;
  cameraName?: string;
  label: string;
  startTs: number;
  endTs: number;
  format: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  progress: number;
  file: string | null;
  bytes: number;
  error: string;
  createdAt: number;
  finishedAt: number | null;
}

export interface Investigation {
  id: string;
  name: string;
  description: string;
  status: 'open' | 'closed';
  createdByName?: string | null;
  createdAt: number;
  updatedAt: number;
  clips?: InvestigationClip[];
}

export interface InvestigationClip {
  id: string;
  investigationId: string;
  cameraId: string;
  cameraName?: string;
  name: string;
  startTs: number;
  endTs: number;
  exportId: string | null;
  exportStatus?: string;
  createdAt: number;
}

export interface PtzPreset {
  id: string;
  cameraId: string;
  number: number;
  name: string;
  pan: number;
  tilt: number;
  zoom: number;
}

export interface LayoutCell { index: number; cameraId: string | null }

export interface Layout {
  id: string;
  name: string;
  template: string;
  cells: LayoutCell[];
  ownerId: string | null;
  shared: boolean;
  updatedAt: number;
}

export interface AlarmRule {
  id: string;
  name: string;
  enabled: boolean;
  eventTypes: string[];
  cameraIds: string[];
  minSeverity: EventSeverity;
  actions: Array<'notify' | 'bookmark'>;
}

export interface AuditEntry {
  id: number;
  at: number;
  userId: string | null;
  username: string;
  action: string;
  target: string;
  detail: string;
  ip: string;
}

export interface Health {
  server: {
    startedAt: number; uptimeMs: number; version: string; node: string; hostname: string;
    loadAverage: { one: number; five: number; fifteen: number };
    cpus: number;
    memory: { totalBytes: number; freeBytes: number; rssBytes: number };
  };
  cameras: { total: number; streaming: number; offline: number; disabled: number; pipelines: number };
  storage: {
    usedBytes: number; quotaBytes: number; usedFraction: number; segmentCount: number;
    retentionSweepSeconds: number;
    perCamera: Array<{ cameraId: string; bytes: number; segments: number; oldest: number | null; newest: number | null }>;
  };
}

export interface SessionInfo {
  user: { id: string; username: string; displayName: string; roleId: string; roleName: string };
  permissions: string[];
  cameraScope?: string[] | null;
}

/* ------------------------------- analytics ------------------------------- */

export type ObjectClass = 'plate' | 'face';

export interface Detection {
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
  bbox: { x: number; y: number; w: number; h: number };
  attributes: Record<string, unknown>;
  thumb: string | null;
  frames: number;
  eventId: string | null;
  expiresAt: number | null;
}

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
  reviewedByName?: string | null;
  reviewedAt: number | null;
  thumb?: string | null;
  text?: string;
}

export interface AnalyticsPolicy {
  plateDetector: 'auto' | 'neural' | 'gradient';
  faceEnabled: boolean;
  faceRetentionDays: number;
  plateRetentionDays: number;
  maxEntryDays: number;
  noticeText: string;
}

export interface AnalyticsStatus {
  engines: Array<{ id: string; label: string; ok: boolean; detail: string }>;
  plateDetectors?: Array<{ id: string; label: string; ok: boolean; detail: string; active: boolean }>;
  grammars: Array<{ id: string; label: string; positions: string }>;
  policy: AnalyticsPolicy;
}

/* --------------------------- access control and drones -------------------- */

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

export interface AccessTag {
  id: string;
  tagId: string;
  label: string;
  plate: string;
  active: boolean;
  expiresAt: number | null;
  createdAt: number;
  /** 'manual' for an operator entry, otherwise the provider that owns it. */
  source: string;
  externalId: string;
  cardholder: string;
  syncedAt: number | null;
}

export interface TagRead {
  id: string;
  gateId: string | null;
  tagId: string;
  at: number;
  valid: boolean;
  reason: string;
}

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
  home: { latitude: number; longitude: number };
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
  position: { latitude: number; longitude: number };
  altitudeM: number;
  headingDeg: number;
  lastContactAt: number | null;
  lastError: string;
  activeMissionId?: string | null;
}

export interface Mission {
  id: string;
  droneId: string | null;
  droneName?: string;
  status: MissionStatus;
  reason: string;
  triggerEventId: string | null;
  subjectPlate: string;
  target: { latitude: number; longitude: number };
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

export interface SafetyCheck {
  id: string;
  ok: boolean;
  detail: string;
}

export interface DispatchPolicy {
  enabled: boolean;
  eventTypes: string[];
  proposalTtlSeconds: number;
  pursuitEnabled: boolean;
  noticeText: string;
}

export interface DroneOverview {
  drones: Drone[];
  proposals: Mission[];
  policy: DispatchPolicy;
}

/* --------------------------- access control system ------------------------ */

export interface LenelConfig {
  enabled: boolean;
  baseUrl: string;
  username: string;
  password: string;
  directory: string;
  verifyTls: boolean;
  pollSeconds: number;
  syncMinutes: number;
  applicationId: string;
  /** The server never sends the stored password back, only whether it has one. */
  hasPassword?: boolean;
}

export interface ProviderState {
  provider: string;
  cursor: string;
  lastSyncAt: number | null;
  lastEventAt: number | null;
  lastError: string;
  healthy: boolean;
  detail: string;
}

export interface AccessProviderSummary {
  id: string;
  label: string;
  configured: boolean;
  state: ProviderState;
  config?: LenelConfig;
}

export interface ReaderMapping {
  id: string;
  provider: string;
  externalId: string;
  externalName: string;
  gateId: string | null;
  gateName?: string;
}

export interface SyncResult {
  added: number;
  updated: number;
  deactivated: number;
  readers: number;
}
