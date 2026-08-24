import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, mediaUrl } from '../api/client';
import { onServerMessage } from '../api/socket';
import type { AnalyticsStatus, Detection, WatchlistHit } from '../api/types';
import { Empty, Modal } from '../components/ui';
import { fullStamp, relative } from '../format';
import { useCatalog } from '../store/catalog';
import { useSession } from '../store/session';
import { useToasts } from '../store/toasts';

/**
 * The detection database: what the recognition engines saw, and which of those
 * matched a watchlist. Face records are only visible to a role that holds the
 * biometric permission — the server enforces it, this page simply stops asking.
 */
export function Detections() {
  const { cameras, load } = useCatalog();
  const can = useSession((state) => state.can);
  const push = useToasts((state) => state.push);
  const navigate = useNavigate();

  const canFace = can('analytics.face');
  const [tab, setTab] = useState<'detections' | 'hits'>('detections');
  const [classes, setClasses] = useState<string[]>([]);
  const [cameraId, setCameraId] = useState('');
  const [text, setText] = useState('');
  const [from, setFrom] = useState('');
  const [detections, setDetections] = useState<Detection[]>([]);
  const [total, setTotal] = useState(0);
  const [hits, setHits] = useState<WatchlistHit[]>([]);
  const [status, setStatus] = useState<AnalyticsStatus | null>(null);
  const [selected, setSelected] = useState<Detection | null>(null);
  const [enrolling, setEnrolling] = useState<Detection | null>(null);

  const refresh = useCallback(async () => {
    const params = new URLSearchParams({ limit: '120' });
    if (classes.length > 0) params.set('classes', classes.join(','));
    if (cameraId) params.set('cameraIds', cameraId);
    if (text.trim()) params.set('text', text.trim());
    if (from) params.set('from', String(new Date(from).getTime()));
    const result = await api.get<{ objects: Detection[]; total: number }>(
      `/api/analytics/objects?${params.toString()}`,
    );
    setDetections(result.objects);
    setTotal(result.total);
  }, [classes, cameraId, text, from]);

  const refreshHits = useCallback(async () => {
    setHits(await api.get<WatchlistHit[]>('/api/analytics/hits?limit=200'));
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { void refreshHits(); }, [refreshHits]);
  useEffect(() => {
    api.get<AnalyticsStatus>('/api/analytics/status').then(setStatus).catch(() => undefined);
  }, []);

  useEffect(() => onServerMessage((type, payload) => {
    if (type === 'object.detected') void refresh();
    if (type === 'watchlist.hit') {
      const hit = payload as WatchlistHit;
      setHits((current) => [hit, ...current.filter((entry) => entry.id !== hit.id)].slice(0, 200));
    }
  }), [refresh]);

  const review = async (hit: WatchlistHit, decision: 'confirmed' | 'rejected') => {
    try {
      const updated = await api.post<WatchlistHit>(`/api/analytics/hits/${hit.id}/review`, { status: decision });
      setHits((current) => current.map((entry) => (entry.id === updated.id ? updated : entry)));
    } catch (error) {
      push({ kind: 'error', title: 'Could not record the review', body: error instanceof Error ? error.message : '' });
    }
  };

  const openInPlayback = (at: number, camera: string | null) => {
    if (!camera) return;
    navigate(`/playback?camera=${camera}&at=${at}`);
  };

  const toggleClass = (value: string) => {
    setClasses((current) => (current.includes(value)
      ? current.filter((entry) => entry !== value)
      : [...current, value]));
  };

  const pending = hits.filter((hit) => hit.status === 'candidate').length;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Detections</h1>
          <p>
            {total} detection{total === 1 ? '' : 's'} on record
            {status ? ` · ${status.engines.filter((engine) => engine.ok).map((engine) => engine.label).join(', ') || 'no engine running'}` : ''}
          </p>
        </div>
        <div className="spacer" />
        <div className="segmented">
          <button type="button" className={tab === 'detections' ? 'on' : ''} onClick={() => setTab('detections')}>
            All detections
          </button>
          <button type="button" className={tab === 'hits' ? 'on' : ''} onClick={() => setTab('hits')}>
            Watchlist hits{pending > 0 ? ` (${pending})` : ''}
          </button>
        </div>
      </div>

      {status && !status.policy.faceEnabled ? (
        <div className="panel" style={{ marginBottom: 14 }}>
          <div className="panel-body muted" style={{ padding: '10px 12px' }}>
            Face recognition is switched off system-wide. Plate reading is unaffected.
          </div>
        </div>
      ) : null}

      {tab === 'detections' ? (
        <div className="panel">
          <div className="panel-head" style={{ flexWrap: 'wrap' }}>
            <input
              className="input mono"
              style={{ width: 180 }}
              placeholder="Plate, or part of one"
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
            <select className="select" style={{ width: 180 }} value={cameraId} onChange={(event) => setCameraId(event.target.value)}>
              <option value="">All cameras</option>
              {cameras.map((camera) => <option key={camera.id} value={camera.id}>{camera.name}</option>)}
            </select>
            <input
              className="input mono"
              type="datetime-local"
              style={{ width: 200 }}
              value={from}
              onChange={(event) => setFrom(event.target.value)}
              title="Only detections after this moment"
            />
            <button type="button" className={`chip${classes.includes('plate') ? ' on' : ''}`} onClick={() => toggleClass('plate')}>
              plates
            </button>
            {canFace ? (
              <button type="button" className={`chip${classes.includes('face') ? ' on' : ''}`} onClick={() => toggleClass('face')}>
                faces
              </button>
            ) : null}
            <span className="spacer" />
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => { setText(''); setCameraId(''); setFrom(''); setClasses([]); }}
            >
              Reset
            </button>
          </div>

          {detections.length === 0 ? (
            <Empty title="Nothing detected yet">
              <p className="muted">
                Turn plate reading on for a camera under Admin → Cameras, then wait for something to drive past.
              </p>
            </Empty>
          ) : (
            <table className="grid">
              <thead>
                <tr>
                  <th style={{ width: 96 }}>Crop</th><th>Reading</th><th>Camera</th>
                  <th className="mono">When</th><th>Confidence</th><th>Frames</th><th />
                </tr>
              </thead>
              <tbody>
                {detections.map((detection) => (
                  <tr key={detection.id}>
                    <td>
                      {detection.thumb ? (
                        <img
                          src={mediaUrl(`/api/media/${detection.thumb}`)}
                          alt=""
                          style={{ width: 86, borderRadius: 3, background: '#000', cursor: 'pointer' }}
                          onClick={() => setSelected(detection)}
                        />
                      ) : <span className="muted">—</span>}
                    </td>
                    <td>
                      {detection.class === 'plate'
                        ? <strong className="mono" style={{ fontSize: 15 }}>{detection.text}</strong>
                        : <span className="badge">face</span>}
                      {detection.rawText && detection.rawText !== detection.text ? (
                        <div className="muted mono">read as {detection.rawText}</div>
                      ) : null}
                    </td>
                    <td>{detection.cameraName ?? '—'}</td>
                    <td className="mono nowrap">
                      {fullStamp(detection.at)}
                      <div className="muted">{relative(detection.at)}</div>
                    </td>
                    <td>{Math.round(detection.confidence * 100)}%</td>
                    <td className="muted">{detection.frames}</td>
                    <td className="actions">
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => openInPlayback(detection.at, detection.cameraId)}
                      >
                        Playback
                      </button>
                      {detection.class === 'face' && canFace && can('analytics.enroll') ? (
                        <>
                          {' '}
                          <button type="button" className="btn sm" onClick={() => setEnrolling(detection)}>
                            Enrol…
                          </button>
                        </>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <div className="panel">
          <div className="panel-head">
            <h2>Watchlist hits</h2>
            <span className="muted">
              A hit is a candidate until somebody confirms it. Nothing here is an identification on its own.
            </span>
          </div>
          {hits.length === 0 ? (
            <Empty title="No hits" />
          ) : (
            <table className="grid">
              <thead>
                <tr>
                  <th style={{ width: 96 }}>Crop</th><th>Entry</th><th>Camera</th>
                  <th className="mono">When</th><th>Score</th><th>Status</th><th />
                </tr>
              </thead>
              <tbody>
                {hits.map((hit) => (
                  <tr key={hit.id}>
                    <td>
                      {hit.thumb ? (
                        <img src={mediaUrl(`/api/media/${hit.thumb}`)} alt="" style={{ width: 86, borderRadius: 3 }} />
                      ) : <span className="muted">—</span>}
                    </td>
                    <td>
                      <strong>{hit.label ?? 'unknown entry'}</strong>
                      <div className="muted">{hit.watchlistName}{hit.text ? ` · ${hit.text}` : ''}</div>
                    </td>
                    <td>{hit.cameraName ?? '—'}</td>
                    <td className="mono nowrap">{fullStamp(hit.at)}</td>
                    <td>{Math.round(hit.score * 100)}%</td>
                    <td>
                      <span className={`badge ${hit.status === 'confirmed' ? 'alarm' : hit.status === 'rejected' ? 'ok' : 'warning'}`}>
                        {hit.status}
                      </span>
                      {hit.reviewedByName ? <div className="muted">{hit.reviewedByName}</div> : null}
                    </td>
                    <td className="actions">
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => openInPlayback(hit.at, hit.cameraId)}
                      >
                        Playback
                      </button>
                      {hit.status === 'candidate' ? (
                        <>
                          {' '}
                          <button type="button" className="btn sm danger" onClick={() => void review(hit, 'confirmed')}>
                            Confirm
                          </button>
                          {' '}
                          <button type="button" className="btn sm" onClick={() => void review(hit, 'rejected')}>
                            Not a match
                          </button>
                        </>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {selected ? (
        <Modal title={selected.class === 'plate' ? `Plate ${selected.text}` : 'Face detection'} onClose={() => setSelected(null)}>
          {selected.thumb ? (
            <img
              src={mediaUrl(`/api/media/${selected.thumb}`)}
              alt=""
              style={{ width: '100%', borderRadius: 4, marginBottom: 12, background: '#000' }}
            />
          ) : null}
          <table className="grid">
            <tbody>
              <tr><td className="muted">Camera</td><td>{selected.cameraName ?? '—'}</td></tr>
              <tr><td className="muted">Seen</td><td className="mono">{fullStamp(selected.at)}</td></tr>
              <tr><td className="muted">Frames</td><td>{selected.frames}</td></tr>
              <tr><td className="muted">Confidence</td><td>{Math.round(selected.confidence * 100)}%</td></tr>
              {selected.rawText ? <tr><td className="muted">Raw reading</td><td className="mono">{selected.rawText}</td></tr> : null}
              {selected.expiresAt ? (
                <tr><td className="muted">Deleted after</td><td className="mono">{fullStamp(selected.expiresAt)}</td></tr>
              ) : null}
              {Object.entries(selected.attributes).map(([key, value]) => (
                <tr key={key}><td className="muted">{key}</td><td className="mono">{String(value)}</td></tr>
              ))}
            </tbody>
          </table>
        </Modal>
      ) : null}

      {enrolling ? (
        <EnrolDialog detection={enrolling} onClose={() => setEnrolling(null)} />
      ) : null}
    </div>
  );
}

/**
 * Enrolling a face means holding somebody's biometric template. The dialog asks
 * for the two things that make that defensible — what authorises it, and when
 * it stops — because the server will refuse without them.
 */
function EnrolDialog({ detection, onClose }: { detection: Detection; onClose: () => void }) {
  const push = useToasts((state) => state.push);
  const [watchlists, setWatchlists] = useState<Array<{ id: string; name: string; kind: string }>>([]);
  const [watchlistId, setWatchlistId] = useState('');
  const [label, setLabel] = useState('');
  const [authority, setAuthority] = useState('');
  const [notes, setNotes] = useState('');
  const [days, setDays] = useState(90);

  useEffect(() => {
    api.get<Array<{ id: string; name: string; kind: string }>>('/api/analytics/watchlists')
      .then((lists) => {
        const faceLists = lists.filter((list) => list.kind === 'face');
        setWatchlists(faceLists);
        setWatchlistId(faceLists[0]?.id ?? '');
      })
      .catch(() => undefined);
  }, []);

  const submit = async () => {
    try {
      await api.post(`/api/analytics/watchlists/${watchlistId}/entries`, {
        label,
        fromObjectId: detection.id,
        authority,
        notes,
        expiresInDays: days,
      });
      push({ kind: 'info', title: 'Enrolled', body: `${label} expires in ${days} days` });
      onClose();
    } catch (error) {
      push({ kind: 'error', title: 'Could not enrol', body: error instanceof Error ? error.message : '' });
    }
  };

  return (
    <Modal
      title="Enrol this face onto a watchlist"
      onClose={onClose}
      footer={(
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="btn primary"
            disabled={!watchlistId || !label || authority.trim().length < 3}
            onClick={() => void submit()}
          >
            Enrol
          </button>
        </>
      )}
    >
      {watchlists.length === 0 ? (
        <p className="muted">There are no face watchlists. An administrator creates one under Admin → Analytics.</p>
      ) : (
        <>
          <div className="field">
            <label>Watchlist</label>
            <select className="select" value={watchlistId} onChange={(event) => setWatchlistId(event.target.value)}>
              {watchlists.map((list) => <option key={list.id} value={list.id}>{list.name}</option>)}
            </select>
          </div>
          <div className="field">
            <label>Label</label>
            <input className="input" value={label} onChange={(event) => setLabel(event.target.value)} />
          </div>
          <div className="field">
            <label>Authority</label>
            <input
              className="input"
              placeholder="Consent record, case number or policy reference"
              value={authority}
              onChange={(event) => setAuthority(event.target.value)}
            />
            <span className="hint">Required. Recorded in the audit trail against your account.</span>
          </div>
          <div className="field">
            <label>Expires after</label>
            <select className="select" value={days} onChange={(event) => setDays(Number(event.target.value))}>
              <option value={7}>7 days</option>
              <option value={30}>30 days</option>
              <option value={90}>90 days</option>
              <option value={365}>1 year</option>
            </select>
            <span className="hint">The template is deleted automatically when it expires.</span>
          </div>
          <div className="field">
            <label>Notes</label>
            <textarea className="textarea" value={notes} onChange={(event) => setNotes(event.target.value)} />
          </div>
        </>
      )}
    </Modal>
  );
}
