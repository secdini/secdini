import { all, bool, get, run } from '../db/index.js';
import { hashPassword } from '../auth/password.js';
import { BUILTIN_ROLES } from '../auth/permissions.js';
import { newId } from '../util/ids.js';
import type { Role, User } from './types.js';

interface RoleRow {
  id: string;
  name: string;
  description: string;
  permissions: string;
  tag_scope: string;
  builtin: number;
}

interface UserRow {
  id: string;
  username: string;
  display_name: string;
  email: string;
  password_hash: string;
  password_salt: string;
  role_id: string;
  disabled: number;
  must_change: number;
  created_at: number;
  last_login_at: number | null;
}

function parseList(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

function mapRole(row: RoleRow, userCount?: number): Role {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    permissions: parseList(row.permissions),
    tagScope: parseList(row.tag_scope),
    builtin: row.builtin === 1,
    ...(userCount === undefined ? {} : { userCount }),
  };
}

function mapUser(row: UserRow, roleName?: string): User {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    email: row.email,
    roleId: row.role_id,
    ...(roleName === undefined ? {} : { roleName }),
    disabled: row.disabled === 1,
    mustChange: row.must_change === 1,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
  };
}

export function listRoles(): Role[] {
  const counts = new Map<string, number>();
  for (const row of all<{ role_id: string; n: number }>(
    'SELECT role_id, COUNT(*) AS n FROM users GROUP BY role_id',
  )) counts.set(row.role_id, row.n);
  return all<RoleRow>('SELECT * FROM roles ORDER BY builtin DESC, name COLLATE NOCASE')
    .map((row) => mapRole(row, counts.get(row.id) ?? 0));
}

export function getRole(id: string): Role | undefined {
  const row = get<RoleRow>('SELECT * FROM roles WHERE id = ?', id);
  return row ? mapRole(row) : undefined;
}

export function getRoleByName(name: string): Role | undefined {
  const row = get<RoleRow>('SELECT * FROM roles WHERE name = ?', name);
  return row ? mapRole(row) : undefined;
}

export function createRole(input: {
  name: string;
  description?: string;
  permissions: string[];
  tagScope?: string[];
}): Role {
  const id = newId('role');
  run(
    'INSERT INTO roles (id, name, description, permissions, tag_scope, builtin, created_at) VALUES (?,?,?,?,?,0,?)',
    id,
    input.name,
    input.description ?? '',
    JSON.stringify(input.permissions),
    JSON.stringify(input.tagScope ?? []),
    Date.now(),
  );
  return getRole(id)!;
}

export function updateRole(
  id: string,
  input: { name?: string; description?: string; permissions?: string[]; tagScope?: string[] },
): Role | undefined {
  const existing = getRole(id);
  if (!existing) return undefined;
  run(
    'UPDATE roles SET name = ?, description = ?, permissions = ?, tag_scope = ? WHERE id = ?',
    input.name ?? existing.name,
    input.description ?? existing.description,
    JSON.stringify(input.permissions ?? existing.permissions),
    JSON.stringify(input.tagScope ?? existing.tagScope),
    id,
  );
  return getRole(id);
}

export function deleteRole(id: string): boolean {
  return run('DELETE FROM roles WHERE id = ? AND builtin = 0', id).changes > 0;
}

export function listUsers(): User[] {
  const roles = new Map(listRoles().map((role) => [role.id, role.name]));
  return all<UserRow>('SELECT * FROM users ORDER BY username COLLATE NOCASE')
    .map((row) => mapUser(row, roles.get(row.role_id) ?? 'Unknown'));
}

export function getUser(id: string): User | undefined {
  const row = get<UserRow>('SELECT * FROM users WHERE id = ?', id);
  if (!row) return undefined;
  return mapUser(row, getRole(row.role_id)?.name);
}

export function getUserRowByUsername(username: string): UserRow | undefined {
  return get<UserRow>('SELECT * FROM users WHERE username = ?', username);
}

export function getUserRow(id: string): UserRow | undefined {
  return get<UserRow>('SELECT * FROM users WHERE id = ?', id);
}

