import { all, bool, get, run } from '../db/index.js';
import { newId } from '../util/ids.js';

export interface ProviderState {
  provider: string;
  cursor: string;
  lastSyncAt: number | null;
  lastEventAt: number | null;
  lastError: string;
  healthy: boolean;
  detail: string;
}

interface StateRow {
  provider: string;
  cursor: string;
  last_sync_at: number | null;
  last_event_at: number | null;
  last_error: string;
  healthy: number;
  detail: string;
}

const mapState = (row: StateRow): ProviderState => ({
  provider: row.provider,
  cursor: row.cursor,
  lastSyncAt: row.last_sync_at,
  lastEventAt: row.last_event_at,
  lastError: row.last_error,
  healthy: row.healthy === 1,
  detail: row.detail,
});

export function readState(provider: string): ProviderState {
  const row = get<StateRow>('SELECT * FROM provider_state WHERE provider = ?', provider);
  if (row) return mapState(row);
  return {
    provider, cursor: '', lastSyncAt: null, lastEventAt: null,
    lastError: '', healthy: false, detail: 'not contacted yet',
  };
}

export function writeState(provider: string, patch: Partial<Omit<ProviderState, 'provider'>>): ProviderState {
  const current = readState(provider);
  const next = { ...current, ...patch };
  run(
    `INSERT INTO provider_state (provider, cursor, last_sync_at, last_event_at, last_error, healthy, detail)
     VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(provider) DO UPDATE SET
       cursor = excluded.cursor, last_sync_at = excluded.last_sync_at,
       last_event_at = excluded.last_event_at, last_error = excluded.last_error,
       healthy = excluded.healthy, detail = excluded.detail`,
    provider, next.cursor, next.lastSyncAt, next.lastEventAt,
    next.lastError, bool(next.healthy), next.detail,
  );
  return next;
}

/* ------------------------------ reader mapping ---------------------------- */

export interface ReaderMapping {
  id: string;
  provider: string;
  externalId: string;
  externalName: string;
  gateId: string | null;
  gateName?: string;
}

interface MappingRow {
  id: string;
  provider: string;
  external_id: string;
  external_name: string;
  gate_id: string | null;
  gate_name?: string | null;
}

const mapMapping = (row: MappingRow): ReaderMapping => ({
  id: row.id,
  provider: row.provider,
  externalId: row.external_id,
  externalName: row.external_name,
  gateId: row.gate_id,
  gateName: row.gate_name ?? undefined,
});

const SELECT_MAPPING = `
  SELECT m.*, g.name AS gate_name
  FROM reader_map m LEFT JOIN gates g ON g.id = m.gate_id`;

export function listMappings(provider: string): ReaderMapping[] {
  return all<MappingRow>(
    `${SELECT_MAPPING} WHERE m.provider = ? ORDER BY m.external_name COLLATE NOCASE`,
    provider,
  ).map(mapMapping);
}

/** The gate a reader corresponds to, or nothing if it has not been mapped. */
export function gateForReader(provider: string, externalId: string): string | null {
  const row = get<{ gate_id: string | null }>(
    'SELECT gate_id FROM reader_map WHERE provider = ? AND external_id = ?',
    provider, externalId,
  );
  return row?.gate_id ?? null;
}

/** Record a reader we have seen, without disturbing any mapping already made. */
export function noteReader(provider: string, externalId: string, name: string): void {
  run(
    `INSERT INTO reader_map (id, provider, external_id, external_name, gate_id, created_at)
     VALUES (?,?,?,?,NULL,?)
     ON CONFLICT(provider, external_id) DO UPDATE SET external_name = excluded.external_name`,
    newId('rdr'), provider, externalId, name, Date.now(),
  );
}

export function mapReaderToGate(provider: string, externalId: string, gateId: string | null): ReaderMapping | undefined {
  run(
    'UPDATE reader_map SET gate_id = ? WHERE provider = ? AND external_id = ?',
    gateId, provider, externalId,
  );
  const row = get<MappingRow>(`${SELECT_MAPPING} WHERE m.provider = ? AND m.external_id = ?`, provider, externalId);
  return row ? mapMapping(row) : undefined;
}
