import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

/** Short, URL-safe, sortable-enough identifier: <prefix>_<time><random>. */
export function newId(prefix: string): string {
  const now = Date.now().toString(36).padStart(9, '0');
  const random = [...randomBytes(5)].map((b) => ALPHABET[b % ALPHABET.length]).join('');
  return `${prefix}_${now}${random}`;
}
