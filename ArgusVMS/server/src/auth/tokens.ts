import jwt from 'jsonwebtoken';
import { config } from '../config.js';

export interface TokenClaims {
  sub: string;
  username: string;
  roleId: string;
}

export function issueToken(claims: TokenClaims): { token: string; expiresAt: number } {
  const token = jwt.sign(claims, config.jwtSecret, { expiresIn: config.tokenTtlSeconds });
  return { token, expiresAt: Date.now() + config.tokenTtlSeconds * 1000 };
}

export function verifyToken(token: string): TokenClaims | null {
  try {
    const payload = jwt.verify(token, config.jwtSecret);
    if (typeof payload === 'string') return null;
    const { sub, username, roleId } = payload as Record<string, unknown>;
    if (typeof sub !== 'string' || typeof username !== 'string' || typeof roleId !== 'string') return null;
    return { sub, username, roleId };
  } catch {
    return null;
  }
}
