import { useEffect, useState } from 'react';
import { api } from '../api/client';
import type { ExportJob, Health as HealthData } from '../api/types';
import { Empty, StateDot } from '../components/ui';
import { bytes, duration, fullStamp, relative } from '../format';
import { useCatalog } from '../store/catalog';
import { useSession } from '../store/session';

export function Health() {
  const { cameras, load } = useCatalog();
  const can = useSession((state) => state.can);
  const [health, setHealth] = useState<HealthData | null>(null);
  const [jobs, setJobs] = useState<ExportJob[]>([]);

  useEffect(() => {
    void load();
    const pull = () => {
      api.get<HealthData>('/api/system/health').then(setHealth).catch(() => undefined);
      if (can('video.export')) api.get<ExportJob[]>('/api/exports').then(setJobs).catch(() => undefined);
    };
    pull();
    const timer = window.setInterval(pull, 5000);
    return () => window.clearInterval(timer);
  }, [load, can]);

  if (!health) return <div className="page"><Empty title="Reading system health…" /></div>;

  const storageClass = health.storage.usedFraction > 0.9
    ? 'alarm'
    : health.storage.usedFraction > 0.7 ? 'warn' : '';
  const byCamera = new Map(health.storage.perCamera.map((entry) => [entry.cameraId, entry]));

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>System health</h1>
          <p>
            {health.server.hostname} · up {duration(health.server.uptimeMs)} · Argus {health.server.version} on{' '}
            {health.server.node}
          </p>
        </div>
      </div>

      <div className="stat-grid">
        <div className="stat">
          <div className="label">Cameras streaming</div>
          <div className="value">{health.cameras.streaming}/{health.cameras.total}</div>
          <div className="sub">{health.cameras.pipelines} pipeline(s) running</div>
        </div>
        <div className="stat">
          <div className="label">Offline</div>
          <div className="value" style={{ color: health.cameras.offline > 0 ? 'var(--alarm)' : undefined }}>
            {health.cameras.offline}
          </div>
          <div className="sub">{health.cameras.disabled} disabled by an operator</div>
        </div>
        <div className="stat">
          <div className="label">Archive</div>
          <div className="value">{bytes(health.storage.usedBytes)}</div>
          <div className="sub">{health.storage.segmentCount.toLocaleString()} segments</div>
          <div className="meter" style={{ marginTop: 8 }}>
            <i className={storageClass} style={{ width: `${Math.min(100, health.storage.usedFraction * 100)}%` }} />
          </div>
          <div className="sub">of {bytes(health.storage.quotaBytes)} quota</div>
        </div>
        <div className="stat">
          <div className="label">Load average</div>
          <div className="value">{health.server.loadAverage.one.toFixed(2)}</div>
          <div className="sub">
            {health.server.loadAverage.five.toFixed(2)} / {health.server.loadAverage.fifteen.toFixed(2)}
            {' · '}{health.server.cpus} cores
          </div>
        </div>
        <div className="stat">
          <div className="label">Server memory</div>
          <div className="value">{bytes(health.server.memory.rssBytes)}</div>
          <div className="sub">{bytes(health.server.memory.freeBytes)} free of {bytes(health.server.memory.totalBytes)}</div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <h2>Cameras</h2>
          <span className="muted">Retention sweeps every {health.storage.retentionSweepSeconds}s.</span>
        </div>
        <table className="grid">
          <thead>
            <tr><th>Camera</th><th>State</th><th>Recording</th><th>Archive</th><th className="mono">Oldest</th><th className="mono">Newest</th></tr>
          </thead>
          <tbody>
            {cameras.map((camera) => {
              const stats = byCamera.get(camera.id);
              return (
                <tr key={camera.id}>
                  <td>
                    <strong>{camera.name}</strong>
                    <div className="muted">{camera.location}</div>
                  </td>
                  <td>
                    <span className="row"><StateDot state={camera.state} />{camera.state}</span>
                    {camera.lastError ? <div className="muted">{camera.lastError.slice(0, 60)}</div> : null}
                  </td>
                  <td>{camera.recordingMode} · {camera.retentionDays}d</td>
                  <td>{stats ? `${bytes(stats.bytes)} · ${stats.segments} seg` : '—'}</td>
                  <td className="mono muted">{stats?.oldest ? relative(stats.oldest) : '—'}</td>
                  <td className="mono muted">{stats?.newest ? relative(stats.newest) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {can('video.export') ? (
        <div className="panel">
          <div className="panel-head"><h2>Recent exports</h2></div>
          {jobs.length === 0 ? (
            <Empty title="No exports yet" />
          ) : (
            <table className="grid">
              <thead>
                <tr><th>Label</th><th>Camera</th><th className="mono">Range</th><th>Status</th><th>Size</th></tr>
              </thead>
              <tbody>
                {jobs.slice(0, 20).map((job) => (
                  <tr key={job.id}>
                    <td>{job.label || '—'}</td>
                    <td>{job.cameraName ?? '—'}</td>
                    <td className="mono nowrap">{fullStamp(job.startTs)} · {duration(job.endTs - job.startTs)}</td>
                    <td>
                      {job.status === 'done' ? <span className="badge ok">done</span>
                        : job.status === 'failed' ? <span className="badge alarm" title={job.error}>failed</span>
                          : <span className="badge info">{job.status} {Math.round(job.progress * 100)}%</span>}
                    </td>
                    <td>{job.bytes ? bytes(job.bytes) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : null}
    </div>
  );
}