export function countUsers(): number {
  return get<{ n: number }>('SELECT COUNT(*) AS n FROM users')?.n ?? 0;
}

export function createUser(input: {
  username: string;
  displayName?: string;
  email?: string;
  password: string;
  roleId: string;
  mustChange?: boolean;
}): User {
  const id = newId('usr');
  const { hash, salt } = hashPassword(input.password);
  run(
    `INSERT INTO users (id, username, display_name, email, password_hash, password_salt, role_id,
      disabled, must_change, created_at) VALUES (?,?,?,?,?,?,?,0,?,?)`,
    id,
    input.username,
    input.displayName ?? input.username,
    input.email ?? '',
    hash,
    salt,
    input.roleId,
    bool(input.mustChange ?? false),
    Date.now(),
  );
  return getUser(id)!;
}

export function updateUser(
  id: string,
  input: { displayName?: string; email?: string; roleId?: string; disabled?: boolean; password?: string },
): User | undefined {
  const existing = getUserRow(id);
  if (!existing) return undefined;
  const sets: string[] = [];
  const params: Array<string | number> = [];
  if (input.displayName !== undefined) { sets.push('display_name = ?'); params.push(input.displayName); }
  if (input.email !== undefined) { sets.push('email = ?'); params.push(input.email); }
  if (input.roleId !== undefined) { sets.push('role_id = ?'); params.push(input.roleId); }
  if (input.disabled !== undefined) { sets.push('disabled = ?'); params.push(bool(input.disabled)); }
  if (input.password) {
    const { hash, salt } = hashPassword(input.password);
    sets.push('password_hash = ?', 'password_salt = ?', 'must_change = 0');
    params.push(hash, salt);
  }
  if (sets.length > 0) run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, ...params, id);
  return getUser(id);
}

export function deleteUser(id: string): boolean {
  return run('DELETE FROM users WHERE id = ?', id).changes > 0;
}

export function markLogin(id: string): void {
  run('UPDATE users SET last_login_at = ? WHERE id = ?', Date.now(), id);
}

export function ensureBuiltinRoles(): void {
  for (const role of BUILTIN_ROLES) {
    const existing = getRoleByName(role.name);
    if (existing) {
      // Built-in roles are defined by the code, not the database, so a release
      // that adds a permission grants it rather than leaving the role stale.
      const current = JSON.stringify(existing.permissions);
      const wanted = JSON.stringify(role.permissions);
      if (current !== wanted) {
        run('UPDATE roles SET permissions = ?, description = ? WHERE id = ?',
          wanted, role.description, existing.id);
      }
      continue;
    }
    run(
      'INSERT INTO roles (id, name, description, permissions, tag_scope, builtin, created_at) VALUES (?,?,?,?,?,1,?)',
      newId('role'),
      role.name,
      role.description,
      JSON.stringify(role.permissions),
      '[]',
      Date.now(),
    );
  }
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

export function recordAudit(entry: {
  userId?: string | null;
  username?: string;
  action: string;
  target?: string;
  detail?: string;
  ip?: string;
}): void {
  run(
    'INSERT INTO audit (at, user_id, username, action, target, detail, ip) VALUES (?,?,?,?,?,?,?)',
    Date.now(),
    entry.userId ?? null,
    entry.username ?? '',
    entry.action,
    entry.target ?? '',
    entry.detail ?? '',
    entry.ip ?? '',
  );
}

export function listAudit(limit: number, before?: number): AuditEntry[] {
  const rows = before
    ? all<Record<string, never>>('SELECT * FROM audit WHERE at < ? ORDER BY at DESC LIMIT ?', before, limit)
    : all<Record<string, never>>('SELECT * FROM audit ORDER BY at DESC LIMIT ?', limit);
  return rows.map((row) => {
    const r = row as unknown as {
      id: number; at: number; user_id: string | null; username: string;
      action: string; target: string; detail: string; ip: string;
    };
    return {
      id: r.id, at: r.at, userId: r.user_id, username: r.username,
      action: r.action, target: r.target, detail: r.detail, ip: r.ip,
    };
  });
}
