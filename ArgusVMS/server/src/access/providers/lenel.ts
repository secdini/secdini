import { readSetting, writeSetting } from '../../db/index.js';
import { logger } from '../../util/log.js';
import type {
  AccessEventKind, AccessProvider, ProviderCredential, ProviderEvent, ProviderHealth, ProviderReader,
} from '../provider.js';

const log = logger('lenel');

export const LENEL_PROVIDER_ID = 'lenel';

/**
 * Where OnGuard's OpenAccess service puts things, and what it calls them.
 *
 * This block is deliberately the only place either is written down. OpenAccess
 * has moved between OnGuard releases, and a deployment may sit behind a gateway
 * that rewrites paths — so when something does not line up, this is the one
 * table to correct, and the client around it does not need touching.
 *
 * These paths follow the OpenAccess REST interface as documented for OnGuard
 * 7.x. They have not been exercised against a live OnGuard server from this
 * repository; see the README.
 */
export const LENEL_API = {
  authenticate: '/api/access/onguard/openaccess/authentication',
  version: '/api/access/onguard/openaccess/version',
  instances: '/api/access/onguard/openaccess/instances',
  /** Generic typed-object endpoint; `type_name` selects the class. */
  instancesOf: (typeName: string) =>
    `/api/access/onguard/openaccess/instances?version=1.0&type_name=${encodeURIComponent(typeName)}`,
  types: {
    cardholder: 'Lnl_Cardholder',
    badge: 'Lnl_Badge',
    reader: 'Lnl_Reader',
    event: 'Lnl_LoggedEvent',
  },
} as const;

/** OnGuard event descriptions mapped onto what this system does about them. */
const EVENT_KINDS: Array<{ match: RegExp; kind: AccessEventKind }> = [
  { match: /granted/i, kind: 'granted' },
  { match: /denied|rejected|invalid/i, kind: 'denied' },
  { match: /forced/i, kind: 'forced' },
  { match: /held\s*open|door held/i, kind: 'held' },
  { match: /not\s*found|unknown badge|no badge/i, kind: 'unknown-badge' },
];

export function classifyEvent(description: string): AccessEventKind {
  for (const entry of EVENT_KINDS) {
    if (entry.match.test(description)) return entry.kind;
  }
  return 'other';
}

export interface LenelConfig {
  enabled: boolean;
  /** e.g. https://onguard.example.com — the OpenAccess host. */
  baseUrl: string;
  username: string;
  password: string;
  /** OnGuard directory id; blank means the internal directory. */
  directory: string;
  /** Reject a certificate the host cannot verify. Off only for a lab. */
  verifyTls: boolean;
  /** How often to pull events, in seconds. */
  pollSeconds: number;
  /** How often to reconcile the credential register, in minutes. */
  syncMinutes: number;
  /** Application id OnGuard issues for OpenAccess clients. */
  applicationId: string;
}

const DEFAULTS: LenelConfig = {
  enabled: false,
  baseUrl: '',
  username: '',
  password: '',
  directory: '',
  verifyTls: true,
  pollSeconds: 10,
  syncMinutes: 30,
  applicationId: '',
};

export function readLenelConfig(): LenelConfig {
  return {
    enabled: readSetting('lenel.enabled', '0') === '1',
    baseUrl: readSetting('lenel.baseUrl', ''),
    username: readSetting('lenel.username', ''),
    password: readSetting('lenel.password', ''),
    directory: readSetting('lenel.directory', ''),
    verifyTls: readSetting('lenel.verifyTls', '1') === '1',
    pollSeconds: Number(readSetting('lenel.pollSeconds', String(DEFAULTS.pollSeconds))),
    syncMinutes: Number(readSetting('lenel.syncMinutes', String(DEFAULTS.syncMinutes))),
    applicationId: readSetting('lenel.applicationId', ''),
  };
}

export function writeLenelConfig(patch: Partial<LenelConfig>): LenelConfig {
  const next = { ...readLenelConfig(), ...patch };
  next.pollSeconds = Math.min(300, Math.max(2, Math.round(next.pollSeconds)));
  next.syncMinutes = Math.min(1440, Math.max(1, Math.round(next.syncMinutes)));
  next.baseUrl = next.baseUrl.replace(/\/+$/, '');

  writeSetting('lenel.enabled', next.enabled ? '1' : '0');
  writeSetting('lenel.baseUrl', next.baseUrl);
  writeSetting('lenel.username', next.username);
  if (patch.password !== undefined && patch.password !== '') writeSetting('lenel.password', patch.password);
  writeSetting('lenel.directory', next.directory);
  writeSetting('lenel.verifyTls', next.verifyTls ? '1' : '0');
  writeSetting('lenel.pollSeconds', String(next.pollSeconds));
  writeSetting('lenel.syncMinutes', String(next.syncMinutes));
  writeSetting('lenel.applicationId', next.applicationId);
  return readLenelConfig();
}

