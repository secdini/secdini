import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before, describe } from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'argus-pipeline-'));
process.env.ARGUS_DATA_DIR = dataDir;

let buildStreamArgs: typeof import('../src/media/ffmpeg.js').buildStreamArgs;

const paths = {
  liveDir: '/data/live/cam1',
  recordDir: '/data/rec/cam1',
  livePlaylist: '/data/live/cam1/index.m3u8',
  liveSegmentPattern: '/data/live/cam1/seg%05d.ts',
  recordPattern: '/data/rec/cam1/%Y%m%dT%H%M%S.ts',
  snapshotFile: '/data/snapshots/cam1.jpg',
};

const camera = (over: Record<string, unknown> = {}) => ({
  id: 'cam1',
  name: 'Gate Entry',
  source_kind: 'simulated',
  source_url: 'sim:scene=vehicle&plate=7ABC123',
  transcode: 0,
  transport: 'tcp',
  username: '',
  password: '',
  ...over,
} as unknown as Parameters<typeof buildStreamArgs>[0]);

const encoders = (args: string[]) => args.filter((arg) => arg === 'libx264').length;
const copies = (args: string[]) => args.filter((arg, i) => arg === 'copy' && args[i - 1] === '-c:v').length;

before(async () => {
  ({ buildStreamArgs } = await import('../src/media/ffmpeg.js'));
});

after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('the camera pipeline', () => {
  test('a transcoded camera encodes once for both the live and archive sinks', () => {
    const args = buildStreamArgs(camera(), paths, true, true);
    assert.equal(encoders(args), 1, 'one encoder, not one per sink');
    assert.ok(args.includes('tee'), 'the encoded stream is teed to both muxers');

    const spec = args[args.indexOf('tee') + 1]!;
    const [live, archive] = spec.split('|');
    assert.match(live!, /f=hls/);
    assert.match(live!, /hls_segment_filename=/);
    assert.ok(live!.endsWith(paths.livePlaylist));
    assert.match(archive!, /f=segment/);
    assert.match(archive!, /strftime=1/);
    assert.ok(archive!.endsWith(paths.recordPattern), 'the archive keeps its UTC wall-clock naming');
  });

  test('a camera whose frames are copied keeps the plain two-output form', () => {
    const args = buildStreamArgs(
      camera({ source_kind: 'rtsp', source_url: 'rtsp://camera/stream', transcode: 0 }),
      paths, true, true,
    );
    assert.equal(encoders(args), 0);
    assert.equal(copies(args), 2, 'there is no encoder to share, and muxing twice is nearly free');
    assert.equal(args.includes('tee'), false);
  });

  test('a camera forced to re-encode shares its encoder too', () => {
    const args = buildStreamArgs(
      camera({ source_kind: 'rtsp', source_url: 'rtsp://camera/stream', transcode: 1 }),
      paths, true, true,
    );
    assert.equal(encoders(args), 1);
    assert.ok(args.includes('tee'));
  });

  test('a camera that is not recording has no archive sink at all', () => {
    const args = buildStreamArgs(camera(), paths, false, true);
    assert.equal(encoders(args), 1);
    assert.equal(args.includes('tee'), false, 'nothing to tee to');
    assert.equal(args.some((arg) => arg.includes('%Y%m%d')), false);
  });

  test('the analytics and motion taps ride the same decode', () => {
    const withAnalytics = buildStreamArgs(camera(), paths, true, true);
    const without = buildStreamArgs(camera(), paths, true, false);
    assert.ok(withAnalytics.includes('pipe:3'), 'recognition frames on fd 3');
    assert.equal(without.includes('pipe:3'), false);
    // The motion tap is always present: it is what opens events.
    assert.ok(withAnalytics.includes('pipe:1') && without.includes('pipe:1'));
    assert.equal(withAnalytics.filter((arg) => arg === '-i').length, 1, 'one input, decoded once');
  });

  test('a path containing a colon cannot break the tee specification', () => {
    const args = buildStreamArgs(camera(), {
      ...paths,
      recordPattern: '/data/odd:dir/%Y%m%dT%H%M%S.ts',
    }, true, true);
    const spec = args[args.indexOf('tee') + 1]!;
    assert.ok(spec.includes('odd\\:dir'), 'the colon is escaped, not read as an option separator');
  });
});
