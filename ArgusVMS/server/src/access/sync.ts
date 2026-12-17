import { getGate, recordTagRead, reconcileProviderCredentials } from '../domain/gates.js';
import { createEvent } from '../domain/events.js';
import { recordAudit } from '../domain/users.js';
import { bus } from '../events/bus.js';
import { logger } from '../util/log.js';
import { MINUTE } from '../util/time.js';
import type { AccessProvider, ProviderEvent } from './provider.js';
import { lenelProvider, readLenelConfig } from './providers/lenel.js';
import { gateForReader, noteReader, readState, writeState } from './state.js';

const log = logger('access-sync');

/** Events already ingested, so a provider replaying its feed is harmless. */
const seenEvents = new Set<string>();
const SEEN_LIMIT = 5000;

let pollTimer: NodeJS.Timeout | null = null;
let syncTimer: NodeJS.Timeout | null = null;
let polling = false;

export function providers(): AccessProvider[] {
  return [lenelProvider];
}

export function providerById(id: string): AccessProvider | undefined {
  return providers().find((provider) => provider.id === id);
}

/**
 * Reconcile the credential register against what the access control system
 * holds. Run on a timer and on demand.
 */
export async function syncCredentials(provider: AccessProvider, by?: { id: string; username: string }): Promise<{
  added: number; updated: number; deactivated: number; readers: number;
}> {
  const credentials = await provider.credentials();
  const result = reconcileProviderCredentials(provider.id, credentials);

  const readers = await provider.readers();
  for (const reader of readers) noteReader(provider.id, reader.externalId, reader.name);

  writeState(provider.id, {
    lastSyncAt: Date.now(),
    healthy: true,
    lastError: '',
    detail: `${credentials.length} credential(s), ${readers.length} reader(s)`,
  });

  recordAudit({
    userId: by?.id ?? null,
    username: by?.username ?? 'system',
    action: 'access.sync',
    target: provider.id,
    detail: `${result.added} added, ${result.updated} updated, ${result.deactivated} deactivated, `
      + `${readers.length} reader(s)`,
  });
  log.info(
    `${provider.label}: ${result.added} added, ${result.updated} updated, `
    + `${result.deactivated} deactivated, ${readers.length} reader(s)`,
  );
  return { ...result, readers: readers.length };
}

/**
 * Turn one access control event into what this system does about it.
 *
 * A granted read at a mapped gate becomes a tag read, which is what the plate
 * correlation looks for — so a vehicle that badges in properly no longer looks
 * like a breach. A denial or a forced door becomes an alarm in its own right,
 * and a forced door is the strongest breach signal there is: nobody presented
 * anything at all.
 */
export function ingestEvent(provider: AccessProvider, event: ProviderEvent): void {
  if (seenEvents.has(event.externalId)) return;
  seenEvents.add(event.externalId);
  if (seenEvents.size > SEEN_LIMIT) {
    // Cheap eviction: the set only guards against a provider replaying its
    // recent feed, so dropping the oldest half costs nothing.
    const keep = [...seenEvents].slice(-SEEN_LIMIT / 2);
    seenEvents.clear();
    for (const id of keep) seenEvents.add(id);
  }

  const gateId = gateForReader(provider.id, event.readerExternalId);
  const gate = gateId ? getGate(gateId) : undefined;

  if (event.kind === 'granted') {
    if (gate && event.tagId) {
      recordTagRead({
        gateId: gate.id,
        tagId: event.tagId,
        at: event.at,
        valid: true,
        reason: `granted by ${provider.label}`,
      });
    }
    return;
  }

  const severity = event.kind === 'forced' ? 'alarm'
    : event.kind === 'denied' || event.kind === 'unknown-badge' ? 'warning'
      : 'info';

  const type = event.kind === 'forced' ? 'gate.forced'
    : event.kind === 'denied' ? 'gate.denied'
      : event.kind === 'unknown-badge' ? 'gate.tag.rejected'
        : event.kind === 'held' ? 'gate.held' : 'access.event';

  const where = gate?.name ?? event.readerName ?? 'an unmapped reader';
  const who = event.cardholder ? ` (${event.cardholder})` : '';

  const created = createEvent({
    cameraId: gate?.cameraId ?? null,
    type,
    severity,
    startedAt: event.at,
    endedAt: event.at,
    message: `${event.description || event.kind} at ${where}${who}`,
    meta: {
      provider: provider.id,
      gateId: gate?.id ?? null,
      gateName: gate?.name ?? '',
      readerId: event.readerExternalId,
      readerName: event.readerName,
      tagId: event.tagId,
      cardholder: event.cardholder,
      // A mapped gate carries a position, which is what lets a forced door
      // propose a flight the same way a plate breach does.
      ...(gate ? { latitude: gate.latitude, longitude: gate.longitude } : {}),
    },
  });
  bus.emit('event.new', created);

  if (event.kind === 'denied' && gate && event.tagId) {
    recordTagRead({
      gateId: gate.id,
      tagId: event.tagId,
      at: event.at,
      valid: false,
      reason: event.description || 'denied by the access control system',
    });
  }
}

async function poll(): Promise<void> {
  if (polling) return;
  polling = true;
  try {
    for (const provider of providers()) {
      if (!provider.configured()) continue;
      const config = readLenelConfig();
      if (provider.id === 'lenel' && !config.enabled) continue;

      const state = readState(provider.id);
      try {
        const { events, cursor } = await provider.events(state.cursor);
        for (const event of events) ingestEvent(provider, event);
        writeState(provider.id, {
          cursor,
          healthy: true,
          lastError: '',
          lastEventAt: events.length > 0 ? events[events.length - 1]!.at : state.lastEventAt,
          detail: events.length > 0 ? `${events.length} event(s) in the last poll` : state.detail,
        });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        writeState(provider.id, { healthy: false, lastError: detail, detail });
        log.warn(`${provider.label}: ${detail}`);
      }
    }
  } finally {
    polling = false;
  }
}

async function scheduledSync(): Promise<void> {
  for (const provider of providers()) {
    if (!provider.configured()) continue;
    if (provider.id === 'lenel' && !readLenelConfig().enabled) continue;
    try {
      await syncCredentials(provider);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      writeState(provider.id, { healthy: false, lastError: detail, detail });
      log.warn(`${provider.label} sync failed: ${detail}`);
    }
  }
}

export function startAccessSync(): void {
  const config = readLenelConfig();
  pollTimer = setInterval(() => { void poll(); }, Math.max(2, config.pollSeconds) * 1000);
  syncTimer = setInterval(() => { void scheduledSync(); }, Math.max(1, config.syncMinutes) * MINUTE);

  if (config.enabled && lenelProvider.configured()) {
    void scheduledSync();
    log.info('access control synchronisation started');
  } else {
    log.info('no access control provider is configured; the webhook remains available');
  }
}

export function stopAccessSync(): void {
  if (pollTimer) clearInterval(pollTimer);
  if (syncTimer) clearInterval(syncTimer);
  pollTimer = null;
  syncTimer = null;
}

/**
 * Settings changed under a running server: rebuild the timers so a new poll
 * interval takes effect without a restart, and pick the link up straight away
 * if it has just been switched on.
 */
export function restartAccessSync(): void {
  stopAccessSync();
  startAccessSync();
}

/** Test seam and manual trigger. */
export const pollNow = poll;
