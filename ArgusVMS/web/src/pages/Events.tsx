import { useCallback, useEffect, useState } from 'react';
import { api, mediaUrl } from '../api/client';
import { onServerMessage } from '../api/socket';
import type { VmsEvent } from '../api/types';
import { Empty, Modal, SeverityBadge } from '../components/ui';
import { clockTime, fullStamp, relative } from '../format';
import { useCatalog } from '../store/catalog';
import { useSession } from '../store/session';
import { useToasts } from '../store/toasts';

const TYPES = ['motion', 'camera.offline', 'camera.online', 'manual'];
const SEVERITIES = ['info', 'warning', 'alarm', 'critical'];

export function Events() {
  const { cameras, load } = useCatalog();
  const can = useSession((state) => state.can);
  const push = useToasts((state) => state.push);

  const [events, setEvents] = useState<VmsEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [types, setTypes] = useState<string[]>([]);
  const [severities, setSeverities] = useState<string[]>([]);
  const [cameraId, setCameraId] = useState('');
  const [unackOnly, setUnackOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<VmsEvent | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({ limit: '200' });
    if (types.length) params.set('types', types.join(','));
    if (severities.length) params.set('severities', severities.join(','));
    if (cameraId) params.set('cameraIds', cameraId);
    if (unackOnly) params.set('unacknowledged', 'true');
    if (search.trim()) params.set('search', search.trim());
    try {
      const result = await api.get<{ events: VmsEvent[]; total: number }>(`/api/events?${params.toString()}`);
      setEvents(result.events);
      setTotal(result.total);
    } finally {
      setLoading(false);
    }
  }, [types, severities, cameraId, unackOnly, search]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => onServerMessage((type, payload) => {
    if (type === 'event.new') {
      const event = payload as VmsEvent;
      setEvents((current) => [event, ...current].slice(0, 200));
      setTotal((current) => current + 1);
    } else if (type === 'event.updated') {
      const event = payload as VmsEvent;
      setEvents((current) => current.map((entry) => (entry.id === event.id ? event : entry)));
    }
  }), []);

  const toggle = (list: string[], value: string, set: (next: string[]) => void) => {
    set(list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value]);
  };

  const acknowledge = async (event: VmsEvent) => {
    try {
      const updated = await api.post<VmsEvent>(`/api/events/${event.id}/ack`);
      setEvents((current) => current.map((entry) => (entry.id === updated.id ? updated : entry)));
      if (selected?.id === updated.id) setSelected(updated);
    } catch (error) {
      push({ kind: 'error', title: 'Could not acknowledge', body: error instanceof Error ? error.message : '' });
    }
  };

  const acknowledgeAll = async () => {
    const result = await api.post<{ acknowledged: number }>('/api/events/ack-all');
    push({ kind: 'info', title: `Acknowledged ${result.acknowledged} event(s)` });
    void refresh();
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Events &amp; alarms</h1>
          <p>{total} event{total === 1 ? '' : 's'} match the current filter.</p>
        </div>
        <div className="spacer" />
        {can('events.ack') ? (
          <button type="button" className="btn" onClick={() => void acknowledgeAll()}>Acknowledge all</button>
        ) : null}
        <button type="button" className="btn ghost" onClick={() => void refresh()} disabled={loading}>Refresh</button>
      </div>

      <div className="panel">
        <div className="panel-head" style={{ flexWrap: 'wrap' }}>
          <input
            className="input"
            style={{ width: 220 }}
            placeholder="Search messages…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <select className="select" style={{ width: 190 }} value={cameraId} onChange={(event) => setCameraId(event.target.value)}>
            <option value="">All cameras</option>
            {cameras.map((camera) => <option key={camera.id} value={camera.id}>{camera.name}</option>)}
          </select>
          {TYPES.map((type) => (
            <button
              key={type}
              type="button"
              className={`chip${types.includes(type) ? ' on' : ''}`}
              onClick={() => toggle(types, type, setTypes)}
            >
              {type}
            </button>
          ))}
          {SEVERITIES.map((severity) => (
            <button
              key={severity}
              type="button"
              className={`chip${severities.includes(severity) ? ' on' : ''}`}
              onClick={() => toggle(severities, severity, setSeverities)}
            >
              {severity}
            </button>
          ))}
          <button
            type="button"
            className={`chip${unackOnly ? ' on' : ''}`}
            onClick={() => setUnackOnly((value) => !value)}
          >
            unacknowledged
          </button>
        </div>

        {events.length === 0 ? (
          <Empty title="Nothing to show">
            <p className="muted">No events match these filters.</p>
          </Empty>
        ) : (
          <div>
            {events.map((event) => (
              <div
                key={event.id}
                className={`event-row${event.ackAt === null ? ' unread' : ''}`}
                onClick={() => setSelected(event)}
              >
                {event.thumb
                  ? <img src={mediaUrl(`/api/media/${event.thumb}`)} alt="" />
                  : <div style={{ width: 76, height: 44, background: '#0d1219', borderRadius: 3, flex: '0 0 auto' }} />}
                <div className="body">
                  <div className="headline">
                    <SeverityBadge severity={event.severity} />
                    <strong>{event.message || event.type}</strong>
                    {event.ackAt !== null ? <span className="badge ok">ack</span> : null}
                  </div>
                  <div className="detail">
                    {event.cameraName ?? 'System'} · {fullStamp(event.startedAt)} · {relative(event.startedAt)}
                    {event.endedAt ? ` · lasted ${Math.round((event.endedAt - event.startedAt) / 1000)}s` : ''}
                  </div>
                </div>
                {can('events.ack') && event.ackAt === null ? (
                  <button
                    type="button"
                    className="btn sm"
                    onClick={(mouse) => { mouse.stopPropagation(); void acknowledge(event); }}
                  >
                    Acknowledge
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>

      {selected ? (
        <Modal title={selected.message || selected.type} onClose={() => setSelected(null)}>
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
              <tr><td className="muted">Type</td><td className="mono">{selected.type}</td></tr>
              <tr><td className="muted">Severity</td><td><SeverityBadge severity={selected.severity} /></td></tr>
              <tr><td className="muted">Started</td><td className="mono">{fullStamp(selected.startedAt)}</td></tr>
              <tr>
                <td className="muted">Ended</td>
                <td className="mono">{selected.endedAt ? clockTime(selected.endedAt) : 'still open'}</td>
              </tr>
              <tr>
                <td className="muted">Acknowledged</td>
                <td>{selected.ackAt ? `${selected.ackByName ?? 'somebody'} · ${fullStamp(selected.ackAt)}` : 'no'}</td>
              </tr>
              {Object.entries(selected.meta).map(([key, value]) => (
                <tr key={key}><td className="muted">{key}</td><td className="mono">{String(value)}</td></tr>
              ))}
            </tbody>
          </table>
        </Modal>
      ) : null}
    </div>
  );
}
