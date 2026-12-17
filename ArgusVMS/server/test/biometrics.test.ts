import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before, describe } from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'argus-bio-'));
process.env.ARGUS_DATA_DIR = dataDir;
process.env.ARGUS_JWT_SECRET = 'test-secret';

type Modules = {
  analytics: typeof import('../src/domain/analytics.js');
  policy: typeof import('../src/analytics/policy.js');
  db: typeof import('../src/db/index.js');
};

let m: Modules;
const CAMERA = 'cam_bio';
const NOW = Date.UTC(2026, 7, 24, 12, 0, 0);
const DAY = 86_400_000;

/** A deterministic unit-ish vector, so tests do not depend on a real face. */
function vector(seed: number, dims = 128): Float32Array {
  const out = new Float32Array(dims);
  let state = seed;
  for (let i = 0; i < dims; i += 1) {
    state = (state * 1103515245 + 12345) % 2147483648;
    out[i] = (state / 2147483648) * 0.2;
  }
  return out;
}

function nudge(base: Float32Array, amount: number): Float32Array {
  const out = Float32Array.from(base);
  out[0] = out[0]! + amount;
  return out;
}

before(async () => {
  m = {
    analytics: await import('../src/domain/analytics.js'),
    policy: await import('../src/analytics/policy.js'),
    db: await import('../src/db/index.js'),
  };
  m.db.run('INSERT INTO cameras (id, name, created_at, updated_at) VALUES (?,?,?,?)',
    CAMERA, 'Bio test camera', NOW, NOW);
});

after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

describe('analytics policy', () => {
  test('face recognition is off until somebody turns it on', () => {
    assert.equal(m.policy.readPolicy().faceEnabled, false);
  });

  test('retention cannot be set to keep biometric data indefinitely', () => {
    const saved = m.policy.writePolicy({ faceRetentionDays: 100_000 });
    assert.equal(saved.faceRetentionDays, 365);
  });

  test('retention cannot be set to zero either', () => {
    assert.equal(m.policy.writePolicy({ faceRetentionDays: 0 }).faceRetentionDays, 1);
  });

  test('the switch round-trips', () => {
    assert.equal(m.policy.writePolicy({ faceEnabled: true }).faceEnabled, true);
    assert.equal(m.policy.readPolicy().faceEnabled, true);
    m.policy.writePolicy({ faceEnabled: false });
  });
});

describe('face matching', () => {
  test('a template matches itself and not a stranger', () => {
    const list = m.analytics.createWatchlist({
      name: 'Test list', kind: 'face', purpose: 'unit test', threshold: 0.5, createdBy: null,
    });
    const template = vector(11);
    m.analytics.createEntry({
      watchlistId: list.id, label: 'Subject A', embedding: template,
      authority: 'unit test', expiresAt: Date.now() + DAY, createdBy: null,
    });

    const same = m.analytics.matchFace(nudge(template, 0.01));
    assert.equal(same.length, 1);
    assert.equal(same[0]!.label, 'Subject A');

    const stranger = m.analytics.matchFace(vector(99));
    assert.equal(stranger.length, 0, 'an unrelated template must not match');
  });

  test('a match beyond the threshold is not returned at all', () => {
    const template = vector(11);
    assert.equal(m.analytics.matchFace(nudge(template, 5)).length, 0);
  });

  test('an expired entry stops matching', () => {
    const list = m.analytics.createWatchlist({
      name: 'Expired list', kind: 'face', purpose: 'unit test', threshold: 0.5, createdBy: null,
    });
    const template = vector(21);
    m.analytics.createEntry({
      watchlistId: list.id, label: 'Lapsed', embedding: template,
      authority: 'unit test', expiresAt: Date.now() - 1000, createdBy: null,
    });
    assert.equal(m.analytics.matchFace(template).some((hit) => hit.label === 'Lapsed'), false);
  });

  test('a disabled watchlist stops matching', () => {
    const list = m.analytics.createWatchlist({
      name: 'Paused list', kind: 'face', purpose: 'unit test', threshold: 0.5, createdBy: null,
    });
    const template = vector(31);
    m.analytics.createEntry({
      watchlistId: list.id, label: 'Paused subject', embedding: template,
      authority: 'unit test', expiresAt: Date.now() + DAY, createdBy: null,
    });
    assert.equal(m.analytics.matchFace(template).some((hit) => hit.label === 'Paused subject'), true);
    m.analytics.updateWatchlist(list.id, { enabled: false });
    assert.equal(m.analytics.matchFace(template).some((hit) => hit.label === 'Paused subject'), false);
  });
});

