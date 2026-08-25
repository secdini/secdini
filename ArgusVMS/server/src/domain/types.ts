export type CameraSourceKind = 'rtsp' | 'rtmp' | 'http' | 'file' | 'simulated';
export type RecordingMode = 'continuous' | 'motion' | 'off';
export type CameraState = 'streaming' | 'connecting' | 'offline' | 'disabled' | 'error';
export type PtzKind = 'none' | 'onvif' | 'simulated';

/** Per-camera recognition settings, mirrored to the client. */
export interface CameraAnalyticsConfig {
  plate?: { enabled: boolean; minConfidence?: number; grammar?: string };
  face?: { enabled: boolean; purpose?: string; minConfidence?: number; storeAllDetections?: boolean };
}
export type EventSeverity = 'info' | 'warning' | 'alarm' | 'critical';

export interface Camera {
  id: string;
  name: string;
  description: string;
  location: string;
  sourceKind: CameraSourceKind;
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
  ptzKind: PtzKind;
  ptzUrl: string;
  state: CameraState;
  stateChangedAt: number | null;
  lastError: string;
  latitude: number;
  longitude: number;
  analytics: CameraAnalyticsConfig;
  tags: string[];
  createdAt: number;
  updatedAt: number;
}

export interface CameraRow {
  id: string;
  name: string;
  description: string;
  location: string;
  source_kind: string;
  source_url: string;
  username: string;
  password: string;
  transport: string;
  enabled: number;
  recording_mode: string;
  retention_days: number;
  transcode: number;
  motion_enabled: number;
  motion_sensitivity: number;
  ptz_kind: string;
  ptz_url: string;
  state: string;
  state_changed_at: number | null;
  last_error: string;
  latitude: number;
  longitude: number;
  analytics: string;
  created_at: number;
  updated_at: number;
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

export interface Segment {
  id: number;
  cameraId: string;
  startedAt: number;
  endedAt: number;
  durationMs: number;
  file: string;
  bytes: number;
}

/** A contiguous run of recorded segments, which is what a timeline draws. */
export interface RecordedBlock {
  start: number;
  end: number;
  bytes: number;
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
  createdBy: string | null;
  createdAt: number;
  finishedAt: number | null;
}

export interface LayoutCell {
  index: number;
  cameraId: string | null;
}

export interface Layout {
  id: string;
  name: string;
  template: string;
  cells: LayoutCell[];
  ownerId: string | null;
  shared: boolean;
  createdAt: number;
  updatedAt: number;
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

export interface Investigation {
  id: string;
  name: string;
  description: string;
  status: 'open' | 'closed';
  createdBy: string | null;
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
