import { randomBytes } from 'node:crypto';
import { all, get, run } from './index.js';
import { createWatchlist, createEntry } from '../domain/analytics.js';
import { createCamera, createTag, listTags } from '../domain/cameras.js';
import { createDrone } from '../domain/drones.js';
import { createGate, createTag as registerAccessTag } from '../domain/gates.js';
import { destination } from '../util/geo.js';
import { DAY } from '../util/time.js';

/**
 * A fictional site, laid out around one origin so the map has something to
 * draw. Every position below is an offset from it in metres and bearing, which
 * keeps the layout readable and lets the whole site be moved by editing one
 * pair of numbers.
 */
const SITE_ORIGIN = { latitude: 51.4800, longitude: -0.6100 };
const at = (bearing: number, metres: number) => destination(SITE_ORIGIN, bearing, metres);
import { countUsers, createUser, ensureBuiltinRoles, getRoleByName } from '../domain/users.js';
import { logger } from '../util/log.js';

const log = logger('seed');

/**
 * First-boot bootstrap. Roles always exist; an administrator is created if
 * there is nobody at all, with a generated password printed once unless
 * ARGUS_ADMIN_PASSWORD says otherwise.
 */
export function bootstrap(): void {
  ensureBuiltinRoles();

  if (countUsers() > 0) return;

  const admin = getRoleByName('Administrator');
  if (!admin) throw new Error('Administrator role is missing');

  const password = process.env.ARGUS_ADMIN_PASSWORD ?? `${randomBytes(9).toString('base64url')}Aa1`;
  createUser({
    username: process.env.ARGUS_ADMIN_USER ?? 'admin',
    displayName: 'System Administrator',
    password,
    roleId: admin.id,
    mustChange: !process.env.ARGUS_ADMIN_PASSWORD,
  });

  log.warn('─'.repeat(64));
  log.warn(`Created administrator "${process.env.ARGUS_ADMIN_USER ?? 'admin'}"`);
  if (!process.env.ARGUS_ADMIN_PASSWORD) {
    log.warn(`Password: ${password}`);
    log.warn('This is shown once. Change it after signing in.');
  }
  log.warn('─'.repeat(64));
}

