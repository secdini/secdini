import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';

export interface TokenClaims {
  sub: string;
  username: string;
  roleId: string;
  /**
   * The user's token epoch at the moment this token was signed. Anything that
   * must end every session at once — a password change, an administrative
   * reset — bumps the epoch on the user, and tokens carrying an older one stop
   * being accepted. A JWT cannot be withdrawn once issued, so this is how the
   * system withdraws them.
   */
  epoch: number;
  /** Identifies this one token, so signing out can end it alone. */
  jti: string;
}

export function issueToken(claims: Omit<TokenClaims, 'jti'>): {
  token: string; expiresAt: number; jti: string;
} {
  const jti = randomBytes(12).toString('base64url');
  const token = jwt.sign({ ...claims, jti }, config.jwtSecret, { expiresIn: config.tokenTtlSeconds });
  return { token, expiresAt: Date.now() + config.tokenTtlSeconds * 1000, jti };
}

export function verifyToken(token: string): TokenClaims | null {
  try {
    const payload = jwt.verify(token, config.jwtSecret);
    if (typeof payload === 'string') return null;
    const { sub, username, roleId, epoch, jti } = payload as Record<string, unknown>;
    if (typeof sub !== 'string' || typeof username !== 'string' || typeof roleId !== 'string') return null;
    // A token without an epoch predates revocation support. It is refused
    // rather than trusted: the cost is signing in again after an upgrade.
    if (typeof epoch !== 'number' || typeof jti !== 'string') return null;
    return { sub, username, roleId, epoch, jti };
  } catch {
    return null;
  }
}
