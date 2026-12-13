import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { visibleCameraIds } from '../domain/cameras.js';
import { getRole, getUserRow, isTokenRevoked } from '../domain/users.js';
import { forbidden, unauthorized } from '../util/errors.js';
import { hasPermission, type Permission } from './permissions.js';
import { verifyToken } from './tokens.js';

export interface AuthContext {
  userId: string;
  username: string;
  displayName: string;
  roleId: string;
  roleName: string;
  permissions: string[];
  /** null means "every camera"; otherwise the ids the role's tag scope allows. */
  cameraScope: Set<string> | null;
  token: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

/** Media elements cannot set headers, so a token may also ride in the query. */
function extractToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) return header.slice(7).trim();
  const cookie = (req as Request & { cookies?: Record<string, string> }).cookies?.argus_token;
  if (cookie) return cookie;
  const query = req.query.t;
  if (typeof query === 'string' && query.length > 0) return query;
  return null;
}

export const authenticate: RequestHandler = (req, _res, next) => {
  const token = extractToken(req);
  if (!token) return next();

  const claims = verifyToken(token);
  if (!claims) return next();

  const user = getUserRow(claims.sub);
  if (!user || user.disabled === 1) return next();

  // Two ways a still-valid signature stops being accepted: the user's epoch
  // moved on under it, or this particular token was signed out.
  if (claims.epoch !== user.token_epoch) return next();
  if (isTokenRevoked(claims.jti)) return next();

  const role = getRole(user.role_id);
  if (!role) return next();

  req.auth = {
    userId: user.id,
    username: user.username,
    displayName: user.display_name,
    roleId: role.id,
    roleName: role.name,
    permissions: role.permissions,
    cameraScope: visibleCameraIds(role.tagScope),
    token,
  };
  next();
};

export const requireAuth: RequestHandler = (req, _res, next) => {
  if (!req.auth) return next(unauthorized());
  next();
};

export function requirePermission(permission: Permission): RequestHandler {
  return (req, _res, next) => {
    if (!req.auth) return next(unauthorized());
    if (!hasPermission(req.auth.permissions, permission)) {
      return next(forbidden(`Your role lacks "${permission}".`));
    }
    next();
  };
}

/** Throws if the caller's role scope hides this camera. */
export function assertCameraAccess(req: Request, cameraId: string): void {
  const scope = req.auth?.cameraScope;
  if (scope && !scope.has(cameraId)) throw forbidden('That camera is outside your role scope.');
}

export function scopedCameraIds(req: Request): string[] | null {
  const scope = req.auth?.cameraScope;
  return scope ? [...scope] : null;
}

type AsyncHandler = (req: Request, res: Response, next: NextFunction) => Promise<unknown>;

/** Express 4 does not forward rejected promises; this does. */
export function handle(fn: AsyncHandler): RequestHandler {
  return (req, res, next) => {
    void Promise.resolve(fn(req, res, next)).catch(next);
  };
}
