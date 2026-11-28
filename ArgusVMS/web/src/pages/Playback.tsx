import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import { onServerMessage } from '../api/socket';
import type { Camera, ExportJob, Investigation, TimelineTrack } from '../api/types';
import { CameraTree } from '../components/CameraTree';
import { Timeline } from '../components/Timeline';
import { Field, Modal } from '../components/ui';
import { VideoTile } from '../components/VideoTile';
import { clockDate, clockTime, duration, fromLocalInput, toLocalInput } from '../format';
import { useCatalog } from '../store/catalog';
import { useSession } from '../store/session';
import { useToasts } from '../store/toasts';

const WINDOW_PRESETS = [
  { label: '5m', ms: 5 * 60_000 },
  { label: '15m', ms: 15 * 60_000 },
  { label: '1h', ms: 3600_000 },
  { label: '6h', ms: 6 * 3600_000 },
  { label: '24h', ms: 24 * 3600_000 },
];

const RATES = [0.25, 0.5, 1, 2, 4, 8];
const MAX_TRACKS = 4;

export function Playback() {
  const { cameras, tags, load } = useCatalog();
  const can = useSession((state) => state.can);
  const push = useToasts((state) => state.push);

  const [params, setParams] = useSearchParams();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [playhead, setPlayhead] = useState(() => {
    const at = Number(params.get('at'));
    return Number.isFinite(at) && at > 0 ? at : Date.now() - 60_000;
  });
  const [window_, setWindow] = useState(() => {
    const now = Date.now();
    return { start: now - 30 * 60_000, end: now + 60_000 };
  });
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  const [tracks, setTracks] = useState<TimelineTrack[]>([]);
  const [exporting, setExporting] = useState(false);
  const [exportFormat, setExportFormat] = useState<'mp4' | 'mp4-annotated'>('mp4');
  const [exportLabel, setExportLabel] = useState('');
  const [jobs, setJobs] = useState<ExportJob[]>([]);
  const [clipTarget, setClipTarget] = useState<string | null>(null);
  const [investigations, setInvestigations] = useState<Investigation[]>([]);
  const [bookmarkOpen, setBookmarkOpen] = useState(false);
  const [bookmarkName, setBookmarkName] = useState('');
  const followRef = useRef(true);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (selectedIds.length > 0 || cameras.length === 0) return;
    // Arriving from a detection or an event: open that camera at that instant.
    const requested = params.get('camera');
    const at = Number(params.get('at'));
    if (requested && cameras.some((camera) => camera.id === requested)) {
      setSelectedIds([requested]);
      if (Number.isFinite(at) && at > 0) {
        setPlayhead(at);
        setWindow({ start: at - 5 * 60_000, end: at + 5 * 60_000 });
      }
      setParams({}, { replace: true });
      return;
    }
    setSelectedIds([cameras[0]!.id]);
  }, [cameras, selectedIds.length, params, setParams]);

  // Timeline data follows the visible window, throttled while dragging.
  useEffect(() => {
    if (selectedIds.length === 0) return undefined;
    const handle = window.setTimeout(() => {
      const params = new URLSearchParams({
        cameraIds: selectedIds.join(','),
        from: String(Math.round(window_.start)),
        to: String(Math.round(window_.end)),
      });
      api.get<{ tracks: TimelineTrack[] }>(`/api/timeline?${params.toString()}`)
        .then((result) => setTracks(result.tracks))
        .catch(() => undefined);
    }, 220);
    return () => window.clearTimeout(handle);
  }, [selectedIds, window_.start, window_.end]);

  useEffect(() => {
    if (!can('video.export')) return undefined;
    api.get<ExportJob[]>('/api/exports').then(setJobs).catch(() => undefined);
    return onServerMessage((type, payload) => {
      if (type !== 'export.updated') return;
      const job = payload as ExportJob;
      setJobs((current) => [job, ...current.filter((entry) => entry.id !== job.id)].slice(0, 40));
      if (job.status === 'done') push({ kind: 'info', title: 'Export ready', body: job.label || job.cameraName });
      if (job.status === 'failed') push({ kind: 'error', title: 'Export failed', body: job.error });
    });
  }, [can, push]);

  const toggleCamera = (camera: Camera) => {
    setSelectedIds((current) => {
      if (current.includes(camera.id)) return current.filter((id) => id !== camera.id);
      if (current.length >= MAX_TRACKS) return [...current.slice(1), camera.id];
      return [...current, camera.id];
    });
  };

  const seek = useCallback((ts: number) => {
    followRef.current = false;
    setPlayhead(ts);
  }, []);

  /** Keep the playhead inside the visible window while playing. */
  const onTileTime = useCallback((absolute: number) => {
    if (!playing) return;
    setPlayhead(absolute);
    setWindow((current) => {
      if (absolute > current.end - (current.end - current.start) * 0.08) {
        const span = current.end - current.start;
        return { start: absolute - span * 0.75, end: absolute + span * 0.25 };
      }
      return current;
    });
  }, [playing]);

  const setPreset = (ms: number) => {
    setWindow({ start: playhead - ms * 0.75, end: playhead + ms * 0.25 });
  };

  const jumpTo = (value: string) => {
    const ts = fromLocalInput(value);
    if (!Number.isFinite(ts)) return;
    const span = window_.end - window_.start;
    setPlayhead(ts);
    setWindow({ start: ts - span * 0.5, end: ts + span * 0.5 });
  };

  const startExport = async () => {
    if (!selection || selectedIds.length === 0) return;
    try {
      for (const cameraId of selectedIds) {
        await api.post('/api/exports', {
          cameraId,
          startTs: Math.round(selection.start),
          endTs: Math.round(selection.end),
          format: exportFormat,
          label: exportLabel,
        });
      }
      setExporting(false);
      push({ kind: 'info', title: 'Export queued', body: `${duration(selection.end - selection.start)} per camera` });
    } catch (error) {
      push({ kind: 'error', title: 'Export refused', body: error instanceof Error ? error.message : '' });
    }
  };

  const addToInvestigation = async (investigationId: string) => {
    if (!selection) return;
    try {
      for (const cameraId of selectedIds) {
        await api.post(`/api/investigations/${investigationId}/clips`, {
          cameraId,
          name: `${clockDate(selection.start)} ${clockTime(selection.start)}`,
          startTs: Math.round(selection.start),
          endTs: Math.round(selection.end),
        });
      }
      setClipTarget(null);
      push({ kind: 'info', title: 'Added to investigation' });
    } catch (error) {
      push({ kind: 'error', title: 'Could not add clip', body: error instanceof Error ? error.message : '' });
    }
  };

  const saveBookmark = async () => {
    try {
      for (const cameraId of selectedIds) {
        await api.post('/api/bookmarks', {
          cameraId,
          atTs: Math.round(selection ? selection.start : playhead),
          durationMs: selection ? Math.round(selection.end - selection.start) : 30_000,
          name: bookmarkName || 'Bookmark',
        });
      }
      setBookmarkOpen(false);
      setBookmarkName('');
      push({ kind: 'info', title: 'Bookmark saved' });
    } catch (error) {
      push({ kind: 'error', title: 'Could not bookmark', body: error instanceof Error ? error.message : '' });
    }
  };

  const cameraMap = useMemo(() => new Map(cameras.map((camera) => [camera.id, camera])), [cameras]);
  const names = useMemo(() => Object.fromEntries(cameras.map((camera) => [camera.id, camera.name])), [cameras]);
  const activeJobs = jobs.filter((job) => job.status === 'queued' || job.status === 'running');

  const columns = selectedIds.length <= 1 ? 1 : 2;

  return (
    <div className="workspace">
      <aside className="sidebar">
        <CameraTree
          cameras={cameras}
          tags={tags}
          selectedId={selectedIds[selectedIds.length - 1] ?? null}
          onSelect={toggleCamera}
          onActivate={toggleCamera}
          footer={(
            <div style={{ padding: 10, borderTop: '1px solid var(--line-soft)' }}>
              <div className="toolbar-label" style={{ marginBottom: 6 }}>On the timeline</div>
              <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>
                {selectedIds.length === 0 ? <span className="muted">Pick up to four cameras.</span> : null}
                {selectedIds.map((id) => (
                  <button
                    key={id}
                    type="button"
                    className="chip on"
                    onClick={() => setSelectedIds((current) => current.filter((entry) => entry !== id))}
                  >
                    {names[id] ?? id} ✕
                  </button>
                ))}
              </div>
            </div>
          )}
        />
      </aside>

      <div className="main">
        <div className="toolbar">
          <input
            className="input mono"
            type="datetime-local"
            style={{ width: 210 }}
            value={toLocalInput(playhead)}
            onChange={(event) => jumpTo(event.target.value)}
          />
          <div className="segmented">
            {WINDOW_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className={Math.abs((window_.end - window_.start) - preset.ms) < preset.ms * 0.1 ? 'on' : ''}
                onClick={() => setPreset(preset.ms)}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="btn sm"
            onClick={() => { const now = Date.now(); setPlayhead(now - 30_000); setPreset(15 * 60_000); }}
          >
            Now
          </button>

          <span className="spacer" />

          {selection ? (
            <>
              <span className="mono muted">
                {clockTime(selection.start)} → {clockTime(selection.end)} ({duration(selection.end - selection.start)})
              </span>
              {can('video.export') ? (
                <button type="button" className="btn sm primary" onClick={() => setExporting(true)}>Export</button>
              ) : null}
              {can('investigations.manage') ? (
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => {
                    api.get<Investigation[]>('/api/investigations').then(setInvestigations).catch(() => undefined);
                    setClipTarget('pick');
                  }}
                >
                  Add to case
                </button>
              ) : null}
              <button type="button" className="btn sm ghost" onClick={() => setSelection(null)}>Clear</button>
            </>
          ) : (
            <span className="muted">Shift-drag the timeline to select a range.</span>
          )}
        </div>

        <div
          className="wall"
          style={{
            gridTemplateColumns: `repeat(${columns}, 1fr)`,
            gridAutoRows: '1fr',
          }}
        >
          {selectedIds.map((id) => (
            <VideoTile
              key={id}
              camera={cameraMap.get(id)}
              mode="playback"
              seekTo={playhead}
              playing={playing}
              rate={rate}
              onTime={onTileTime}
              onBookmark={can('bookmarks.manage') ? () => setBookmarkOpen(true) : undefined}
            />
          ))}
          {selectedIds.length === 0 ? (
            <div className="cell"><div className="cell-empty"><span>Select a camera to review its recordings</span></div></div>
          ) : null}
        </div>

        <div className="timeline-shell">
          <div className="timeline-bar">
            <button type="button" className="btn icon" title="Back 10 seconds" onClick={() => seek(playhead - 10_000)}>⏮</button>
            <button type="button" className="btn primary icon" onClick={() => setPlaying((value) => !value)}>
              {playing ? '❚❚' : '▶'}
            </button>
            <button type="button" className="btn icon" title="Forward 10 seconds" onClick={() => seek(playhead + 10_000)}>⏭</button>

            <div className="segmented">
              {RATES.map((value) => (
                <button key={value} type="button" className={value === rate ? 'on' : ''} onClick={() => setRate(value)}>
                  {value}×
                </button>
              ))}
            </div>

            <span className="timeline-time">
              <span className="date">{clockDate(playhead)}</span>
              {clockTime(playhead)}
            </span>

            <span className="spacer" />

            {can('bookmarks.manage') ? (
              <button type="button" className="btn sm" onClick={() => setBookmarkOpen(true)}>⚑ Bookmark</button>
            ) : null}

            {activeJobs.length > 0 ? (
              <span className="badge info">
                {activeJobs.length} export{activeJobs.length > 1 ? 's' : ''} ·{' '}
                {Math.round((activeJobs[0]?.progress ?? 0) * 100)}%
              </span>
            ) : null}
          </div>

          <Timeline
            cameraIds={selectedIds}
            cameraNames={names}
            tracks={tracks}
            windowStart={window_.start}
            windowEnd={window_.end}
            playhead={playhead}
            selection={selection}
            onSeek={seek}
            onWindow={(start, end) => setWindow({ start, end })}
            onSelection={setSelection}
          />
        </div>
      </div>

      {exporting && selection ? (
        <Modal
          title="Export recorded video"
          onClose={() => setExporting(false)}
          footer={(
            <>
              <button type="button" className="btn" onClick={() => setExporting(false)}>Cancel</button>
              <button type="button" className="btn primary" onClick={() => void startExport()}>Queue export</button>
            </>
          )}
        >
          <p className="muted" style={{ marginTop: 0 }}>
            {clockDate(selection.start)} {clockTime(selection.start)} → {clockTime(selection.end)}
            {' · '}{duration(selection.end - selection.start)}
            {' · '}{selectedIds.length} camera{selectedIds.length > 1 ? 's' : ''}
          </p>
          <Field label="Label">
            <input
              className="input"
              value={exportLabel}
              placeholder="Case 2026-114 — gate incident"
              onChange={(event) => setExportLabel(event.target.value)}
            />
          </Field>
          <Field label="Format" hint="Stream copy keeps the original frames untouched. Annotated re-encodes with a burnt-in clock.">
            <select
              className="select"
              value={exportFormat}
              onChange={(event) => setExportFormat(event.target.value as 'mp4' | 'mp4-annotated')}
            >
              <option value="mp4">MP4 — stream copy</option>
              <option value="mp4-annotated">MP4 — with burnt-in timestamp</option>
            </select>
          </Field>
        </Modal>
      ) : null}

      {clipTarget ? (
        <Modal title="Add to an investigation" onClose={() => setClipTarget(null)}>
          {investigations.length === 0 ? (
            <p className="muted">No investigations yet. Create one from the Investigations tab.</p>
          ) : (
            <div className="stack">
              {investigations.map((investigation) => (
                <button
                  key={investigation.id}
                  type="button"
                  className="btn"
                  style={{ justifyContent: 'flex-start' }}
                  onClick={() => void addToInvestigation(investigation.id)}
                >
                  {investigation.name}
                  <span className="muted" style={{ marginLeft: 'auto' }}>{investigation.status}</span>
                </button>
              ))}
            </div>
          )}
        </Modal>
      ) : null}

      {bookmarkOpen ? (
        <Modal
          title="Bookmark"
          onClose={() => setBookmarkOpen(false)}
          footer={(
            <>
              <button type="button" className="btn" onClick={() => setBookmarkOpen(false)}>Cancel</button>
              <button type="button" className="btn primary" onClick={() => void saveBookmark()}>Save</button>
            </>
          )}
        >
          <Field label="What happened?">
            <input
              className="input"
              autoFocus
              value={bookmarkName}
              onChange={(event) => setBookmarkName(event.target.value)}
              placeholder="Two people forcing the side door"
            />
          </Field>
          <p className="muted" style={{ margin: 0 }}>
            {selection
              ? `${clockTime(selection.start)} → ${clockTime(selection.end)}`
              : clockTime(playhead)} · {selectedIds.length} camera{selectedIds.length > 1 ? 's' : ''}
          </p>
        </Modal>
      ) : null}
    </div>
  );
}
