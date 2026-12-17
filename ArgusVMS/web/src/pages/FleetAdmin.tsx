import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import type { AccessTag, DispatchPolicy, Drone, DroneOverview, Gate } from '../api/types';
import { Confirm, Empty, Field, Modal } from '../components/ui';
import { fullStamp } from '../format';
import { useCatalog } from '../store/catalog';
import { useSession } from '../store/session';
import { useToasts } from '../store/toasts';

/** Gates, the tag register, aircraft and the rules that propose flights. */
export function FleetAdmin() {
  const can = useSession((state) => state.can);
  const push = useToasts((state) => state.push);
  const { cameras, load } = useCatalog();

  const [gates, setGates] = useState<Gate[]>([]);
  const [tags, setTags] = useState<AccessTag[]>([]);
  const [overview, setOverview] = useState<DroneOverview | null>(null);
  const [editingGate, setEditingGate] = useState<Partial<Gate> | null>(null);
  const [addingTag, setAddingTag] = useState(false);
  const [tagDraft, setTagDraft] = useState({ tagId: '', label: '', plate: '' });
  const [editingDrone, setEditingDrone] = useState<Partial<Drone> | null>(null);
  const [removingDrone, setRemovingDrone] = useState<Drone | null>(null);

  const refresh = useCallback(async () => {
    const [gateList, tagList, droneOverview] = await Promise.all([
      api.get<Gate[]>('/api/access/gates').catch(() => [] as Gate[]),
      api.get<AccessTag[]>('/api/access/tags').catch(() => [] as AccessTag[]),
      api.get<DroneOverview>('/api/drones').catch(() => null),
    ]);
    setGates(gateList);
    setTags(tagList);
    setOverview(droneOverview);
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { void refresh(); }, [refresh]);

  const savePolicy = async (patch: Partial<DispatchPolicy>) => {
    try {
      const policy = await api.put<DispatchPolicy>('/api/drones/policy', patch);
      setOverview((current) => (current ? { ...current, policy } : current));
    } catch (error) {
      push({ kind: 'error', title: 'Could not save', body: error instanceof Error ? error.message : '' });
    }
  };

  const saveGate = async () => {
    if (!editingGate) return;
    const body = {
      name: editingGate.name,
      cameraId: editingGate.cameraId ?? null,
      latitude: Number(editingGate.latitude),
      longitude: Number(editingGate.longitude),
      tagWindowSeconds: Number(editingGate.tagWindowSeconds ?? 20),
      enabled: editingGate.enabled ?? true,
    };
    try {
      if (editingGate.id) await api.patch(`/api/access/gates/${editingGate.id}`, body);
      else await api.post('/api/access/gates', body);
      setEditingGate(null);
      void refresh();
    } catch (error) {
      push({ kind: 'error', title: 'Could not save gate', body: error instanceof Error ? error.message : '' });
    }
  };

  const saveDrone = async () => {
    if (!editingDrone) return;
    const body = {
      name: editingDrone.name,
      adapter: editingDrone.adapter ?? 'simulator',
      home: editingDrone.home,
      cameraId: editingDrone.cameraId ?? null,
      enabled: editingDrone.enabled ?? true,
      limits: editingDrone.limits,
    };
    try {
      if (editingDrone.id) await api.patch(`/api/drones/${editingDrone.id}`, body);
      else await api.post('/api/drones', body);
      setEditingDrone(null);
      void refresh();
    } catch (error) {
      push({ kind: 'error', title: 'Could not save aircraft', body: error instanceof Error ? error.message : '' });
    }
  };

  const policy = overview?.policy;

  return (
    <>
      <div className="panel">
        <div className="panel-head">
          <h2>Gates</h2>
          <span className="muted">A gate pairs a camera with the tag reader on the same barrier.</span>
          <span className="spacer" />
          {can('access.manage') ? (
            <button
              type="button"
              className="btn primary"
              onClick={() => setEditingGate({ name: '', latitude: 0, longitude: 0, tagWindowSeconds: 20, enabled: true })}
            >
              Add gate
            </button>
          ) : null}
        </div>
        {gates.length === 0 ? <Empty title="No gates configured" /> : (
          <table className="grid">
            <thead>
              <tr><th>Name</th><th>Camera</th><th className="mono">Position</th><th>Tag window</th><th /></tr>
            </thead>
            <tbody>
              {gates.map((gate) => (
                <tr key={gate.id}>
                  <td>
                    <strong>{gate.name}</strong>
                    {!gate.enabled ? <span className="badge" style={{ marginLeft: 6 }}>disabled</span> : null}
                  </td>
                  <td>{gate.cameraName ?? <span className="muted">none</span>}</td>
                  <td className="mono">{gate.latitude.toFixed(5)}, {gate.longitude.toFixed(5)}</td>
                  <td>±{gate.tagWindowSeconds}s</td>
                  <td className="actions">
                    {can('access.manage') ? (
                      <button type="button" className="btn sm" onClick={() => setEditingGate(gate)}>Edit</button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="panel">
        <div className="panel-head">
          <h2>Tag register</h2>
          <span className="muted">
            Credentials the access system may present. Readers post to <code>/api/access/reads</code>.
          </span>
          <span className="spacer" />
          {can('access.manage') ? (
            <button type="button" className="btn" onClick={() => setAddingTag(true)}>Register tag</button>
          ) : null}
        </div>
        {tags.length === 0 ? <Empty title="No tags registered" /> : (
          <table className="grid">
            <thead>
              <tr>
                <th>Label</th><th className="mono">Tag</th><th className="mono">Plate</th>
                <th>Held by</th><th>Source</th><th>Expires</th><th />
              </tr>
            </thead>
            <tbody>
              {tags.map((tag) => (
                <tr key={tag.id}>
                  <td>
                    {tag.label}
                    {!tag.active ? <span className="badge" style={{ marginLeft: 6 }}>inactive</span> : null}
                  </td>
                  <td className="mono">{tag.tagId}</td>
                  <td className="mono">{tag.plate || '—'}</td>
                  <td>{tag.cardholder || <span className="muted">—</span>}</td>
                  <td>
                    {tag.source === 'manual'
                      ? <span className="muted">entered here</span>
                      : <span className="badge info">{tag.source}</span>}
                  </td>
                  <td className="muted">{tag.expiresAt ? fullStamp(tag.expiresAt) : 'never'}</td>
                  <td className="actions">
                    {can('access.manage') && tag.source === 'manual' ? (
                      <button
                        type="button"
                        className="btn sm danger"
                        onClick={() => {
                          void api.delete(`/api/access/tags/${tag.id}`).then(refresh).catch(() => undefined);
                        }}
                      >
                        Remove
                      </button>
                    ) : null}
                    {tag.source !== 'manual' ? (
                      <span className="muted" title="Revoke it in the access control system instead.">
                        owned upstream
                      </span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="panel">
        <div className="panel-head">
          <h2>Aircraft</h2>
          <span className="spacer" />
          {can('drone.manage') ? (
            <button
              type="button"
              className="btn primary"
              onClick={() => setEditingDrone({
                name: '', adapter: 'simulator', enabled: true,
                home: { latitude: 0, longitude: 0 },
                limits: {
                  maxRangeM: 500, cruiseAltitudeM: 50, maxAltitudeM: 120, cruiseSpeedMs: 15,
                  enduranceSeconds: 1200, reservePercent: 30, maxMissionSeconds: 600,
                  curfewStartMinute: 0, curfewEndMinute: 1440,
                },
              })}
            >
              Add aircraft
            </button>
          ) : null}
        </div>
        {(overview?.drones.length ?? 0) === 0 ? <Empty title="No aircraft configured" /> : (
          <table className="grid">
            <thead>
              <tr><th>Name</th><th>Adapter</th><th>State</th><th>Range</th><th>Reserve</th><th>Hours</th><th /></tr>
            </thead>
            <tbody>
              {overview!.drones.map((drone) => (
                <tr key={drone.id}>
                  <td>
                    <strong>{drone.name}</strong>
                    <div className="muted mono">{drone.home.latitude.toFixed(5)}, {drone.home.longitude.toFixed(5)}</div>
                  </td>
                  <td className="mono">{drone.adapter}</td>
                  <td>{drone.state} · {drone.batteryPercent.toFixed(0)}%</td>
                  <td>{drone.limits.maxRangeM} m</td>
                  <td>{drone.limits.reservePercent}%</td>
                  <td className="mono">
                    {String(Math.floor(drone.limits.curfewStartMinute / 60)).padStart(2, '0')}:00–
                    {String(Math.floor(drone.limits.curfewEndMinute / 60)).padStart(2, '0')}:00
                  </td>
                  <td className="actions">
                    {can('drone.manage') ? (
                      <>
                        <button type="button" className="btn sm" onClick={() => setEditingDrone(drone)}>Edit</button>
                        {' '}
                        <button type="button" className="btn sm danger" onClick={() => setRemovingDrone(drone)}>
                          Remove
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

      {policy ? (
        <div className="panel">
          <div className="panel-head"><h2>Dispatch rules</h2></div>
          <div className="panel-body">
            <p className="muted" style={{ marginTop: 0 }}>
              Events can propose a flight; they cannot start one. There is deliberately no setting here that
              launches an aircraft without a person authorising it — in most jurisdictions a flight needs a
              remote pilot in command who is answerable for it.
            </p>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={policy.enabled}
                disabled={!can('drone.manage')}
                onChange={(event) => void savePolicy({ enabled: event.target.checked })}
              />
              <span>Let events propose flights</span>
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={policy.pursuitEnabled}
                disabled={!can('drone.manage')}
                onChange={(event) => void savePolicy({ pursuitEnabled: event.target.checked })}
              />
              <span>Retask an airborne aircraft when the same vehicle is seen on another camera</span>
            </label>
            <div className="field-row" style={{ marginTop: 12 }}>
              <Field label="Events that propose a flight" hint="Comma separated.">
                <input
                  className="input mono"
                  defaultValue={policy.eventTypes.join(',')}
                  disabled={!can('drone.manage')}
                  onBlur={(event) => void savePolicy({
                    eventTypes: event.target.value.split(',').map((entry) => entry.trim()).filter(Boolean),
                  })}
                />
              </Field>
              <Field label="A proposal lapses after (seconds)">
                <input
                  className="input"
                  type="number"
                  min={15}
                  max={900}
                  defaultValue={policy.proposalTtlSeconds}
                  disabled={!can('drone.manage')}
                  onBlur={(event) => void savePolicy({ proposalTtlSeconds: Number(event.target.value) })}
                />
              </Field>
            </div>
          </div>
        </div>
      ) : null}

      {editingGate ? (
        <Modal
          title={editingGate.id ? `Edit ${editingGate.name}` : 'Add a gate'}
          onClose={() => setEditingGate(null)}
          footer={(
            <>
              <button type="button" className="btn" onClick={() => setEditingGate(null)}>Cancel</button>
              <button type="button" className="btn primary" onClick={() => void saveGate()}>Save</button>
            </>
          )}
        >
          <Field label="Name">
            <input
              className="input"
              value={editingGate.name ?? ''}
              onChange={(event) => setEditingGate({ ...editingGate, name: event.target.value })}
            />
          </Field>
          <Field label="Camera watching this gate" hint="Plate reads from this camera are matched against tag reads.">
            <select
              className="select"
              value={editingGate.cameraId ?? ''}
              onChange={(event) => setEditingGate({ ...editingGate, cameraId: event.target.value || null })}
            >
              <option value="">None</option>
              {cameras.map((camera) => <option key={camera.id} value={camera.id}>{camera.name}</option>)}
            </select>
          </Field>
          <div className="field-row">
            <Field label="Latitude">
              <input
                className="input mono"
                type="number"
                step="0.000001"
                value={editingGate.latitude ?? 0}
                onChange={(event) => setEditingGate({ ...editingGate, latitude: Number(event.target.value) })}
              />
            </Field>
            <Field label="Longitude">
              <input
                className="input mono"
                type="number"
                step="0.000001"
                value={editingGate.longitude ?? 0}
                onChange={(event) => setEditingGate({ ...editingGate, longitude: Number(event.target.value) })}
              />
            </Field>
          </div>
          <Field
            label="Tag window (seconds)"
            hint="How far either side of a plate read a tag read still counts as the same vehicle."
          >
            <input
              className="input"
              type="number"
              min={1}
              max={300}
              value={editingGate.tagWindowSeconds ?? 20}
              onChange={(event) => setEditingGate({ ...editingGate, tagWindowSeconds: Number(event.target.value) })}
            />
          </Field>
        </Modal>
      ) : null}

      {addingTag ? (
        <Modal
          title="Register a tag"
          onClose={() => setAddingTag(false)}
          footer={(
            <>
              <button type="button" className="btn" onClick={() => setAddingTag(false)}>Cancel</button>
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  void api.post('/api/access/tags', tagDraft)
                    .then(() => { setAddingTag(false); setTagDraft({ tagId: '', label: '', plate: '' }); refresh(); })
                    .catch((error: Error) => push({ kind: 'error', title: 'Could not register', body: error.message }));
                }}
              >
                Register
              </button>
            </>
          )}
        >
          <Field label="Tag identifier"><input
            className="input mono"
            value={tagDraft.tagId}
            onChange={(event) => setTagDraft({ ...tagDraft, tagId: event.target.value })}
          /></Field>
          <Field label="Label"><input
            className="input"
            value={tagDraft.label}
            onChange={(event) => setTagDraft({ ...tagDraft, label: event.target.value })}
          /></Field>
          <Field label="Plate" hint="Optional. Recorded so a tag can be tied to the vehicle it belongs to.">
            <input
              className="input mono"
              value={tagDraft.plate}
              onChange={(event) => setTagDraft({ ...tagDraft, plate: event.target.value.toUpperCase() })}
            />
          </Field>
        </Modal>
      ) : null}

      {editingDrone ? (
        <Modal
          title={editingDrone.id ? `Edit ${editingDrone.name}` : 'Add an aircraft'}
          wide
          onClose={() => setEditingDrone(null)}
          footer={(
            <>
              <button type="button" className="btn" onClick={() => setEditingDrone(null)}>Cancel</button>
              <button type="button" className="btn primary" onClick={() => void saveDrone()}>Save</button>
            </>
          )}
        >
          <div className="field-row">
            <Field label="Name">
              <input
                className="input"
                value={editingDrone.name ?? ''}
                onChange={(event) => setEditingDrone({ ...editingDrone, name: event.target.value })}
              />
            </Field>
            <Field label="Adapter" hint="Only the simulator is built in. Real airframes implement DroneAdapter.">
              <input className="input mono" value={editingDrone.adapter ?? 'simulator'} readOnly />
            </Field>
          </div>
          <div className="field-row">
            <Field label="Dock latitude">
              <input
                className="input mono"
                type="number"
                step="0.000001"
                value={editingDrone.home?.latitude ?? 0}
                onChange={(event) => setEditingDrone({
                  ...editingDrone,
                  home: { latitude: Number(event.target.value), longitude: editingDrone.home?.longitude ?? 0 },
                })}
              />
            </Field>
            <Field label="Dock longitude">
              <input
                className="input mono"
                type="number"
                step="0.000001"
                value={editingDrone.home?.longitude ?? 0}
                onChange={(event) => setEditingDrone({
                  ...editingDrone,
                  home: { latitude: editingDrone.home?.latitude ?? 0, longitude: Number(event.target.value) },
                })}
              />
            </Field>
          </div>
          <div className="field-row">
            <Field label="Geofence radius (m)" hint="No target beyond this is accepted, before or during a flight.">
              <input
                className="input"
                type="number"
                value={editingDrone.limits?.maxRangeM ?? 500}
                onChange={(event) => setEditingDrone({
                  ...editingDrone,
                  limits: { ...editingDrone.limits!, maxRangeM: Number(event.target.value) },
                })}
              />
            </Field>
            <Field label="Battery reserve (%)" hint="Never spent; the return leg is budgeted on top of it.">
              <input
                className="input"
                type="number"
                value={editingDrone.limits?.reservePercent ?? 30}
                onChange={(event) => setEditingDrone({
                  ...editingDrone,
                  limits: { ...editingDrone.limits!, reservePercent: Number(event.target.value) },
                })}
              />
            </Field>
          </div>
          <div className="field-row">
            <Field label="Cruise altitude (m)">
              <input
                className="input"
                type="number"
                value={editingDrone.limits?.cruiseAltitudeM ?? 50}
                onChange={(event) => setEditingDrone({
                  ...editingDrone,
                  limits: { ...editingDrone.limits!, cruiseAltitudeM: Number(event.target.value) },
                })}
              />
            </Field>
            <Field label="Ceiling (m)">
              <input
                className="input"
                type="number"
                value={editingDrone.limits?.maxAltitudeM ?? 120}
                onChange={(event) => setEditingDrone({
                  ...editingDrone,
                  limits: { ...editingDrone.limits!, maxAltitudeM: Number(event.target.value) },
                })}
              />
            </Field>
          </div>
          <div className="field-row">
            <Field label="Mission time limit (s)">
              <input
                className="input"
                type="number"
                value={editingDrone.limits?.maxMissionSeconds ?? 600}
                onChange={(event) => setEditingDrone({
                  ...editingDrone,
                  limits: { ...editingDrone.limits!, maxMissionSeconds: Number(event.target.value) },
                })}
              />
            </Field>
            <Field label="Permitted hours" hint="Minutes since midnight; flights outside are refused.">
              <div className="row">
                <input
                  className="input"
                  type="number"
                  value={editingDrone.limits?.curfewStartMinute ?? 0}
                  onChange={(event) => setEditingDrone({
                    ...editingDrone,
                    limits: { ...editingDrone.limits!, curfewStartMinute: Number(event.target.value) },
                  })}
                />
                <input
                  className="input"
                  type="number"
                  value={editingDrone.limits?.curfewEndMinute ?? 1440}
                  onChange={(event) => setEditingDrone({
                    ...editingDrone,
                    limits: { ...editingDrone.limits!, curfewEndMinute: Number(event.target.value) },
                  })}
                />
              </div>
            </Field>
          </div>
        </Modal>
      ) : null}

      {removingDrone ? (
        <Confirm
          title={`Remove ${removingDrone.name}`}
          danger
          confirmLabel="Remove aircraft"
          message="The aircraft and its configuration are removed. Past flight logs are kept."
          onClose={() => setRemovingDrone(null)}
          onConfirm={() => {
            void api.delete(`/api/drones/${removingDrone.id}`).then(refresh).catch(() => undefined);
          }}
        />
      ) : null}
    </>
  );
}
