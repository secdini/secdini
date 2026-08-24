import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before, describe } from 'node:test';

// The catalogue opens on import, so the data directory has to be redirected
// before anything from src/ is loaded.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'argus-test-'));
process.env.ARGUS_DATA_DIR = dataDir;
process.env.ARGUS_JWT_SECRET = 'test-secret';

type Modules = {
  segments: typeof import('../src/domain/segments.js');
  playlist: typeof import('../src/media/playlist.js');
  db: typeof import('../src/db/index.js');
};

let modules: Modules;
const CAMERA = 'cam_test';
const T0 = Date.UTC(2026, 7, 24, 12, 0, 0);

before(async () => {
  modules = {
    segments: await import('../src/domain/segments.js'),
    playlist: await import('../src/media/playlist.js'),
    db: await import('../src/db/index.js'),
  };
  modules.db.run(
    `INSERT INTO cameras (id, name, created_at, updated_at) VALUES (?,?,?,?)`,
    CAMERA, 'Test camera', T0, T0,
  );

  // Ten seconds of segments, a two minute gap, then ten more.
  const add = (startedAt: number, durationMs: number) => modules.segments.indexSegment({
    cameraId: CAMERA,
    startedAt,
    endedAt: startedAt + durationMs,
    file: `${CAMERA}/${new Date(startedAt).toISOString().replace(/[-:]/g, '').slice(0, 15)}.ts`,
    bytes: 1_000_000,
  });
  for (let i = 0; i < 6; i += 1) add(T0 + i * 10_000, 10_000);
  for (let i = 0; i < 6; i += 1) add(T0 + 180_000 + i * 10_000, 10_000);
});

after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('recorded blocks', () => {
  test('contiguous segments collapse into one block', () => {
    const blocks = modules.segments.recordedBlocks(CAMERA, T0, T0 + 60_000);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0]!.start, T0);
    assert.equal(blocks[0]!.end, T0 + 60_000);
  });

  test('a camera outage shows as a gap rather than being papered over', () => {
    const blocks = modules.segments.recordedBlocks(CAMERA, T0, T0 + 300_000);
    assert.equal(blocks.length, 2);
    assert.equal(blocks[0]!.end, T0 + 60_000);
    assert.equal(blocks[1]!.start, T0 + 180_000);
  });

  test('blocks are clipped to the window asked for', () => {
    const blocks = modules.segments.recordedBlocks(CAMERA, T0 + 15_000, T0 + 45_000);
    assert.equal(blocks[0]!.start, T0 + 15_000);
    assert.equal(blocks[blocks.length - 1]!.end, T0 + 45_000);
  });

  test('a window with nothing in it yields nothing', () => {
    assert.deepEqual(modules.segments.recordedBlocks(CAMERA, T0 + 70_000, T0 + 120_000), []);
  });
});

describe('VOD playlists', () => {
  test('a continuous range lists every segment once, with no discontinuity', () => {
    const result = modules.playlist.buildVodPlaylist(CAMERA, T0, T0 + 60_000, null);
    assert.equal(result.segmentCount, 6);
    assert.equal(result.body.includes('#EXT-X-DISCONTINUITY'), false);
    assert.equal(result.body.match(/#EXTINF/g)?.length, 6);
    assert.ok(result.body.includes('#EXT-X-ENDLIST'));
    assert.ok(result.body.includes('#EXT-X-PLAYLIST-TYPE:VOD'));
  });

  test('a gap is marked so the player does not fuse the two sides', () => {
    const result = modules.playlist.buildVodPlaylist(CAMERA, T0, T0 + 300_000, null);
    assert.equal(result.body.match(/#EXT-X-DISCONTINUITY/g)?.length, 1);
    assert.equal(result.body.match(/#EXT-X-PROGRAM-DATE-TIME/g)?.length, 2);
  });

  test('seeking mid-segment reports the offset into the first segment', () => {
    const result = modules.playlist.buildVodPlaylist(CAMERA, T0 + 25_000, T0 + 60_000, null);
    assert.equal(result.firstSegmentStart, T0 + 20_000);
    assert.equal(result.seekOffset, 5);
  });

  test('a token is carried onto every segment URI, and nowhere else', () => {
    const result = modules.playlist.buildVodPlaylist(CAMERA, T0, T0 + 30_000, 'abc/123');
    const lines = result.body.split('\n').filter((line) => line.endsWith('.ts') || line.includes('.ts?'));
    assert.equal(lines.length, 3);
    for (const line of lines) assert.ok(line.includes('?t=abc%2F123'), line);
    assert.equal(result.body.includes('#EXTM3U?t='), false);
  });

  test('an empty range still returns a playable, terminated playlist', () => {
    const result = modules.playlist.buildVodPlaylist(CAMERA, T0 + 70_000, T0 + 120_000, null);
    assert.equal(result.segmentCount, 0);
    assert.ok(result.body.includes('#EXT-X-ENDLIST'));
  });
});

describe('storage accounting', () => {
  test('bytes and segment counts are reported per camera', () => {
    const stats = modules.segments.storageStats();
    assert.equal(stats.segmentCount, 12);
    assert.equal(stats.totalBytes, 12_000_000);
    assert.equal(stats.perCamera[0]?.cameraId, CAMERA);
  });

  test('dropping a segment removes it from the index', () => {
    const [first] = modules.segments.segmentsInRange(CAMERA, T0, T0 + 10_000);
    modules.segments.dropSegment(first!.id);
    assert.equal(modules.segments.storageStats().segmentCount, 11);
  });
});
