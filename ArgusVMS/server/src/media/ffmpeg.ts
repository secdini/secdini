import { spawn } from 'node:child_process';
import path from 'node:path';
import { config } from '../config.js';
import type { CameraRow } from '../domain/types.js';

export interface StreamPaths {
  liveDir: string;
  livePlaylist: string;
  liveSegmentPattern: string;
  recordDir: string;
  recordPattern: string;
  snapshotFile: string;
}

export function streamPaths(cameraId: string): StreamPaths {
  const liveDir = path.join(config.liveDir, cameraId);
  const recordDir = path.join(config.recordDir, cameraId);
  return {
    liveDir,
    livePlaylist: path.join(liveDir, 'index.m3u8'),
    liveSegmentPattern: path.join(liveDir, 'seg%05d.ts'),
    recordDir,
    // Segment names are UTC strftime stamps; the recorder reads times back off them.
    recordPattern: path.join(recordDir, '%Y%m%dT%H%M%S.ts'),
    snapshotFile: path.join(config.snapshotDir, `${cameraId}.jpg`),
  };
}

/** Escape a value for use inside an ffmpeg filtergraph argument. */
function filterEscape(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/[:'\[\],;]/g, (match) => `\\${match}`);
}

/**
 * A synthetic scene for demos and for running the whole system without any
 * hardware: a static room that a figure walks across for twelve seconds each
 * minute, so the motion detector has something real to find.
 */
function simulatedInput(camera: CameraRow): string[] {
  const seed = [...camera.id].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const period = 45 + (seed % 30);
  const start = 3 + (seed % 7);
  const walk = 11;
  const speed = 110;
  const label = filterEscape(camera.name.toUpperCase());
  const y = 300 + (seed % 90);

  // Visible only while crossing; parked off-canvas the rest of the cycle.
  const at = (offset: number) =>
    `'if(between(mod(t\\,${period})\\,${start}\\,${start + walk})\\,` +
    `${offset}+${speed}*(mod(t\\,${period})-${start})\\,-400)'`;

  const graph = [
    `color=c=0x0f1319:s=1280x720:r=12,`,
    `drawgrid=w=96:h=96:t=1:c=0x1a2330@0.8,`,
    `drawbox=x=0:y=560:w=1280:h=160:color=0x161d27@1:t=fill,`,
    `drawbox=x=880:y=150:w=300:h=410:color=0x1e2733@1:t=fill[bg];`,
    `color=c=0xc8d8ee:s=110x260:r=12[body];`,
    `color=c=0xe8eef8:s=62x62:r=12[head];`,
    `[bg][body]overlay=eval=frame:x=${at(40)}:y=${y}[s1];`,
    `[s1][head]overlay=eval=frame:x=${at(64)}:y=${y - 58}[s2];`,
    `[s2]drawtext=text='${label}':x=24:y=24:fontcolor=0x8fb4ff:fontsize=28:`,
    `box=1:boxcolor=0x000000@0.45:boxborderw=8,`,
    `drawtext=text='%{localtime\\:%Y-%m-%d %H\\\\\\:%M\\\\\\:%S}':x=24:y=668:fontcolor=white:`,
    `fontsize=24:box=1:boxcolor=0x000000@0.5:boxborderw=8`,
  ].join('');

  return ['-re', '-f', 'lavfi', '-i', graph];
}

function credentialedUrl(camera: CameraRow): string {
  if (!camera.username || !camera.source_url) return camera.source_url;
  try {
    const url = new URL(camera.source_url);
    url.username = encodeURIComponent(camera.username);
    if (camera.password) url.password = encodeURIComponent(camera.password);
    return url.toString();
  } catch {
    return camera.source_url;
  }
}

function inputArgs(camera: CameraRow): string[] {
  switch (camera.source_kind) {
    case 'simulated':
      return simulatedInput(camera);
    case 'file':
      return ['-re', '-stream_loop', '-1', '-i', camera.source_url];
    case 'rtsp':
      return ['-rtsp_transport', camera.transport === 'udp' ? 'udp' : 'tcp', '-i', credentialedUrl(camera)];
    default:
      return ['-i', credentialedUrl(camera)];
  }
}

function videoCodecArgs(camera: CameraRow): string[] {
  const passthrough = camera.source_kind === 'rtsp' || camera.source_kind === 'rtmp';
  if (passthrough && camera.transcode === 0) return ['-c:v', 'copy'];
  return [
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-tune', 'zerolatency',
    '-profile:v', 'main',
    '-pix_fmt', 'yuv420p',
    '-g', '24',
    '-sc_threshold', '0',
    '-b:v', '2000k',
    '-maxrate', '2400k',
    '-bufsize', '4000k',
  ];
}

/**
 * One ffmpeg process per camera, fanning the single decoded input out to four
 * sinks: low-latency HLS for live view, timestamped MPEG-TS segments for the
 * archive, a rolling JPEG for the camera tree, and a tiny greyscale raw stream
 * on stdout that feeds motion analytics.
 */
export function buildStreamArgs(camera: CameraRow, paths: StreamPaths, record: boolean): string[] {
  const codec = videoCodecArgs(camera);
  const audio = camera.source_kind === 'simulated' ? ['-an'] : ['-c:a', 'aac', '-b:a', '64k', '-ac', '1'];
  const mapAudio = camera.source_kind === 'simulated' ? [] : ['-map', '0:a?'];

  const args = [
    '-hide_banner',
    '-loglevel', 'warning',
    '-nostdin',
    '-fflags', '+genpts',
    ...inputArgs(camera),

    // 1. live HLS
    '-map', '0:v:0', ...mapAudio, ...codec, ...audio,
    '-f', 'hls',
    '-hls_time', String(config.liveSegmentSeconds),
    '-hls_list_size', String(config.liveListSize),
    '-hls_flags', 'delete_segments+append_list+omit_endlist+independent_segments+program_date_time',
    '-hls_segment_type', 'mpegts',
    '-hls_segment_filename', paths.liveSegmentPattern,
    paths.livePlaylist,
  ];

  if (record) {
    args.push(
      // 2. archive segments, named by UTC wall clock
      '-map', '0:v:0', ...mapAudio, ...codec, ...audio,
      '-f', 'segment',
      '-segment_time', String(config.segmentSeconds),
      '-segment_format', 'mpegts',
      '-reset_timestamps', '1',
      '-strftime', '1',
      paths.recordPattern,
    );
  }

  args.push(
    // 3. rolling snapshot for the camera tree and event thumbnails
    '-map', '0:v:0',
    '-vf', `fps=1/${config.snapshotIntervalSeconds},scale=480:-2`,
    '-q:v', '5', '-f', 'image2', '-update', '1', '-y', paths.snapshotFile,

    // 4. analytics tap
    '-map', '0:v:0',
    '-f', 'rawvideo', '-pix_fmt', 'gray',
    '-s', `${config.motionWidth}x${config.motionHeight}`,
    '-r', String(config.motionFps),
    'pipe:1',
  );

  return args;
}

export function spawnFfmpeg(args: string[]) {
  return spawn(config.ffmpeg, args, {
    // strftime segment names must be UTC for the recorder to read them back.
    env: { ...process.env, TZ: 'UTC' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function probeDurationSeconds(file: string): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawn(config.ffprobe, [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      file,
    ]);
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    child.on('error', () => resolve(null));
    child.on('close', () => {
      const value = Number.parseFloat(output.trim());
      resolve(Number.isFinite(value) ? value : null);
    });
  });
}