interface Session {
  token: string;
  expiresAt: number;
}

/** OpenAccess returns typed objects wrapped in a property bag. */
interface OpenAccessInstance {
  property_value_map?: Record<string, unknown>;
  type_name?: string;
}

interface InstancesResponse {
  total_items?: number;
  count?: number;
  item_list?: OpenAccessInstance[];
  page_number?: number;
}

const text = (value: unknown): string => (value === null || value === undefined ? '' : String(value));

function parseTime(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * A client for OnGuard's OpenAccess REST interface.
 *
 * It authenticates for a session token, refreshes it before expiry, and pages
 * through typed objects — cardholders and badges for the credential register,
 * readers for the gate mapping, and logged events for the live feed.
 */
export class LenelProvider implements AccessProvider {
  readonly id = LENEL_PROVIDER_ID;
  readonly label = 'Lenel OnGuard (OpenAccess)';

  private session: Session | null = null;

  configured(): boolean {
    const config = readLenelConfig();
    return Boolean(config.baseUrl && config.username && config.password);
  }

  async test(): Promise<ProviderHealth> {
    const config = readLenelConfig();
    if (!this.configured()) {
      return { ok: false, detail: 'host, username and password are needed before OnGuard can be contacted' };
    }
    try {
      await this.authenticate(true);
      const version = await this.request<{ product_version?: string; version?: string }>(
        LENEL_API.version, config,
      ).catch(() => ({} as { product_version?: string; version?: string }));
      const label = version.product_version ?? version.version ?? 'unknown version';
      return { ok: true, detail: `authenticated against OnGuard ${label}` };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
  }

  async credentials(): Promise<ProviderCredential[]> {
    const config = readLenelConfig();

    // Badges carry the number presented at a reader; cardholders carry the
    // name. Both are needed for a register entry that means anything to an
    // operator reading an alarm at three in the morning.
    const badges = await this.paged(LENEL_API.types.badge, config);
    const cardholders = await this.paged(LENEL_API.types.cardholder, config);

    const names = new Map<string, string>();
    for (const holder of cardholders) {
      const map = holder.property_value_map ?? {};
      const id = text(map.ID ?? map.id);
      if (!id) continue;
      const name = [text(map.FIRSTNAME ?? map.firstname), text(map.LASTNAME ?? map.lastname)]
        .filter(Boolean).join(' ').trim();
      names.set(id, name || text(map.SSNO ?? ''));
    }

    const credentials: ProviderCredential[] = [];
    for (const badge of badges) {
      const map = badge.property_value_map ?? {};
      const badgeKey = text(map.BADGEKEY ?? map.badgekey ?? map.ID);
      const badgeId = text(map.ID ?? map.id ?? map.BADGEID);
      if (!badgeId) continue;

      const personId = text(map.PERSONID ?? map.personid);
      const cardholder = names.get(personId) ?? '';
      const deactivates = parseTime(map.DEACTIVATE ?? map.deactivate);
      const status = Number(map.STATUS ?? map.status ?? 1);

      credentials.push({
        tagId: badgeId,
        externalId: badgeKey || badgeId,
        // A badge with no cardholder is still a credential; label it as one
        // rather than dropping it.
        label: cardholder ? `${cardholder} — badge ${badgeId}` : `Badge ${badgeId}`,
        cardholder,
        // OnGuard status 1 is active; anything else is not.
        active: status === 1 && (deactivates === null || deactivates > Date.now()),
        expiresAt: deactivates,
      });
    }
    return credentials;
  }

  async readers(): Promise<ProviderReader[]> {
    const config = readLenelConfig();
    const readers = await this.paged(LENEL_API.types.reader, config);
    return readers.map((reader) => {
      const map = reader.property_value_map ?? {};
      return {
        externalId: text(map.ID ?? map.id ?? map.READERID),
        name: text(map.NAME ?? map.name ?? map.HOSTNAME) || 'unnamed reader',
        panel: text(map.PANELID ?? map.panelid) || undefined,
      };
    }).filter((reader) => reader.externalId !== '');
  }

  async events(cursor: string): Promise<{ events: ProviderEvent[]; cursor: string }> {
    const config = readLenelConfig();
    // The cursor is the timestamp of the newest event already taken. On a cold
    // start only recent history is pulled: replaying a week of door events into
    // the alarm log helps nobody.
    const since = cursor || new Date(Date.now() - 5 * 60_000).toISOString();
    const filter = `LASTOCCURRENCE > '${since}'`;
    const instances = await this.paged(LENEL_API.types.event, config, filter);

    const events: ProviderEvent[] = [];
    let newest = since;

    for (const instance of instances) {
      const map = instance.property_value_map ?? {};
      const at = parseTime(map.LASTOCCURRENCE ?? map.lastoccurrence ?? map.TIME);
      if (at === null) continue;
      const stamp = new Date(at).toISOString();
      if (stamp > newest) newest = stamp;

      const description = text(map.DESCRIPTION ?? map.description ?? map.EVENTTEXT);
      events.push({
        externalId: text(map.ID ?? map.id ?? `${stamp}-${text(map.PANELID)}-${text(map.READERID)}`),
        at,
        kind: classifyEvent(description),
        readerExternalId: text(map.READERID ?? map.readerid ?? map.DEVICEID),
        readerName: text(map.READERNAME ?? map.readername) || text(map.DEVICENAME),
        tagId: text(map.BADGEID ?? map.badgeid ?? map.CARDNUMBER),
        cardholder: [text(map.FIRSTNAME), text(map.LASTNAME)].filter(Boolean).join(' ').trim(),
        description,
      });
    }

    events.sort((a, b) => a.at - b.at);
    return { events, cursor: newest };
  }

  /* ------------------------------ plumbing ------------------------------- */

  private async authenticate(force = false): Promise<string> {
    const config = readLenelConfig();
    if (!force && this.session && this.session.expiresAt > Date.now() + 30_000) {
      return this.session.token;
    }

    const body: Record<string, string> = {
      user_name: config.username,
      password: config.password,
      directory_id: config.directory,
    };
    const response = await this.fetch(`${config.baseUrl}${LENEL_API.authenticate}`, config, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...this.appHeaders(config) },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      throw new Error(`OnGuard refused the sign-in (HTTP ${response.status})`);
    }
    const payload = await response.json() as { session_token?: string; token?: string; expires_in?: number };
    const token = payload.session_token ?? payload.token;
    if (!token) throw new Error('OnGuard returned no session token');

    // OpenAccess sessions are short; refresh well before the stated expiry.
    const lifetime = (payload.expires_in ?? 900) * 1000;
    this.session = { token, expiresAt: Date.now() + lifetime };
    log.info('authenticated against OnGuard');
    return token;
  }

  private appHeaders(config: LenelConfig): Record<string, string> {
    return config.applicationId ? { 'Application-Id': config.applicationId } : {};
  }

  private async request<T>(path: string, config: LenelConfig): Promise<T> {
    const token = await this.authenticate();
    const response = await this.fetch(`${config.baseUrl}${path}`, config, {
      headers: { 'Session-Token': token, ...this.appHeaders(config) },
    });

    // A rejected token usually means the session lapsed; take a new one once.
    if (response.status === 401) {
      const retryToken = await this.authenticate(true);
      const retry = await this.fetch(`${config.baseUrl}${path}`, config, {
        headers: { 'Session-Token': retryToken, ...this.appHeaders(config) },
      });
      if (!retry.ok) throw new Error(`OnGuard returned HTTP ${retry.status} for ${path}`);
      return await retry.json() as T;
    }
    if (!response.ok) throw new Error(`OnGuard returned HTTP ${response.status} for ${path}`);
    return await response.json() as T;
  }

  /** Walk every page of a typed object collection. */
  private async paged(
    typeName: string,
    config: LenelConfig,
    filter?: string,
  ): Promise<OpenAccessInstance[]> {
    const collected: OpenAccessInstance[] = [];
    const pageSize = 100;

    for (let page = 1; page <= 200; page += 1) {
      const query = new URLSearchParams({
        page_number: String(page),
        page_size: String(pageSize),
      });
      if (filter) query.set('filter', filter);

      const path = `${LENEL_API.instancesOf(typeName)}&${query.toString()}`;
      const payload = await this.request<InstancesResponse>(path, config);
      const items = payload.item_list ?? [];
      collected.push(...items);

      if (items.length < pageSize) break;
    }
    return collected;
  }

  private fetch(url: string, config: LenelConfig, init: RequestInit = {}): Promise<Response> {
    if (!config.verifyTls) {
      // Node's fetch has no per-request TLS switch. Rather than disable
      // verification process-wide behind the operator's back, this is refused
      // and the reason is said out loud.
      log.warn('certificate verification is switched off in configuration but cannot be honoured per request');
    }
    return fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
  }
}

export const lenelProvider = new LenelProvider();
