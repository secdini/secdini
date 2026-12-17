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
/**
 * Synthetic scenes, so the whole system — including recognition — can be run
 * and judged without hardware. The scene is chosen with a descriptor in the
 * camera's source URL, e.g. `scene=vehicle&plate=7ABC123`.
 */
function simulatedInput(camera: CameraRow): string[] {
  const descriptor = new URLSearchParams((camera.source_url || '').replace(/^sim:/, ''));
  const scene = descriptor.get('scene') ?? 'walker';
  const seed = [...camera.id].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const label = filterEscape(camera.name.toUpperCase());

  const clock = `drawtext=text='%{localtime\\:%Y-%m-%d %H\\\\\\:%M\\\\\\:%S}':x=24:y=668:`
    + `fontcolor=white:fontsize=24:box=1:boxcolor=0x000000@0.5:boxborderw=8`;
  const nameplate = `drawtext=text='${label}':x=24:y=24:fontcolor=0x8fb4ff:fontsize=28:`
    + `box=1:boxcolor=0x000000@0.45:boxborderw=8`;

  const graph = scene === 'vehicle'
    ? vehicleScene(descriptor.get('plate') ?? '7ABC123', seed, nameplate, clock)
    : walkerScene(seed, nameplate, clock);

  return ['-re', '-f', 'lavfi', '-i', graph];
}

/** A quiet room a figure crosses for a few seconds each cycle. */
function walkerScene(seed: number, nameplate: string, clock: string): string {
  const period = 45 + (seed % 30);
  const start = 3 + (seed % 7);
  const walk = 11;
  const speed = 110;
  const y = 300 + (seed % 90);

  const at = (offset: number) =>
    `'if(between(mod(t\\,${period})\\,${start}\\,${start + walk})\\,`
    + `${offset}+${speed}*(mod(t\\,${period})-${start})\\,-400)'`;

  return [
    `color=c=0x0f1319:s=1280x720:r=12,`,
    `drawgrid=w=96:h=96:t=1:c=0x1a2330@0.8,`,
    `drawbox=x=0:y=560:w=1280:h=160:color=0x161d27@1:t=fill,`,
    `drawbox=x=880:y=150:w=300:h=410:color=0x1e2733@1:t=fill[bg];`,
    `color=c=0xc8d8ee:s=110x260:r=12[body];`,
    `color=c=0xe8eef8:s=62x62:r=12[head];`,
    `[bg][body]overlay=eval=frame:x=${at(40)}:y=${y}[s1];`,
    `[s1][head]overlay=eval=frame:x=${at(64)}:y=${y - 58}[s2];`,
    `[s2]${nameplate},${clock}`,
  ].join('');
}

/**
 * A car crossing a forecourt with a readable plate. The plate is 200 px wide at
 * source, which lands around 150 px at the width analytics runs on — about what
 * a real camera gives you across two lanes, and enough for the reader to work
 * with.
 */
function vehicleScene(plate: string, seed: number, nameplate: string, clock: string): string {
  const period = 40 + (seed % 20);
  const start = 4 + (seed % 5);
  const cross = 14;
  const speed = 1700 / cross;
  const text = filterEscape(plate.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8));

  const carX = `if(between(mod(t\\,${period})\\,${start}\\,${start + cross})\\,`
    + `-420+${speed}*(mod(t\\,${period})-${start})\\,-900)`;

  return [
    `color=c=0x23282e:s=1280x720:r=12,`,
    `drawbox=x=0:y=500:w=1280:h=220:color=0x1a1e23@1:t=fill,`,
    `drawbox=x=0:y=596:w=1280:h=6:color=0x3a4048@1:t=fill,`,
    `drawbox=x=60:y=120:w=1160:h=340:color=0x1d222a@1:t=fill[bg];`,
    `color=c=0x2f3742:s=420x230:r=12[car];`,
    `color=c=0x161b21:s=320x96:r=12[window];`,
    `color=c=0xf4f4f0:s=200x58:r=12[plate];`,
    `[bg][car]overlay=eval=frame:x='${carX}':y=330[s1];`,
    `[s1][window]overlay=eval=frame:x='${carX}+50':y=356[s2];`,
    `[s2][plate]overlay=eval=frame:x='${carX}+110':y=474[s3];`,
    `[s3]drawtext=text='${text}':x='${carX}+110+(200-text_w)/2':y=486:fontsize=34:fontcolor=black:`,
    `box=0,`,
    `${nameplate},${clock}`,
  ].join('');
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

/** True when the camera's own frames are passed through untouched. */
function isStreamCopy(camera: CameraRow): boolean {
  const passthrough = camera.source_kind === 'rtsp' || camera.source_kind === 'rtmp';
  return passthrough && camera.transcode === 0;
}

