import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config.js';
import { all, get, run } from '../db/index.js';
import { segmentsInRange } from '../domain/segments.js';
import type { ExportJob } from '../domain/types.js';
import { bus } from '../events/bus.js';
import { newId } from '../util/ids.js';
import { logger } from '../util/log.js';

const log = logger('export');

interface ExportRow {
  id: string;
  camera_id: string | null;
  label: string;
  start_ts: number;
  end_ts: number;
  format: string;
  status: string;
  progress: number;
  file: string | null;
  bytes: number;
  error: string;
  created_by: string | null;
  created_at: number;
  finished_at: number | null;
  camera_name?: string | null;
}

const SELECT = `
  SELECT e.*, c.name AS camera_name
  FROM exports e LEFT JOIN cameras c ON c.id = e.camera_id`;

function mapJob(row: ExportRow): ExportJob {
  return {
    id: row.id,
    cameraId: row.camera_id,
    cameraName: row.camera_name ?? undefined,
    label: row.label,
    startTs: row.start_ts,
    endTs: row.end_ts,
    format: row.format,
    status: row.status as ExportJob['status'],
    progress: row.progress,
    file: row.file,
    bytes: row.bytes,
    error: row.error,
    createdBy: row.created_by,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  };
}

export function getExport(id: string): ExportJob | undefined {
  const row = get<ExportRow>(`${SELECT} WHERE e.id = ?`, id);
  return row ? mapJob(row) : undefined;
}

export function listExports(limit = 100): ExportJob[] {
  return all<ExportRow>(`${SELECT} ORDER BY e.created_at DESC LIMIT ?`, limit).map(mapJob);
}

function publish(id: string): ExportJob | undefined {
  const job = getExport(id);
  if (job) bus.emit('export.updated', job);
  return job;
}

const queue: string[] = [];
let working = false;
const running = new Map<string, ReturnType<typeof spawn>>();

export function queueExport(input: {
  cameraId: string;
  startTs: number;
  endTs: number;
  format?: 'mp4' | 'mp4-annotated';
  label?: string;
  createdBy: string | null;
}): ExportJob {
  const id = newId('exp');
  run(
    `INSERT INTO exports (id, camera_id, label, start_ts, end_ts, format, status, progress, created_by, created_at)
     VALUES (?,?,?,?,?,?,'queued',0,?,?)`,
    id,
    input.cameraId,
    input.label ?? '',
    input.startTs,
    input.endTs,
    input.format ?? 'mp4',
    input.createdBy,
    Date.now(),
  );
  queue.push(id);
  void pump();
  return publish(id)!;
}

export function cancelExport(id: string): boolean {
  const child = running.get(id);
  if (child) {
    child.kill('SIGTERM');
    return true;
  }
  const index = queue.indexOf(id);
  if (index >= 0) {
    queue.splice(index, 1);
    finish(id, 'cancelled', 'Cancelled before it started');
    return true;
  }
  return false;
}

export function deleteExport(id: string): boolean {
  const job = getExport(id);
  if (!job) return false;
  if (job.file) fs.rmSync(path.join(config.exportDir, job.file), { force: true });
  run('DELETE FROM exports WHERE id = ?', id);
  return true;
}

function finish(id: string, status: ExportJob['status'], error = '', file?: string, bytes = 0): void {
  run(
    'UPDATE exports SET status = ?, error = ?, file = ?, bytes = ?, finished_at = ?, progress = ? WHERE id = ?',
    status, error, file ?? null, bytes, Date.now(), status === 'done' ? 1 : 0, id,
  );
  publish(id);
}

async function pump(): Promise<void> {
  if (working) return;
  working = true;
  try {
    while (queue.length > 0) {
      const id = queue.shift()!;
      const job = getExport(id);
      if (!job || job.status === 'cancelled') continue;
      await runJob(job);
    }
  } finally {
    working = false;
  }
}

