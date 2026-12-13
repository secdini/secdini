import { DatabaseSync } from 'node:sqlite';
import { config, ensureDirs } from '../config.js';
import { logger } from '../util/log.js';
import { SCHEMA_SQL } from './schema.js';

const log = logger('db');

ensureDirs();

export const db = new DatabaseSync(config.dbFile);

db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA synchronous = NORMAL');
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 5000');
db.exec(SCHEMA_SQL);
migrate();

log.info(`catalogue ready at ${config.dbFile}`);

/**
 * Columns added after a release cannot come from CREATE TABLE IF NOT EXISTS,
 * so they are applied here against the live table definition.
 */
function migrate(): void {
  const columns = (table: string): Set<string> => new Set(
    db.prepare(`PRAGMA table_info(${table})`).all().map((row) => String((row as { name: string }).name)),
  );

  const cameraColumns = columns('cameras');
  if (!cameraColumns.has('analytics')) {
    db.exec(`ALTER TABLE cameras ADD COLUMN analytics TEXT NOT NULL DEFAULT '{}'`);
    log.info('migrated: cameras.analytics');
  }
  const tagColumns = columns('access_tags');
  if (tagColumns.size > 0 && !tagColumns.has('source')) {
    db.exec("ALTER TABLE access_tags ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'");
    db.exec("ALTER TABLE access_tags ADD COLUMN external_id TEXT NOT NULL DEFAULT ''");
    db.exec("ALTER TABLE access_tags ADD COLUMN cardholder TEXT NOT NULL DEFAULT ''");
    db.exec('ALTER TABLE access_tags ADD COLUMN synced_at INTEGER');
    log.info('migrated: access_tags provider columns');
  }

  // A token names the epoch it was signed under, so a password change can
  // invalidate every session issued before it.
  const userColumns = columns('users');
  if (userColumns.size > 0 && !userColumns.has('token_epoch')) {
    db.exec('ALTER TABLE users ADD COLUMN token_epoch INTEGER NOT NULL DEFAULT 0');
    log.info('migrated: users.token_epoch');
  }

  // Cameras carry a position so a sighting can retask an aircraft to it.
  if (!cameraColumns.has('latitude')) {
    db.exec('ALTER TABLE cameras ADD COLUMN latitude REAL NOT NULL DEFAULT 0');
    db.exec('ALTER TABLE cameras ADD COLUMN longitude REAL NOT NULL DEFAULT 0');
    log.info('migrated: cameras.latitude, cameras.longitude');
  }
}

type Param = string | number | bigint | null | Uint8Array;

/** node:sqlite hands back null-prototype rows; copy them into plain objects. */
function plain<T>(row: unknown): T {
  return { ...(row as object) } as T;
}

export function all<T>(sql: string, ...params: Param[]): T[] {
  return db.prepare(sql).all(...params).map((row) => plain<T>(row));
}

export function get<T>(sql: string, ...params: Param[]): T | undefined {
  const row = db.prepare(sql).get(...params);
  return row === undefined ? undefined : plain<T>(row);
}

export function run(sql: string, ...params: Param[]): { changes: number; lastInsertRowid: number } {
  const result = db.prepare(sql).run(...params);
  return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) };
}

export function transaction<T>(work: () => T): T {
  db.exec('BEGIN');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export const bool = (value: unknown): number => (value ? 1 : 0);

export function readSetting(key: string, fallback: string): string {
  return get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key)?.value ?? fallback;
}

export function writeSetting(key: string, value: string): void {
  run(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key,
    value,
  );
}
