import { Router } from 'express';
import { z } from 'zod';
import { handle, requireAuth } from '../auth/middleware.js';
import { hashPassword, passwordProblem, verifyPassword } from '../auth/password.js';
import { PERMISSIONS, PERMISSION_LABELS } from '../auth/permissions.js';
import { config } from '../config.js';
import { issueToken, verifyToken } from '../auth/tokens.js';
import { run } from '../db/index.js';
import {
  bumpTokenEpoch, getRole, getUserRowByUsername, markLogin, recordAudit, revokeToken,
} from '../domain/users.js';
import { badRequest, unauthorized } from '../util/errors.js';

export const authRouter = Router();

const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

/** Failed logins are slowed per-username so the API cannot be ground through. */
const failures = new Map<string, { count: number; until: number }>();

function throttle(username: string): void {
  const entry = failures.get(username.toLowerCase());
  if (entry && entry.until > Date.now()) {
    throw badRequest(`Too many failed attempts. Try again in ${Math.ceil((entry.until - Date.now()) / 1000)}s.`);
  }
}

function noteFailure(username: string): void {
  const key = username.toLowerCase();
  const entry = failures.get(key) ?? { count: 0, until: 0 };
  entry.count += 1;
  if (entry.count >= 5) {
    entry.until = Date.now() + Math.min(300, 2 ** (entry.count - 4) * 5) * 1000;
  }
  failures.set(key, entry);
}

authRouter.post('/login', handle(async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('Username and password are required.');
  const { username, password } = parsed.data;

  throttle(username);
  const user = getUserRowByUsername(username);
  const ip = req.ip ?? '';

  if (!user || user.disabled === 1 || !verifyPassword(password, user.password_hash, user.password_salt)) {
    noteFailure(username);
    recordAudit({ username, action: 'auth.login.failed', ip });
    throw unauthorized('Incorrect username or password.');
  }
  failures.delete(username.toLowerCase());

  const role = getRole(user.role_id);
  if (!role) throw unauthorized('Your account has no role assigned.');

  const { token, expiresAt } = issueToken({
    sub: user.id, username: user.username, roleId: role.id, epoch: user.token_epoch,
  });
  markLogin(user.id);
  recordAudit({ userId: user.id, username: user.username, action: 'auth.login', ip });

  res.cookie('argus_token', token, {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: expiresAt - Date.now(),
  });
  res.json({
    token,
    expiresAt,
    user: {
      id: user.id,
      username: user.username,
      displayName: user.display_name,
      email: user.email,
      roleId: role.id,
      roleName: role.name,
      mustChange: user.must_change === 1,
    },
    permissions: role.permissions,
  });
}));

authRouter.post('/logout', requireAuth, handle(async (req, res) => {
  // Clearing the cookie only forgets the token on this device; the token
  // itself has to be withdrawn, or it keeps working until it expires.
  const claims = verifyToken(req.auth!.token);
  if (claims) {
    const expiresAt = Date.now() + config.tokenTtlSeconds * 1000;
    revokeToken(claims.jti, claims.sub, expiresAt);
  }
  recordAudit({ userId: req.auth!.userId, username: req.auth!.username, action: 'auth.logout', ip: req.ip ?? '' });
  res.clearCookie('argus_token');
  res.json({ ok: true });
}));

/** Ends every session this account holds, not just the one asking. */
authRouter.post('/me/logout-everywhere', requireAuth, handle(async (req, res) => {
  const epoch = bumpTokenEpoch(req.auth!.userId);
  recordAudit({
    userId: req.auth!.userId, username: req.auth!.username,
    action: 'auth.logout.all', detail: `epoch ${epoch}`, ip: req.ip ?? '',
  });
  res.clearCookie('argus_token');
  res.json({ ok: true });
}));

authRouter.get('/me', requireAuth, handle(async (req, res) => {
  const auth = req.auth!;
  res.json({
    user: {
      id: auth.userId,
      username: auth.username,
      displayName: auth.displayName,
      roleId: auth.roleId,
      roleName: auth.roleName,
    },
    permissions: auth.permissions,
    cameraScope: auth.cameraScope ? [...auth.cameraScope] : null,
  });
}));

const passwordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(1),
});

authRouter.post('/me/password', requireAuth, handle(async (req, res) => {
  const parsed = passwordSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('Current and new password are required.');

  const user = getUserRowByUsername(req.auth!.username);
  if (!user) throw unauthorized();
  if (!verifyPassword(parsed.data.currentPassword, user.password_hash, user.password_salt)) {
    throw badRequest('Current password is incorrect.');
  }
  const problem = passwordProblem(parsed.data.newPassword);
  if (problem) throw badRequest(problem);

  const { hash, salt } = hashPassword(parsed.data.newPassword);
  // The epoch moves with the password, so sessions opened with the old one
  // stop being accepted — including this one. The client signs in again.
  run(
    `UPDATE users SET password_hash = ?, password_salt = ?, must_change = 0,
      token_epoch = token_epoch + 1 WHERE id = ?`,
    hash, salt, user.id,
  );
  recordAudit({ userId: user.id, username: user.username, action: 'auth.password.changed', ip: req.ip ?? '' });
  res.clearCookie('argus_token');
  res.json({ ok: true, reauthenticate: true });
}));

authRouter.get('/permissions', requireAuth, handle(async (_req, res) => {
  res.json(PERMISSIONS.map((permission) => ({ id: permission, label: PERMISSION_LABELS[permission] })));
}));
