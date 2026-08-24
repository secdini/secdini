/**
 * Schema for the Argus catalogue database.
 *
 * Everything here is metadata: video itself lives on disk as MPEG-TS segments,
 * and the `segments` table is only an index over those files. All timestamps
 * are epoch milliseconds UTC.
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS roles (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL UNIQUE,
  description   TEXT NOT NULL DEFAULT '',
  permissions   TEXT NOT NULL DEFAULT '[]',
  tag_scope     TEXT NOT NULL DEFAULT '[]',
  builtin       INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT NOT NULL,
  email         TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  role_id       TEXT NOT NULL REFERENCES roles(id),
  disabled      INTEGER NOT NULL DEFAULT 0,
  must_change   INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  last_login_at INTEGER
);

CREATE TABLE IF NOT EXISTS tags (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT 'group',
  parent_id  TEXT REFERENCES tags(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cameras (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  location        TEXT NOT NULL DEFAULT '',
  source_kind     TEXT NOT NULL DEFAULT 'rtsp',
  source_url      TEXT NOT NULL DEFAULT '',
  username        TEXT NOT NULL DEFAULT '',
  password        TEXT NOT NULL DEFAULT '',
  transport       TEXT NOT NULL DEFAULT 'tcp',
  enabled         INTEGER NOT NULL DEFAULT 1,
  recording_mode  TEXT NOT NULL DEFAULT 'continuous',
  retention_days  INTEGER NOT NULL DEFAULT 7,
  transcode       INTEGER NOT NULL DEFAULT 0,
  motion_enabled  INTEGER NOT NULL DEFAULT 1,
  motion_sensitivity INTEGER NOT NULL DEFAULT 55,
  ptz_kind        TEXT NOT NULL DEFAULT 'none',
  ptz_url         TEXT NOT NULL DEFAULT '',
  state           TEXT NOT NULL DEFAULT 'offline',
  state_changed_at INTEGER,
  last_error      TEXT NOT NULL DEFAULT '',
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS camera_tags (
  camera_id TEXT NOT NULL REFERENCES cameras(id) ON DELETE CASCADE,
  tag_id    TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (camera_id, tag_id)
);

CREATE TABLE IF NOT EXISTS segments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  camera_id  TEXT NOT NULL REFERENCES cameras(id) ON DELETE CASCADE,
  started_at INTEGER NOT NULL,
  ended_at   INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  file       TEXT NOT NULL,
  bytes      INTEGER NOT NULL DEFAULT 0,
  UNIQUE (camera_id, started_at)
);
CREATE INDEX IF NOT EXISTS segments_by_time ON segments (camera_id, started_at, ended_at);

CREATE TABLE IF NOT EXISTS events (
  id         TEXT PRIMARY KEY,
  camera_id  TEXT REFERENCES cameras(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,
  severity   TEXT NOT NULL DEFAULT 'info',
  started_at INTEGER NOT NULL,
  ended_at   INTEGER,
  message    TEXT NOT NULL DEFAULT '',
  meta       TEXT NOT NULL DEFAULT '{}',
  thumb      TEXT,
  ack_by     TEXT REFERENCES users(id) ON DELETE SET NULL,
  ack_at     INTEGER
);
CREATE INDEX IF NOT EXISTS events_by_time ON events (started_at DESC);
CREATE INDEX IF NOT EXISTS events_by_camera ON events (camera_id, started_at DESC);

CREATE TABLE IF NOT EXISTS bookmarks (
  id          TEXT PRIMARY KEY,
  camera_id   TEXT NOT NULL REFERENCES cameras(id) ON DELETE CASCADE,
  at_ts       INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 30000,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  locked      INTEGER NOT NULL DEFAULT 0,
  created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bookmarks_by_time ON bookmarks (camera_id, at_ts);

CREATE TABLE IF NOT EXISTS investigations (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'open',
  created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS investigation_clips (
  id               TEXT PRIMARY KEY,
  investigation_id TEXT NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
  camera_id        TEXT NOT NULL REFERENCES cameras(id) ON DELETE CASCADE,
  name             TEXT NOT NULL,
  start_ts         INTEGER NOT NULL,
  end_ts           INTEGER NOT NULL,
  export_id        TEXT,
  created_at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS exports (
  id          TEXT PRIMARY KEY,
  camera_id   TEXT REFERENCES cameras(id) ON DELETE SET NULL,
  label       TEXT NOT NULL DEFAULT '',
  start_ts    INTEGER NOT NULL,
  end_ts      INTEGER NOT NULL,
  format      TEXT NOT NULL DEFAULT 'mp4',
  status      TEXT NOT NULL DEFAULT 'queued',
  progress    REAL NOT NULL DEFAULT 0,
  file        TEXT,
  bytes       INTEGER NOT NULL DEFAULT 0,
  error       TEXT NOT NULL DEFAULT '',
  created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL,
  finished_at INTEGER
);

CREATE TABLE IF NOT EXISTS layouts (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  template   TEXT NOT NULL DEFAULT '2x2',
  cells      TEXT NOT NULL DEFAULT '[]',
  owner_id   TEXT REFERENCES users(id) ON DELETE CASCADE,
  shared     INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ptz_presets (
  id         TEXT PRIMARY KEY,
  camera_id  TEXT NOT NULL REFERENCES cameras(id) ON DELETE CASCADE,
  number     INTEGER NOT NULL,
  name       TEXT NOT NULL,
  pan        REAL NOT NULL DEFAULT 0,
  tilt       REAL NOT NULL DEFAULT 0,
  zoom       REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE (camera_id, number)
);

CREATE TABLE IF NOT EXISTS audit (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  at       INTEGER NOT NULL,
  user_id  TEXT,
  username TEXT NOT NULL DEFAULT '',
  action   TEXT NOT NULL,
  target   TEXT NOT NULL DEFAULT '',
  detail   TEXT NOT NULL DEFAULT '',
  ip       TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS audit_by_time ON audit (at DESC);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;
