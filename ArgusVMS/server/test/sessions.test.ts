import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before, describe } from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'argus-sessions-'));
process.env.ARGUS_DATA_DIR = dataDir;
process.env.ARGUS_JWT_SECRET = 'test-secret';

type Modules = {
  users: typeof import('../src/domain/users.js');
  tokens: typeof import('../src/auth/tokens.js');
  db: typeof import('../src/db/index.js');
};

let m: Modules;
let roleId = '';

before(async () => {
  m = {
    users: await import('../src/domain/users.js'),
    tokens: await import('../src/auth/tokens.js'),
    db: await import('../src/db/index.js'),
  };
  m.users.ensureBuiltinRoles();
  roleId = m.users.getRoleByName('Operator')!.id;
});

after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const makeUser = (name: string) =>
  m.users.createUser({ username: name, password: 'Tremolo-Fig-Quarry-4', roleId });

/** What the request middleware asks of a token, without standing up Express. */
function accepted(token: string): boolean {
  const claims = m.tokens.verifyToken(token);
  if (!claims) return false;
  const user = m.users.getUserRow(claims.sub);
  if (!user || user.disabled === 1) return false;
  if (claims.epoch !== user.token_epoch) return false;
  return !m.users.isTokenRevoked(claims.jti);
}

function signFor(userId: string) {
  const user = m.users.getUserRow(userId)!;
  return m.tokens.issueToken({
    sub: user.id, username: user.username, roleId: user.role_id, epoch: user.token_epoch,
  });
}

describe('ending one session', () => {
  test('signing out withdraws that token', () => {
    const user = makeUser('sign_out');
    const session = signFor(user.id);
    assert.equal(accepted(session.token), true);

    m.users.revokeToken(session.jti, user.id, Date.now() + 3600_000);
    assert.equal(accepted(session.token), false);
  });

  test('signing out on one workstation leaves the others alone', () => {
    const user = makeUser('two_places');
    const lobby = signFor(user.id);
    const controlRoom = signFor(user.id);

    m.users.revokeToken(lobby.jti, user.id, Date.now() + 3600_000);
    assert.equal(accepted(lobby.token), false, 'the terminal that signed out is done');
    assert.equal(accepted(controlRoom.token), true, 'the other one is still signed in');
  });

  test('the withdrawal list does not grow without bound', () => {
    const user = makeUser('expiring');
    const lapsed = signFor(user.id);
    const live = signFor(user.id);

    // A token's withdrawal only has to outlive the token. Each revocation
    // sweeps the rows that have lapsed, so the table stays the size of the
    // sessions still in play rather than every session ever ended.
    m.users.revokeToken(lapsed.jti, user.id, Date.now() - 1000);
    m.users.revokeToken(live.jti, user.id, Date.now() + 3600_000);

    assert.equal(m.users.isTokenRevoked(lapsed.jti), false, 'the lapsed row is swept');
    assert.equal(m.users.isTokenRevoked(live.jti), true, 'the live one is kept');
    assert.equal(m.users.purgeExpiredRevocations(), 0, 'and there is nothing left to sweep');
  });
});

describe('ending every session', () => {
  test('a password change stops the sessions opened with the old password', () => {
    const user = makeUser('rotates');
    const before = signFor(user.id);
    assert.equal(accepted(before.token), true);

    m.users.updateUser(user.id, { password: 'Lantern-Quay-Mistral-9' });
    assert.equal(accepted(before.token), false);

    const after = signFor(user.id);
    assert.equal(accepted(after.token), true, 'and signing in again works');
  });

  test('an administrative reset ends the sessions of the account it resets', () => {
    const victim = makeUser('reset_me');
    const bystander = makeUser('untouched');
    const victimSession = signFor(victim.id);
    const bystanderSession = signFor(bystander.id);

    m.users.updateUser(victim.id, { password: 'Harbour-Finch-Sundial-2' });
    assert.equal(accepted(victimSession.token), false);
    assert.equal(accepted(bystanderSession.token), true, 'and nobody else is signed out');
  });

  test('disabling an account ends its sessions at once', () => {
    const user = makeUser('disabled_now');
    const session = signFor(user.id);
    m.users.updateUser(user.id, { disabled: true });
    assert.equal(accepted(session.token), false);
  });

  test('signing out everywhere ends every session the account holds', () => {
    const user = makeUser('everywhere');
    const first = signFor(user.id);
    const second = signFor(user.id);

    m.users.bumpTokenEpoch(user.id);
    assert.equal(accepted(first.token), false);
    assert.equal(accepted(second.token), false);
  });

  test('the epoch only ever moves forward', () => {
    const user = makeUser('monotonic');
    const start = m.users.getUserRow(user.id)!.token_epoch;
    const next = m.users.bumpTokenEpoch(user.id);
    const after = m.users.bumpTokenEpoch(user.id);
    assert.equal(next, start + 1);
    assert.equal(after, start + 2);
  });
});
