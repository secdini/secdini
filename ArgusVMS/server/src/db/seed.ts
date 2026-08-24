import { randomBytes } from 'node:crypto';
import { all, get, run } from './index.js';
import { createCamera, createTag, listTags } from '../domain/cameras.js';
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

  const demo: Array<{ name: string; location: string; group: string; ptz: boolean; mode: 'continuous' | 'motion' }> = [
    { name: 'Lobby North', location: 'Building A · Ground', group: 'Building A', ptz: false, mode: 'continuous' },
    { name: 'Lobby South', location: 'Building A · Ground', group: 'Building A', ptz: true, mode: 'continuous' },
    { name: 'Loading Bay', location: 'Building A · Rear', group: 'Building A', ptz: true, mode: 'motion' },
    { name: 'Stairwell 2', location: 'Building B · Level 3', group: 'Building B', ptz: false, mode: 'motion' },
    { name: 'Server Room', location: 'Building B · Basement', group: 'Building B', ptz: false, mode: 'continuous' },
    { name: 'Car Park East', location: 'Perimeter', group: 'Perimeter', ptz: true, mode: 'continuous' },
  ];

  for (const entry of demo) {
    const camera = createCamera({
      name: entry.name,
      location: entry.location,
      description: 'Simulated source for demonstration.',
      sourceKind: 'simulated',
      recordingMode: entry.mode,
      retentionDays: 3,
      motionEnabled: true,
      motionSensitivity: 60,
      ptzKind: entry.ptz ? 'simulated' : 'none',
      tags: [tagIds.get(entry.group)!],
    });
    log.info(`seeded ${camera.name}`);
  }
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