/**
 * Exports are stitched straight from the archive with stream copy, so an
 * export is bit-identical to what the camera sent. The annotated variant is
 * the one exception: it re-encodes to burn an absolute clock into the frame,
 * which is what makes a clip usable as evidence.
 */
function runJob(job: ExportJob): Promise<void> {
  return new Promise((resolve) => {
    if (!job.cameraId) {
      finish(job.id, 'failed', 'Export has no camera');
      resolve();
      return;
    }
    const segments = segmentsInRange(job.cameraId, job.startTs, job.endTs);
    if (segments.length === 0) {
      finish(job.id, 'failed', 'No recorded video in that range');
      resolve();
      return;
    }

    run('UPDATE exports SET status = ?, progress = 0 WHERE id = ?', 'running', job.id);
    publish(job.id);

    const listFile = path.join(os.tmpdir(), `argus-${job.id}.txt`);
    const body = segments
      .map((segment) => `file '${path.join(config.recordDir, segment.file).replace(/'/g, "'\\''")}'`)
      .join('\n');
    fs.writeFileSync(listFile, `${body}\n`);

    const first = segments[0]!;
    const offsetSeconds = Math.max(0, (job.startTs - first.startedAt) / 1000);
    const durationSeconds = (job.endTs - job.startTs) / 1000;
    const outputName = `${job.id}.mp4`;
    const outputPath = path.join(config.exportDir, outputName);
    fs.mkdirSync(config.exportDir, { recursive: true });

    const args = [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-f', 'concat', '-safe', '0', '-i', listFile,
      '-ss', offsetSeconds.toFixed(3),
      '-t', durationSeconds.toFixed(3),
    ];

    if (job.format === 'mp4-annotated') {
      const epoch = Math.floor(job.startTs / 1000);
      args.push(
        '-vf',
        `drawtext=text='%{pts\\:localtime\\:${epoch}\\:%Y-%m-%d %H\\\\\\:%M\\\\\\:%S}':` +
          `x=16:y=h-42:fontcolor=white:fontsize=24:box=1:boxcolor=0x000000@0.55:boxborderw=8`,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '96k',
      );
    } else {
      args.push('-c', 'copy');
    }

    args.push('-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', outputPath);

    const child = spawn(config.ffmpeg, args, { env: { ...process.env, TZ: 'UTC' } });
    running.set(job.id, child);

    let stderr = '';
    let cancelled = false;
    child.stdout?.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString().split('\n')) {
        const match = /^out_time_ms=(\d+)/.exec(line.trim());
        if (!match) continue;
        const seconds = Number(match[1]) / 1_000_000;
        const progress = Math.min(0.99, seconds / Math.max(durationSeconds, 0.001));
        run('UPDATE exports SET progress = ? WHERE id = ?', progress, job.id);
        publish(job.id);
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    child.on('error', (error) => { stderr += String(error); });
    child.on('close', (code, signal) => {
      running.delete(job.id);
      fs.rmSync(listFile, { force: true });
      cancelled = signal === 'SIGTERM';

      if (cancelled) {
        fs.rmSync(outputPath, { force: true });
        finish(job.id, 'cancelled', 'Cancelled');
      } else if (code === 0 && fs.existsSync(outputPath)) {
        const bytes = fs.statSync(outputPath).size;
        finish(job.id, 'done', '', outputName, bytes);
        log.info(`export ${job.id} finished (${(bytes / 1024 ** 2).toFixed(1)} MB)`);
      } else {
        fs.rmSync(outputPath, { force: true });
        finish(job.id, 'failed', stderr.trim().split('\n').slice(-2).join(' ') || `ffmpeg exit ${code}`);
      }
      resolve();
    });
  });
}

/** Anything left "running" in the database belongs to a previous process. */
export function reconcileExportsOnBoot(): void {
  const stale = all<{ id: string }>("SELECT id FROM exports WHERE status IN ('running','queued')");
  for (const row of stale) {
    finish(row.id, 'failed', 'Interrupted by a server restart');
  }
  if (stale.length > 0) log.info(`marked ${stale.length} interrupted export(s) as failed`);
}