/** Simulated cameras so the whole system can be exercised without hardware. */
export function seedDemo(): void {
  if (all<{ id: string }>('SELECT id FROM cameras LIMIT 1').length > 0) {
    log.info('cameras already exist, skipping demo seed');
    return;
  }

  const groups = ['Building A', 'Building B', 'Perimeter'];
  const tagIds = new Map<string, string>();
  for (const name of groups) {
    const existing = listTags().find((tag) => tag.name === name);
    tagIds.set(name, existing?.id ?? createTag(name, 'group', null).id);
  }

  interface DemoCamera {
    name: string;
    location: string;
    group: string;
    ptz: boolean;
    mode: 'continuous' | 'motion';
    /** Simulated scene descriptor; vehicle scenes carry a readable plate. */
    scene?: string;
    plates?: boolean;
    /** Bearing and distance from the site origin, for the map. */
    position?: { bearing: number; metres: number };
  }

  const demo: DemoCamera[] = [
    {
      name: 'Lobby North', location: 'Building A · Ground', group: 'Building A', ptz: false,
      mode: 'continuous', position: { bearing: 300, metres: 60 },
    },
    {
      name: 'Lobby South', location: 'Building A · Ground', group: 'Building A', ptz: true,
      mode: 'continuous', position: { bearing: 250, metres: 70 },
    },
    {
      name: 'Loading Bay', location: 'Building A · Rear', group: 'Building A', ptz: true,
      mode: 'motion', position: { bearing: 210, metres: 95 },
    },
    {
      name: 'Stairwell 2', location: 'Building B · Level 3', group: 'Building B', ptz: false,
      mode: 'motion', position: { bearing: 20, metres: 80 },
    },
    {
      name: 'Server Room', location: 'Building B · Basement', group: 'Building B', ptz: false,
      mode: 'continuous', position: { bearing: 45, metres: 90 },
    },
    // The same vehicle passes the gate and then the car park, which is what
    // gives the aircraft somewhere to be retasked to.
    {
      name: 'Gate Entry', location: 'Perimeter · Barrier', group: 'Perimeter', ptz: false, mode: 'continuous',
      scene: 'sim:scene=vehicle&plate=7ABC123', plates: true,
      position: { bearing: 135, metres: 130 },
    },
    {
      name: 'Car Park East', location: 'Perimeter', group: 'Perimeter', ptz: true, mode: 'continuous',
      scene: 'sim:scene=vehicle&plate=7ABC123', plates: true,
      position: { bearing: 70, metres: 240 },
    },
  ];

  const cameraIds = new Map<string, string>();
  for (const entry of demo) {
    const camera = createCamera({
      name: entry.name,
      location: entry.location,
      description: 'Simulated source for demonstration.',
      sourceKind: 'simulated',
      sourceUrl: entry.scene ?? '',
      recordingMode: entry.mode,
      retentionDays: 3,
      motionEnabled: true,
      motionSensitivity: 60,
      ptzKind: entry.ptz ? 'simulated' : 'none',
      // Plate reading is on for the forecourt cameras. Face recognition is not
      // switched on anywhere by the seed: it needs a deliberate decision.
      analytics: entry.plates ? { plate: { enabled: true, grammar: 'free' } } : {},
      ...(entry.position ? at(entry.position.bearing, entry.position.metres) : {}),
      tags: [tagIds.get(entry.group)!],
    });
    cameraIds.set(entry.name, camera.id);
    log.info(`seeded ${camera.name}${entry.plates ? ' (plate reading on)' : ''}`);
  }

  const watchlist = createWatchlist({
    name: 'Barred vehicles',
    kind: 'plate',
    purpose: 'Vehicles refused entry to the site by the facilities manager.',
    severity: 'alarm',
    createdBy: null,
  });
  createEntry({
    watchlistId: watchlist.id,
    label: 'Demo — barred contractor van',
    plate: '7ABC123',
    notes: 'Seeded so the demonstration produces a watchlist hit.',
    authority: 'demo seed',
    expiresAt: Date.now() + 30 * DAY,
    createdBy: null,
  });
  log.info('seeded plate watchlist "Barred vehicles" with one entry');

  // The gate the tag readers are on, and the aircraft that can be sent to it.
  const gate = createGate({
    name: 'Main Gate',
    cameraId: cameraIds.get('Gate Entry') ?? null,
    ...at(135, 130),
    tagWindowSeconds: 20,
  });
  registerAccessTag({
    tagId: 'TAG-4471',
    label: 'Contractor van — MKX4471',
    plate: 'MKX4471',
    expiresAt: Date.now() + 180 * DAY,
  });
  log.info(`seeded ${gate.name} with one registered tag`);

  const drone = createDrone({
    name: 'Patrol 1',
    adapter: 'simulator',
    home: SITE_ORIGIN,
    limits: {
      maxRangeM: 500,
      cruiseAltitudeM: 50,
      cruiseSpeedMs: 15,
      enduranceSeconds: 1200,
      reservePercent: 30,
      maxMissionSeconds: 600,
    },
  });
  log.info(`seeded aircraft ${drone.name} docked at the site origin`);
}

const invokedDirectly = process.argv[1]?.includes('seed');
if (invokedDirectly) {
  bootstrap();
  seedDemo();
  const users = get<{ n: number }>('SELECT COUNT(*) AS n FROM users')?.n ?? 0;
  const cameras = get<{ n: number }>('SELECT COUNT(*) AS n FROM cameras')?.n ?? 0;
  run("INSERT INTO settings (key, value) VALUES ('seeded_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    String(Date.now()));
  log.info(`seed complete: ${users} user(s), ${cameras} camera(s)`);
}