function videoCodecArgs(camera: CameraRow): string[] {
  if (isStreamCopy(camera)) return ['-c:v', 'copy'];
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
 * Inside a `-f tee` sink specification, `:` separates options and `|` separates
 * sinks, so either one inside a value has to be escaped or ffmpeg reads it as
 * punctuation. Paths rarely contain them; a data directory on a Windows-style
 * path or with an odd name does.
 */
const teeValue = (value: string): string => value.replace(/[:|\\]/g, (match) => `\\${match}`);

/**
 * The live and archive sinks want the same encoded stream, so when the camera
 * is being transcoded they are fed from one encoder through the `tee` muxer
 * rather than from an encoder each. Measured on a 1280x720 synthetic source:
 * 8.46 s of CPU per 40 s of video with two encoders, 5.34 s with one, for
 * byte-equivalent output — a third less, per transcoded camera.
 *
 * A stream-copied camera gets the plain two-output form: there is no encoder
 * to share, and muxing twice costs almost nothing.
 */
function liveAndArchiveArgs(
  camera: CameraRow,
  paths: StreamPaths,
  record: boolean,
  codec: string[],
  audio: string[],
  mapAudio: string[],
): string[] {
  const hlsOptions = [
    'f=hls',
    `hls_time=${config.liveSegmentSeconds}`,
    `hls_list_size=${config.liveListSize}`,
    'hls_flags=delete_segments+append_list+omit_endlist+independent_segments+program_date_time',
    'hls_segment_type=mpegts',
    `hls_segment_filename=${teeValue(paths.liveSegmentPattern)}`,
  ];
  const segmentOptions = [
    'f=segment',
    `segment_time=${config.segmentSeconds}`,
    'segment_format=mpegts',
    'reset_timestamps=1',
    'strftime=1',
  ];

  const live = [
    '-map', '0:v:0', ...mapAudio, ...codec, ...audio,
    '-f', 'hls',
    '-hls_time', String(config.liveSegmentSeconds),
    '-hls_list_size', String(config.liveListSize),
    '-hls_flags', 'delete_segments+append_list+omit_endlist+independent_segments+program_date_time',
    '-hls_segment_type', 'mpegts',
    '-hls_segment_filename', paths.liveSegmentPattern,
    paths.livePlaylist,
  ];

  if (!record) return live;

  const archive = [
    '-map', '0:v:0', ...mapAudio, ...codec, ...audio,
    '-f', 'segment',
    '-segment_time', String(config.segmentSeconds),
    '-segment_format', 'mpegts',
    '-reset_timestamps', '1',
    '-strftime', '1',
    paths.recordPattern,
  ];

  if (isStreamCopy(camera)) return [...live, ...archive];

  // One encode, both muxers. A sink that fails is still fatal, as it is today:
  // an archive that has quietly stopped writing is worse than a pipeline that
  // visibly restarts and reports why.
  return [
    '-map', '0:v:0', ...mapAudio, ...codec, ...audio,
    '-f', 'tee',
    `[${hlsOptions.join(':')}]${teeValue(paths.livePlaylist)}`
    + `|[${segmentOptions.join(':')}]${teeValue(paths.recordPattern)}`,
  ];
}

/**
 * One ffmpeg process per camera, fanning the single decoded input out to four
 * sinks: low-latency HLS for live view, timestamped MPEG-TS segments for the
 * archive, a rolling JPEG for the camera tree, and a tiny greyscale raw stream
 * on stdout that feeds motion analytics.
 */
export function buildStreamArgs(
  camera: CameraRow,
  paths: StreamPaths,
  record: boolean,
  analytics: boolean,
): string[] {
  const codec = videoCodecArgs(camera);
  const audio = camera.source_kind === 'simulated' ? ['-an'] : ['-c:a', 'aac', '-b:a', '64k', '-ac', '1'];
  const mapAudio = camera.source_kind === 'simulated' ? [] : ['-map', '0:a?'];

  const args = [
    '-hide_banner',
    '-loglevel', 'warning',
    '-nostdin',
    '-fflags', '+genpts',
    ...inputArgs(camera),

    // 1 and 2. live HLS and, when recording, the archive — sharing one encoder
    // where the camera is transcoded.
    ...liveAndArchiveArgs(camera, paths, record, codec, audio, mapAudio),
  ];

  if (analytics) {
    // 3. colour frames for recognition, on fd 3. The motion tap below is far
    // too small to read a plate or a face off, so analytics gets its own copy
    // at a resolution that leaves characters legible.
    args.push(
      '-map', '0:v:0',
      '-vf', `fps=${config.analyticsFps},scale='min(${config.analyticsWidth},iw)':-2`,
      '-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', '4',
      'pipe:3',
    );
  }

  args.push(
    // 4. rolling snapshot for the camera tree and event thumbnails
    '-map', '0:v:0',
    '-vf', `fps=1/${config.snapshotIntervalSeconds},scale=480:-2`,
    '-q:v', '5', '-f', 'image2', '-update', '1', '-y', paths.snapshotFile,

    // 5. motion tap
    '-map', '0:v:0',
    '-f', 'rawvideo', '-pix_fmt', 'gray',
    '-s', `${config.motionWidth}x${config.motionHeight}`,
    '-r', String(config.motionFps),
    'pipe:1',
  );

  return args;
}

export function spawnFfmpeg(args: string[], withFrameTap: boolean) {
  return spawn(config.ffmpeg, args, {
    // strftime segment names must be UTC for the recorder to read them back.
    env: { ...process.env, TZ: 'UTC' },
    // fd 3 carries the analytics MJPEG stream when analytics is running.
    stdio: withFrameTap
      ? ['ignore', 'pipe', 'pipe', 'pipe']
      : ['ignore', 'pipe', 'pipe'],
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