describe('plate matching', () => {
  test('matching is exact on the normalised plate, not fuzzy', () => {
    const list = m.analytics.createWatchlist({
      name: 'Barred', kind: 'plate', purpose: 'unit test', createdBy: null,
    });
    m.analytics.createEntry({
      watchlistId: list.id, label: 'Barred van', plate: '7abc-123',
      authority: 'unit test', expiresAt: Date.now() + DAY, createdBy: null,
    });

    assert.equal(m.analytics.matchPlate('7ABC123').length, 1);
    assert.equal(m.analytics.matchPlate(' 7abc 123 ').length, 1);
    // One character out is a different vehicle, and must not be reported.
    assert.equal(m.analytics.matchPlate('7ABC124').length, 0);
  });
});

describe('retention', () => {
  test('detections and their templates are removed together once expired', () => {
    const record = m.analytics.insertObject({
      cameraId: CAMERA, trackId: 't1', class: 'face', at: Date.now() - 10 * DAY,
      confidence: 0.9, bbox: { x: 0, y: 0, w: 0.1, h: 0.1 },
      retentionDays: 1, embedding: vector(41),
    });
    assert.ok(m.analytics.getTemplate(record.id), 'the template should be stored with the object');

    const purged = m.analytics.purgeExpiredObjects();
    assert.ok(purged.objects >= 1);
    assert.equal(m.analytics.getObject(record.id), undefined);
    assert.equal(m.analytics.getTemplate(record.id), null, 'the template must not outlive its detection');
  });

  test('a detection inside its retention window survives the sweep', () => {
    const record = m.analytics.insertObject({
      cameraId: CAMERA, trackId: 't2', class: 'plate', at: Date.now(),
      confidence: 0.9, text: 'KEEP123', bbox: { x: 0, y: 0, w: 0.1, h: 0.1 },
      retentionDays: 30,
    });
    m.analytics.purgeExpiredObjects();
    assert.ok(m.analytics.getObject(record.id));
  });

  test('expired watchlist entries are swept with the detections', () => {
    const list = m.analytics.createWatchlist({
      name: 'Sweep list', kind: 'plate', purpose: 'unit test', createdBy: null,
    });
    const entry = m.analytics.createEntry({
      watchlistId: list.id, label: 'Lapsed plate', plate: 'OLD001',
      authority: 'unit test', expiresAt: Date.now() - 1000, createdBy: null,
    });
    const purged = m.analytics.purgeExpiredObjects();
    assert.ok(purged.entries >= 1);
    assert.equal(m.analytics.getEntry(entry.id), undefined);
  });
});

describe('hits', () => {
  test('a hit starts as a candidate and only a person confirms it', () => {
    const list = m.analytics.createWatchlist({
      name: 'Review list', kind: 'plate', purpose: 'unit test', createdBy: null,
    });
    const entry = m.analytics.createEntry({
      watchlistId: list.id, label: 'Reviewable', plate: 'REV123',
      authority: 'unit test', expiresAt: Date.now() + DAY, createdBy: null,
    });
    const object = m.analytics.insertObject({
      cameraId: CAMERA, trackId: 't3', class: 'plate', at: Date.now(),
      confidence: 0.9, text: 'REV123', bbox: { x: 0, y: 0, w: 0.1, h: 0.1 }, retentionDays: 30,
    });

    const hit = m.analytics.recordHit({
      watchlistId: list.id, entryId: entry.id, objectId: object.id,
      cameraId: CAMERA, at: Date.now(), score: 0.9,
    });
    assert.equal(hit.status, 'candidate');
    assert.equal(hit.reviewedBy, null);

    m.db.run("INSERT INTO roles (id, name, created_at) VALUES ('role_x','Reviewer role',?)", Date.now());
    m.db.run("INSERT INTO users (id, username, display_name, password_hash, password_salt, role_id, created_at) "
      + "VALUES ('usr_r','reviewer','Reviewer','x','y','role_x',?)", Date.now());
    const reviewed = m.analytics.reviewHit(hit.id, 'confirmed', 'usr_r');
    assert.equal(reviewed?.status, 'confirmed');
    assert.equal(reviewed?.reviewedBy, 'usr_r');
  });
});
