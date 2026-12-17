import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import type { AnalyticsPolicy, AnalyticsStatus, Watchlist, WatchlistEntry } from '../api/types';
import { Confirm, Empty, Field, Modal } from '../components/ui';
import { fullStamp, relative } from '../format';
import { useSession } from '../store/session';
import { useToasts } from '../store/toasts';

/**
 * Where somebody decides what this system is allowed to recognise. The face
 * switch is presented as the consequential thing it is, rather than as another
 * checkbox in a list.
 */
export function AnalyticsAdmin() {
  const can = useSession((state) => state.can);
  const push = useToasts((state) => state.push);

  const [status, setStatus] = useState<AnalyticsStatus | null>(null);
  const [policy, setPolicy] = useState<AnalyticsPolicy | null>(null);
  const [watchlists, setWatchlists] = useState<Watchlist[]>([]);
  const [openList, setOpenList] = useState<Watchlist | null>(null);
  const [entries, setEntries] = useState<WatchlistEntry[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmFace, setConfirmFace] = useState(false);
  const [removing, setRemoving] = useState<Watchlist | null>(null);
  const [addingPlate, setAddingPlate] = useState(false);

  const refresh = useCallback(async () => {
    const [next, lists] = await Promise.all([
      api.get<AnalyticsStatus>('/api/analytics/status'),
      api.get<Watchlist[]>('/api/analytics/watchlists'),
    ]);
    setStatus(next);
    setPolicy(next.policy);
    setWatchlists(lists);
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const openEntries = async (list: Watchlist) => {
    setOpenList(list);
    setEntries(await api.get<WatchlistEntry[]>(`/api/analytics/watchlists/${list.id}/entries`));
  };

  const savePolicy = async (patch: Partial<AnalyticsPolicy>) => {
    try {
      const saved = await api.put<AnalyticsPolicy>('/api/analytics/policy', patch);
      setPolicy(saved);
      push({ kind: 'info', title: 'Analytics policy saved' });
    } catch (error) {
      push({ kind: 'error', title: 'Could not save', body: error instanceof Error ? error.message : '' });
    }
  };

  if (!policy || !status) return <Empty title="Loading analytics settings…" />;

  return (
    <>
      <div className="panel">
        <div className="panel-head">
          <h2>Engines</h2>
        </div>
        <table className="grid">
          <tbody>
            {status.engines.map((engine) => (
              <tr key={engine.id}>
                <td style={{ width: 200 }}><strong>{engine.label}</strong></td>
                <td>
                  <span className={`badge ${engine.ok ? 'ok' : 'warning'}`}>{engine.ok ? 'ready' : 'unavailable'}</span>
                </td>
                <td className="muted">{engine.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="panel">
        <div className="panel-head">
          <h2>Plate detector</h2>
        </div>
        <div className="panel-body">
          <p className="muted" style={{ marginTop: 0 }}>
            How plates are found in the frame before they are read. The heuristic needs no model and, on the
            scenes this system has been measured against, reads more plates than the network does. Automatic
            runs the heuristic first and only asks the network when the heuristic finds nothing, so it can add
            a read but never lose one.
          </p>
          <div className="segmented" style={{ marginBottom: 12 }}>
            {(['auto', 'gradient', 'neural'] as const).map((option) => (
              <button
                key={option}
                type="button"
                className={policy.plateDetector === option ? 'on' : ''}
                disabled={!can('analytics.manage')}
                onClick={() => void savePolicy({ plateDetector: option })}
              >
                {option === 'auto' ? 'Automatic' : option === 'gradient' ? 'Heuristic only' : 'Network only'}
              </button>
            ))}
          </div>
          <table className="grid">
            <tbody>
              {(status.plateDetectors ?? []).map((detector) => (
                <tr key={detector.id}>
                  <td style={{ width: 220 }}>
                    <strong>{detector.label}</strong>
                    {detector.active ? <span className="badge ok" style={{ marginLeft: 6 }}>in use</span> : null}
                  </td>
                  <td>
                    <span className={`badge ${detector.ok ? 'ok' : 'warning'}`}>
                      {detector.ok ? 'available' : 'unavailable'}
                    </span>
                  </td>
                  <td className="muted">{detector.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <h2>Biometric identification</h2>
          <span className="spacer" />
          <span className={`badge ${policy.faceEnabled ? 'alarm' : ''}`}>
            {policy.faceEnabled ? 'ON — faces are being matched' : 'off'}
          </span>
        </div>
        <div className="panel-body">
          <p className="muted" style={{ marginTop: 0 }}>
            Face recognition matches people against a named list. Where you are may require notice, a stated
            lawful basis, or consent before it runs, and some places prohibit it outright — this switch does not
            check any of that for you. Plate reading is separate and unaffected.
          </p>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={policy.faceEnabled}
              disabled={!can('analytics.manage')}
              onChange={(event) => {
                if (event.target.checked) setConfirmFace(true);
                else void savePolicy({ faceEnabled: false });
              }}
            />
            <span>Allow face recognition on this system</span>
          </label>

          <div className="field-row" style={{ marginTop: 12 }}>
            <Field label="Face detections kept for" hint="Templates are deleted with the detection.">
              <input
                className="input"
                type="number"
                min={1}
                max={365}
                value={policy.faceRetentionDays}
                disabled={!can('analytics.manage')}
                onChange={(event) => setPolicy({ ...policy, faceRetentionDays: Number(event.target.value) })}
                onBlur={() => void savePolicy({ faceRetentionDays: policy.faceRetentionDays })}
              />
            </Field>
            <Field label="Plate reads kept for">
              <input
                className="input"
                type="number"
                min={1}
                max={730}
                value={policy.plateRetentionDays}
                disabled={!can('analytics.manage')}
                onChange={(event) => setPolicy({ ...policy, plateRetentionDays: Number(event.target.value) })}
                onBlur={() => void savePolicy({ plateRetentionDays: policy.plateRetentionDays })}
              />
            </Field>
          </div>

          <Field label="Longest a watchlist entry may last (days)" hint="Enrolments cannot be made to outlive this.">
            <input
              className="input"
              type="number"
              min={1}
              max={1095}
              value={policy.maxEntryDays}
              disabled={!can('analytics.manage')}
              onChange={(event) => setPolicy({ ...policy, maxEntryDays: Number(event.target.value) })}
              onBlur={() => void savePolicy({ maxEntryDays: policy.maxEntryDays })}
            />
          </Field>

          <Field label="Notice text" hint="Intended for on-site signage and the privacy notice you publish.">
            <textarea
              className="textarea"
              value={policy.noticeText}
              disabled={!can('analytics.manage')}
              onChange={(event) => setPolicy({ ...policy, noticeText: event.target.value })}
              onBlur={() => void savePolicy({ noticeText: policy.noticeText })}
            />
          </Field>

          {can('analytics.manage') ? (
            <button
              type="button"
              className="btn"
              onClick={() => {
                void api.post<{ objects: number; entries: number }>('/api/analytics/purge')
                  .then((purged) => push({
                    kind: 'info',
                    title: 'Retention sweep run',
                    body: `${purged.objects} detection(s) and ${purged.entries} expired entr(ies) removed`,
                  }))
                  .catch(() => undefined);
              }}
            >
              Run retention sweep now
            </button>
          ) : null}
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <h2>Watchlists</h2>
          <span className="muted">What the engines are looking for.</span>
          <span className="spacer" />
          {can('analytics.manage') ? (
            <button type="button" className="btn primary" onClick={() => setCreating(true)}>New watchlist</button>
          ) : null}
        </div>
        {watchlists.length === 0 ? (
          <Empty title="No watchlists">
            <p className="muted">A watchlist is a set of plates or faces the system should raise an alarm for.</p>
          </Empty>
        ) : (
          <table className="grid">
            <thead>
              <tr><th>Name</th><th>Kind</th><th>Purpose</th><th>Entries</th><th>Severity</th><th /></tr>
            </thead>
            <tbody>
              {watchlists.map((list) => (
                <tr key={list.id}>
                  <td>
                    <strong>{list.name}</strong>
                    {!list.enabled ? <span className="badge" style={{ marginLeft: 6 }}>paused</span> : null}
                  </td>
                  <td><span className={`badge ${list.kind === 'face' ? 'warning' : 'info'}`}>{list.kind}</span></td>
                  <td className="muted">{list.purpose || '—'}</td>
                  <td>{list.entryCount ?? 0}</td>
                  <td>{list.severity}</td>
                  <td className="actions">
                    <button type="button" className="btn sm" onClick={() => void openEntries(list)}>Entries</button>
                    {can('analytics.manage') ? (
                      <>
                        {' '}
                        <button
                          type="button"
                          className="btn sm"
                          onClick={() => {
                            void api.patch(`/api/analytics/watchlists/${list.id}`, { enabled: !list.enabled })
                              .then(refresh).catch(() => undefined);
                          }}
                        >
                          {list.enabled ? 'Pause' : 'Resume'}
                        </button>
                        {' '}
                        <button type="button" className="btn sm danger" onClick={() => setRemoving(list)}>Delete</button>
                      </>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {confirmFace ? (
        <Confirm
          title="Turn on face recognition?"
          danger
          confirmLabel="Turn it on"
          message={
            'From now on, faces seen by cameras you enable will be matched against your face watchlists, and a '
            + 'biometric template will be created for each match. This is recorded in the audit trail against '
            + 'your account. Make sure notice, lawful basis and retention are settled before continuing.'
          }
          onClose={() => setConfirmFace(false)}
          onConfirm={() => void savePolicy({ faceEnabled: true })}
        />
      ) : null}

      {creating ? (
        <WatchlistDialog
          onClose={() => setCreating(false)}
          onSaved={() => { setCreating(false); void refresh(); }}
        />
      ) : null}

      {removing ? (
        <Confirm
          title={`Delete "${removing.name}"`}
          danger
          confirmLabel="Delete watchlist"
          message="The list and every entry on it, including any biometric templates, are deleted."
          onClose={() => setRemoving(null)}
          onConfirm={() => {
            void api.delete(`/api/analytics/watchlists/${removing.id}`).then(refresh).catch(() => undefined);
          }}
        />
      ) : null}

      {openList ? (
        <Modal title={`${openList.name} — entries`} wide onClose={() => setOpenList(null)}>
          <p className="muted" style={{ marginTop: 0 }}>{openList.purpose}</p>
          {openList.kind === 'plate' && can('analytics.enroll') ? (
            <button type="button" className="btn" style={{ marginBottom: 12 }} onClick={() => setAddingPlate(true)}>
              Add a plate
            </button>
          ) : null}
          {openList.kind === 'face' ? (
            <p className="muted">Faces are enrolled from a detection, on the Detections page.</p>
          ) : null}

          {entries.length === 0 ? (
            <Empty title="No entries yet" />
          ) : (
            <table className="grid">
              <thead>
                <tr><th>Label</th><th>Match on</th><th>Authority</th><th className="mono">Expires</th><th /></tr>
              </thead>
              <tbody>
                {entries.map((entry) => (
                  <tr key={entry.id}>
                    <td>
                      <strong>{entry.label}</strong>
                      {entry.notes ? <div className="muted">{entry.notes}</div> : null}
                    </td>
                    <td className="mono">{entry.plate || (entry.hasTemplate ? 'face template' : '—')}</td>
                    <td className="muted">{entry.authority || '—'}</td>
                    <td className="mono">
                      {fullStamp(entry.expiresAt)}
                      <div className="muted">{relative(entry.expiresAt)}</div>
                    </td>
                    <td className="actions">
                      {can('analytics.enroll') ? (
                        <button
                          type="button"
                          className="btn sm danger"
                          onClick={() => {
                            void api.delete(`/api/analytics/entries/${entry.id}`)
                              .then(() => openEntries(openList))
                              .catch(() => undefined);
                          }}
                        >
                          Remove
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {addingPlate ? (
            <PlateEntryDialog
              watchlist={openList}
              maxDays={policy.maxEntryDays}
              onClose={() => setAddingPlate(false)}
              onSaved={() => { setAddingPlate(false); void openEntries(openList); void refresh(); }}
            />
          ) : null}
        </Modal>
      ) : null}
    </>
  );
}

function WatchlistDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const push = useToasts((state) => state.push);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'plate' | 'face'>('plate');
  const [purpose, setPurpose] = useState('');
  const [severity, setSeverity] = useState('alarm');

  const submit = async () => {
    try {
      await api.post('/api/analytics/watchlists', { name, kind, purpose, severity });
      onSaved();
    } catch (error) {
      push({ kind: 'error', title: 'Could not create', body: error instanceof Error ? error.message : '' });
    }
  };

  return (
    <Modal
      title="New watchlist"
      onClose={onClose}
      footer={(
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn primary" disabled={!name} onClick={() => void submit()}>Create</button>
        </>
      )}
    >
      <Field label="Name">
        <input className="input" autoFocus value={name} onChange={(event) => setName(event.target.value)} />
      </Field>
      <Field label="Kind">
        <select className="select" value={kind} onChange={(event) => setKind(event.target.value as 'plate' | 'face')}>
          <option value="plate">Licence plates</option>
          <option value="face">Faces (biometric)</option>
        </select>
      </Field>
      <Field
        label="Purpose"
        hint={kind === 'face'
          ? 'Required for a face list: why it exists and under what authority.'
          : 'Why this list exists.'}
      >
        <textarea className="textarea" value={purpose} onChange={(event) => setPurpose(event.target.value)} />
      </Field>
      <Field label="Raise hits as">
        <select className="select" value={severity} onChange={(event) => setSeverity(event.target.value)}>
          <option value="info">info</option>
          <option value="warning">warning</option>
          <option value="alarm">alarm</option>
          <option value="critical">critical</option>
        </select>
      </Field>
    </Modal>
  );
}

function PlateEntryDialog(props: {
  watchlist: Watchlist;
  maxDays: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const push = useToasts((state) => state.push);
  const [label, setLabel] = useState('');
  const [plate, setPlate] = useState('');
  const [authority, setAuthority] = useState('');
  const [days, setDays] = useState(Math.min(90, props.maxDays));

  const submit = async () => {
    try {
      await api.post(`/api/analytics/watchlists/${props.watchlist.id}/entries`, {
        label, plate, authority, expiresInDays: days,
      });
      props.onSaved();
    } catch (error) {
      push({ kind: 'error', title: 'Could not add', body: error instanceof Error ? error.message : '' });
    }
  };

  return (
    <Modal
      title={`Add a plate to ${props.watchlist.name}`}
      onClose={props.onClose}
      footer={(
        <>
          <button type="button" className="btn" onClick={props.onClose}>Cancel</button>
          <button type="button" className="btn primary" disabled={!label || !plate} onClick={() => void submit()}>
            Add
          </button>
        </>
      )}
    >
      <Field label="Label">
        <input className="input" autoFocus value={label} onChange={(event) => setLabel(event.target.value)} />
      </Field>
      <Field label="Plate" hint="Spaces and dashes are ignored when matching.">
        <input
          className="input mono"
          value={plate}
          onChange={(event) => setPlate(event.target.value.toUpperCase())}
        />
      </Field>
      <Field label="Authority" hint="Who decided this plate belongs on the list.">
        <input className="input" value={authority} onChange={(event) => setAuthority(event.target.value)} />
      </Field>
      <Field label="Expires after (days)">
        <input
          className="input"
          type="number"
          min={1}
          max={props.maxDays}
          value={days}
          onChange={(event) => setDays(Number(event.target.value))}
        />
      </Field>
    </Modal>
  );
}
