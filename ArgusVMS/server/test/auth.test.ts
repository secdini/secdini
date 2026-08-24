import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { hashPassword, passwordProblem, verifyPassword } from '../src/auth/password.js';
import { hasPermission } from '../src/auth/permissions.js';
import { issueToken, verifyToken } from '../src/auth/tokens.js';

describe('passwords', () => {
  test('a hash verifies only against its own password', () => {
    const { hash, salt } = hashPassword('correct horse battery');
    assert.equal(verifyPassword('correct horse battery', hash, salt), true);
    assert.equal(verifyPassword('correct horse batteru', hash, salt), false);
  });

  test('the same password hashes differently every time', () => {
    const first = hashPassword('correct horse battery');
    const second = hashPassword('correct horse battery');
    assert.notEqual(first.hash, second.hash);
    assert.notEqual(first.salt, second.salt);
  });

  test('the passwords that get systems breached are refused', () => {
    for (const weak of ['short', '1234567890', 'Password2026', 'admin-of-cameras', 'changeme-now']) {
      assert.ok(passwordProblem(weak), `${weak} should be refused`);
    }
    assert.equal(passwordProblem('Tremolo-Fig-Quarry-4'), null);
  });
});

describe('permissions', () => {
  test('a wildcard role holds everything', () => {
    assert.equal(hasPermission(['*'], 'users.manage'), true);
  });

  test('an explicit grant is exact', () => {
    assert.equal(hasPermission(['video.live'], 'video.live'), true);
    assert.equal(hasPermission(['video.live'], 'video.playback'), false);
  });
});

describe('tokens', () => {
  test('a token round-trips its claims', () => {
    const { token, expiresAt } = issueToken({ sub: 'usr_1', username: 'kim', roleId: 'role_1' });
    assert.ok(expiresAt > Date.now());
    assert.deepEqual(verifyToken(token), { sub: 'usr_1', username: 'kim', roleId: 'role_1' });
  });

  test('a tampered token is rejected', () => {
    const { token } = issueToken({ sub: 'usr_1', username: 'kim', roleId: 'role_1' });
    const [header, payload, signature] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ sub: 'usr_2', username: 'root', roleId: 'role_admin' }))
      .toString('base64url');
    assert.equal(verifyToken(`${header}.${forged}.${signature}`), null);
    assert.equal(verifyToken(`${header}.${payload}.deadbeef`), null);
    assert.equal(verifyToken('not-a-token'), null);
  });
});
