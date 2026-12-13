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
  last_login_at INTEGER,
  -- Bumped whenever every session of this user must stop being accepted, such
  -- as a password change. Tokens carry the epoch they were signed under.
  token_epoch   INTEGER NOT NULL DEFAULT 0
);

-- One row per token withdrawn before it expired, so signing out ends that
-- session without ending the user's other ones. Rows are dropped once the
-- token they name would have expired anyway.
CREATE TABLE IF NOT EXISTS revoked_tokens (
  jti        TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_revoked_expiry ON revoked_tokens(expires_at);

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
  latitude        REAL NOT NULL DEFAULT 0,
  longitude       REAL NOT NULL DEFAULT 0,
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

CREATE TABLE IF NOT EXISTS objects (
  id          TEXT PRIMARY KEY,
  camera_id   TEXT REFERENCES cameras(id) ON DELETE CASCADE,
  track_id    TEXT NOT NULL DEFAULT '',
  class       TEXT NOT NULL,
  at          INTEGER NOT NULL,
  ended_at    INTEGER,
  confidence  REAL NOT NULL DEFAULT 0,
  text        TEXT NOT NULL DEFAULT '',
  raw_text    TEXT NOT NULL DEFAULT '',
  bbox        TEXT NOT NULL DEFAULT '{}',
  attributes  TEXT NOT NULL DEFAULT '{}',
  thumb       TEXT,
  frames      INTEGER NOT NULL DEFAULT 1,
  event_id    TEXT REFERENCES events(id) ON DELETE SET NULL,
  expires_at  INTEGER
);
CREATE INDEX IF NOT EXISTS objects_by_time ON objects (class, at DESC);
CREATE INDEX IF NOT EXISTS objects_by_camera ON objects (camera_id, at DESC);
CREATE INDEX IF NOT EXISTS objects_by_text ON objects (text);
CREATE INDEX IF NOT EXISTS objects_by_expiry ON objects (expires_at);

/*
 * Biometric templates live in their own table, never inline on the object, so
 * that purging them is a single delete that cannot miss a copy.
 */
CREATE TABLE IF NOT EXISTS object_templates (
  object_id TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
  vector    BLOB NOT NULL,
  dims      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS watchlists (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL,
  purpose     TEXT NOT NULL DEFAULT '',
  severity    TEXT NOT NULL DEFAULT 'alarm',
  threshold   REAL NOT NULL DEFAULT 0.55,
  enabled     INTEGER NOT NULL DEFAULT 1,
  created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS watchlist_entries (
  id           TEXT PRIMARY KEY,
  watchlist_id TEXT NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
  label        TEXT NOT NULL,
  plate        TEXT NOT NULL DEFAULT '',
  vector       BLOB,
  dims         INTEGER NOT NULL DEFAULT 0,
  notes        TEXT NOT NULL DEFAULT '',
  authority    TEXT NOT NULL DEFAULT '',
  expires_at   INTEGER NOT NULL,
  created_by   TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS watchlist_entries_by_list ON watchlist_entries (watchlist_id);
CREATE INDEX IF NOT EXISTS watchlist_entries_by_plate ON watchlist_entries (plate);
CREATE INDEX IF NOT EXISTS watchlist_entries_by_expiry ON watchlist_entries (expires_at);

/*
 * A hit is a candidate until a person confirms it. Nothing in the system may
 * treat an unconfirmed hit as an identification.
 */
CREATE TABLE IF NOT EXISTS watchlist_hits (
  id           TEXT PRIMARY KEY,
  watchlist_id TEXT REFERENCES watchlists(id) ON DELETE CASCADE,
  entry_id     TEXT REFERENCES watchlist_entries(id) ON DELETE CASCADE,
  object_id    TEXT REFERENCES objects(id) ON DELETE CASCADE,
  camera_id    TEXT REFERENCES cameras(id) ON DELETE SET NULL,
  at           INTEGER NOT NULL,
  score        REAL NOT NULL,
  status       TEXT NOT NULL DEFAULT 'candidate',
  reviewed_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at  INTEGER,
  event_id     TEXT REFERENCES events(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS watchlist_hits_by_time ON watchlist_hits (at DESC);

/* ------------------------- access control and gates ----------------------- */

CREATE TABLE IF NOT EXISTS gates (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  camera_id   TEXT REFERENCES cameras(id) ON DELETE SET NULL,
  latitude    REAL NOT NULL DEFAULT 0,
  longitude   REAL NOT NULL DEFAULT 0,
  /** Seconds either side of a plate read in which a tag read counts as a match. */
  tag_window_seconds INTEGER NOT NULL DEFAULT 20,
  enabled     INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS access_tags (
  id         TEXT PRIMARY KEY,
  tag_id     TEXT NOT NULL UNIQUE,
  label      TEXT NOT NULL,
  plate      TEXT NOT NULL DEFAULT '',
  active     INTEGER NOT NULL DEFAULT 1,
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  /* Which system owns this credential: 'manual', or a provider id. */
  source     TEXT NOT NULL DEFAULT 'manual',
  /* The identifier the owning system knows it by, for reconciling a sync. */
  external_id TEXT NOT NULL DEFAULT '',
  cardholder  TEXT NOT NULL DEFAULT '',
  synced_at   INTEGER
);
CREATE INDEX IF NOT EXISTS access_tags_by_source ON access_tags (source, external_id);

/* Which reader on the access control system corresponds to which gate here. */
CREATE TABLE IF NOT EXISTS reader_map (
  id           TEXT PRIMARY KEY,
  provider     TEXT NOT NULL,
  external_id  TEXT NOT NULL,
  external_name TEXT NOT NULL DEFAULT '',
  gate_id      TEXT REFERENCES gates(id) ON DELETE CASCADE,
  created_at   INTEGER NOT NULL,
  UNIQUE (provider, external_id)
);

/* Where each provider's event stream has been read up to. */
CREATE TABLE IF NOT EXISTS provider_state (
  provider    TEXT PRIMARY KEY,
  cursor      TEXT NOT NULL DEFAULT '',
  last_sync_at INTEGER,
  last_event_at INTEGER,
  last_error  TEXT NOT NULL DEFAULT '',
  healthy     INTEGER NOT NULL DEFAULT 0,
  detail      TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS tag_reads (
  id       TEXT PRIMARY KEY,
  gate_id  TEXT REFERENCES gates(id) ON DELETE CASCADE,
  tag_id   TEXT NOT NULL,
  at       INTEGER NOT NULL,
  valid    INTEGER NOT NULL DEFAULT 0,
  reason   TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS tag_reads_by_gate ON tag_reads (gate_id, at DESC);

/* --------------------------------- drones --------------------------------- */

CREATE TABLE IF NOT EXISTS drones (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  adapter       TEXT NOT NULL DEFAULT 'simulator',
  endpoint      TEXT NOT NULL DEFAULT '',
  /** The dock, which is also the return-to-home point. */
  home_latitude  REAL NOT NULL DEFAULT 0,
  home_longitude REAL NOT NULL DEFAULT 0,
  home_altitude  REAL NOT NULL DEFAULT 0,
  camera_id     TEXT REFERENCES cameras(id) ON DELETE SET NULL,
  enabled       INTEGER NOT NULL DEFAULT 1,
  /** Limits enforced before and during every flight. */
  max_range_m       REAL NOT NULL DEFAULT 500,
  cruise_altitude_m REAL NOT NULL DEFAULT 50,
  max_altitude_m    REAL NOT NULL DEFAULT 120,
  cruise_speed_ms   REAL NOT NULL DEFAULT 15,
  endurance_seconds INTEGER NOT NULL DEFAULT 1200,
  reserve_percent   REAL NOT NULL DEFAULT 30,
  max_mission_seconds INTEGER NOT NULL DEFAULT 600,
  /** Local time window outside which flights are refused, e.g. 06:00 to 22:00. */
  curfew_start_minute INTEGER NOT NULL DEFAULT 0,
  curfew_end_minute   INTEGER NOT NULL DEFAULT 1440,
  state         TEXT NOT NULL DEFAULT 'offline',
  battery_percent REAL NOT NULL DEFAULT 100,
  latitude      REAL NOT NULL DEFAULT 0,
  longitude     REAL NOT NULL DEFAULT 0,
  altitude_m    REAL NOT NULL DEFAULT 0,
  heading_deg   REAL NOT NULL DEFAULT 0,
  last_contact_at INTEGER,
  last_error    TEXT NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS drone_missions (
  id            TEXT PRIMARY KEY,
  drone_id      TEXT REFERENCES drones(id) ON DELETE SET NULL,
  status        TEXT NOT NULL DEFAULT 'proposed',
  reason        TEXT NOT NULL DEFAULT '',
  trigger_event_id TEXT REFERENCES events(id) ON DELETE SET NULL,
  /** The plate that caused the dispatch, when there was one. */
  subject_plate TEXT NOT NULL DEFAULT '',
  target_latitude  REAL NOT NULL DEFAULT 0,
  target_longitude REAL NOT NULL DEFAULT 0,
  target_label  TEXT NOT NULL DEFAULT '',
  proposed_at   INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  authorised_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  authorised_at INTEGER,
  authority     TEXT NOT NULL DEFAULT '',
  launched_at   INTEGER,
  ended_at      INTEGER,
  outcome       TEXT NOT NULL DEFAULT '',
  distance_m    REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS missions_by_time ON drone_missions (proposed_at DESC);
CREATE INDEX IF NOT EXISTS missions_by_status ON drone_missions (status);

/** Every retasking and every position report, so a flight can be reconstructed. */
CREATE TABLE IF NOT EXISTS mission_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  mission_id TEXT NOT NULL REFERENCES drone_missions(id) ON DELETE CASCADE,
  at         INTEGER NOT NULL,
  kind       TEXT NOT NULL,
  latitude   REAL,
  longitude  REAL,
  altitude_m REAL,
  battery_percent REAL,
  detail     TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS mission_log_by_mission ON mission_log (mission_id, at);
`;
