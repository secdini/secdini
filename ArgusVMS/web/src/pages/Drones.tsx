import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import { onServerMessage } from '../api/socket';
import type {
  Drone, DroneOverview, Gate, Mission, MissionLogEntry, SafetyCheck,
} from '../api/types';
import { SiteMap, type LatLon, type MapMarker } from '../components/SiteMap';
import { Empty, Field, Modal } from '../components/ui';
import { clockTime, duration, fullStamp } from '../format';
import { useCatalog } from '../store/catalog';
import { useSession } from '../store/session';
import { useToasts } from '../store/toasts';

const STATE_LABELS: Record<string, string> = {
  offline: 'offline',
  docked: 'docked',
  preflight: 'preflight',
  launching: 'climbing',
  enroute: 'en route',
  on_station: 'on station',
  returning: 'returning',
  landing: 'landing',
  fault: 'fault',
};

/**
 * Aerial dispatch.
 *
 * The screen is arranged around the one thing that matters operationally: a
 * flight is a decision a person makes. Proposals sit at the top with their
 * preflight checks visible and a countdown, and the recall control is present
 * on any live mission without a confirmation step.
 */
export function Drones() {
  const can = useSession((state) => state.can);
  const push = useToasts((state) => state.push);
  const { cameras, load: loadCameras } = useCatalog();

  const [overview, setOverview] = useState<DroneOverview | null>(null);
  const [gates, setGates] = useState<Gate[]>([]);
  const [missions, setMissions] = useState<Mission[]>([]);
  const [track, setTrack] = useState<LatLon[]>([]);
  const [checks, setChecks] = useState<Record<string, SafetyCheck[]>>({});
  const [authorising, setAuthorising] = useState<Mission | null>(null);
  const [authority, setAuthority] = useState('');
  const [manualTarget, setManualTarget] = useState<LatLon | null>(null);
  const [manualReason, setManualReason] = useState('');
  const [openLog, setOpenLog] = useState<{ mission: Mission; log: MissionLogEntry[] } | null>(null);
  const [now, setNow] = useState(Date.now());

  const refresh = useCallback(async () => {
    const [next, gateList, missionList] = await Promise.all([
      api.get<DroneOverview>('/api/drones'),
      api.get<Gate[]>('/api/access/gates').catch(() => [] as Gate[]),
      api.get<Mission[]>('/api/drones/missions?limit=40'),
    ]);
    setOverview(next);
    setGates(gateList);
    setMissions(missionList);

    for (const proposal of next.proposals) {
      api.get<SafetyCheck[]>(`/api/drones/proposals/${proposal.id}/checks`)
        .then((result) => setChecks((current) => ({ ...current, [proposal.id]: result })))
        .catch(() => undefined);
    }
  }, []);

  useEffect(() => { void loadCameras(); }, [loadCameras]);
  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Telemetry moves the aircraft without refetching everything.
  useEffect(() => onServerMessage((type, payload) => {
    if (type === 'drone.telemetry') {
      const telemetry = payload as {
        droneId: string; state: string; batteryPercent: number;
        latitude: number; longitude: number; altitudeM: number; headingDeg: number;
      };
      setOverview((current) => (current ? {
        ...current,
        drones: current.drones.map((drone) => (drone.id === telemetry.droneId ? {
          ...drone,
          state: telemetry.state as Drone['state'],
          batteryPercent: telemetry.batteryPercent,
          position: { latitude: telemetry.latitude, longitude: telemetry.longitude },
          altitudeM: telemetry.altitudeM,
          headingDeg: telemetry.headingDeg,
        } : drone)),
      } : current));

      if (telemetry.state !== 'docked') {
        setTrack((current) => {
          const point = { latitude: telemetry.latitude, longitude: telemetry.longitude };
          const last = current[current.length - 1];
          if (last && Math.abs(last.latitude - point.latitude) < 1e-7
            && Math.abs(last.longitude - point.longitude) < 1e-7) return current;
          return [...current, point].slice(-600);
        });
      } else {
        setTrack([]);
      }
    }
    if (type === 'drone.mission') void refresh();
  }), [refresh]);

  const drone = overview?.drones[0] ?? null;
  const activeMission = useMemo(
    () => missions.find((mission) => ['authorised', 'flying', 'returning'].includes(mission.status)) ?? null,
    [missions],
  );

  const markers = useMemo<MapMarker[]>(() => {
    if (!drone) return [];
    const list: MapMarker[] = [{
      id: drone.id, kind: 'dock', label: `${drone.name} dock`,
      latitude: drone.home.latitude, longitude: drone.home.longitude,
    }];
    for (const gate of gates) {
      list.push({ id: gate.id, kind: 'gate', label: gate.name, latitude: gate.latitude, longitude: gate.longitude });
    }
    for (const camera of cameras) {
      if (camera.latitude === 0 && camera.longitude === 0) continue;
      if (gates.some((gate) => gate.cameraId === camera.id)) continue;
      list.push({
        id: camera.id, kind: 'camera', label: camera.name,
        latitude: camera.latitude, longitude: camera.longitude,
      });
    }
    const target = activeMission ?? overview?.proposals[0];
    if (target) {
      list.push({
        id: `target-${target.id}`, kind: 'target', label: target.targetLabel,
        latitude: target.target.latitude, longitude: target.target.longitude,
      });
    }
    if (manualTarget) {
      list.push({
        id: 'manual', kind: 'target', label: 'proposed',
        latitude: manualTarget.latitude, longitude: manualTarget.longitude,
      });
    }
    return list;
  }, [drone, gates, cameras, activeMission, overview?.proposals, manualTarget]);

  const authorise = async () => {
    if (!authorising) return;
    try {
      const result = await api.post<{ launched: boolean; problem?: string }>(
        `/api/drones/proposals/${authorising.id}/authorise`,
        { authority },
      );
      push({
        kind: result.launched ? 'info' : 'error',
        title: result.launched ? 'Flight authorised and launched' : 'Not launched',
        body: result.problem,
      });
      setAuthorising(null);
      setAuthority('');
      void refresh();
    } catch (error) {
      push({ kind: 'error', title: 'Could not authorise', body: error instanceof Error ? error.message : '' });
    }
  };

  const recall = async (mission: Mission) => {
    try {
      await api.post(`/api/drones/missions/${mission.id}/abort`, { reason: 'recalled by an operator' });
      push({ kind: 'info', title: 'Recalled', body: 'The aircraft is returning to the dock.' });
      void refresh();
    } catch (error) {
      push({ kind: 'error', title: 'Recall failed', body: error instanceof Error ? error.message : '' });
    }
  };

  const proposeManual = async () => {
    if (!manualTarget) return;
    try {
      await api.post('/api/drones/proposals', {
        latitude: manualTarget.latitude,
        longitude: manualTarget.longitude,
        label: 'operator-selected point',
        reason: manualReason || 'operator request',
      });
      setManualTarget(null);
      setManualReason('');
      void refresh();
    } catch (error) {
      push({ kind: 'error', title: 'Could not propose', body: error instanceof Error ? error.message : '' });
    }
  };

  if (!overview) return <div className="page"><Empty title="Loading aircraft…" /></div>;
  if (!drone) {
    return (
      <div className="page">
        <div className="page-head"><div><h1>Aerial dispatch</h1></div></div>
        <Empty title="No aircraft configured">
          <p className="muted">An administrator adds one under Admin → Gates &amp; aircraft.</p>
        </Empty>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Aerial dispatch</h1>
          <p>
            {overview.policy.enabled
              ? 'Events may propose a flight. Every launch is authorised by a person.'
              : 'Automatic proposals are switched off; flights can still be requested by hand.'}
          </p>
        </div>
        <div className="spacer" />
        {activeMission && can('drone.control') ? (
          <button type="button" className="btn danger" onClick={() => void recall(activeMission)}>
            ⏎ Recall now
          </button>
        ) : null}
      </div>

      {overview.proposals.length > 0 ? (
        <div className="panel" style={{ marginBottom: 14 }}>
          <div className="panel-head">
            <h2>Awaiting authorisation</h2>
            <span className="muted">A proposal lapses on its own if nobody takes it.</span>
          </div>
          <div className="panel-body">
            {overview.proposals.map((proposal) => {
              const remaining = Math.max(0, Math.round((proposal.expiresAt - now) / 1000));
              const proposalChecks = checks[proposal.id] ?? [];
              const blocked = proposalChecks.filter((check) => !check.ok);
              return (
                <div className="proposal" key={proposal.id}>
                  <h3>{proposal.reason}</h3>
                  <div className="muted">
                    {proposal.droneName} → {proposal.targetLabel}
                    {proposal.subjectPlate ? ` · vehicle ${proposal.subjectPlate}` : ''}
                    {' · '}<span className="countdown">lapses in {remaining}s</span>
                  </div>
                  <div className="checks">
                    {proposalChecks.map((check) => (
                      <div key={check.id} className={`check ${check.ok ? 'good' : 'bad'}`}>
                        <span className="mark">{check.ok ? '✓' : '✕'}</span>
                        <span className="mono">{check.id}</span>
                        <span>{check.detail}</span>
                      </div>
                    ))}
                  </div>
                  <div className="row">
                    {can('drone.launch') ? (
                      <button
                        type="button"
                        className="btn primary"
                        disabled={blocked.length > 0}
                        title={blocked.length > 0 ? 'Preflight checks are failing' : undefined}
                        onClick={() => { setAuthorising(proposal); setAuthority(''); }}
                      >
                        Authorise flight
                      </button>
                    ) : <span className="muted">Your role cannot authorise flights.</span>}
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        void api.post(`/api/drones/proposals/${proposal.id}/decline`, { note: 'not required' })
                          .then(refresh).catch(() => undefined);
                      }}
                    >
                      Decline
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="split">
        <div className="panel">
          <div className="panel-head">
            <h2>Site</h2>
            <span className="muted">
              {can('drone.launch') ? 'Click a spot to propose a flight there.' : 'Positions are metres from the dock.'}
            </span>
          </div>
          <div className="panel-body">
            <SiteMap
              origin={drone.home}
              geofenceRadiusM={drone.limits.maxRangeM}
              markers={markers}
              aircraft={drone.state === 'docked' || drone.state === 'offline' ? null : {
                ...drone.position, headingDeg: drone.headingDeg, state: drone.state,
              }}
              track={track}
              height={380}
              onPick={can('drone.launch') ? (point) => setManualTarget(point) : undefined}
            />
          </div>
        </div>

        <div className="stack">
          <div className="aircraft-card">
            <div>
              <div className="name">{drone.name}</div>
              <div className="stat">{STATE_LABELS[drone.state] ?? drone.state}</div>
            </div>
            <div className="grow" />
            <div style={{ textAlign: 'right' }}>
              <div className="stat">{drone.batteryPercent.toFixed(0)}% battery</div>
              <div className="stat">{drone.altitudeM.toFixed(0)} m</div>
            </div>
          </div>
          <div className="meter">
            <i
              className={drone.batteryPercent < drone.limits.reservePercent ? 'alarm'
                : drone.batteryPercent < 50 ? 'warn' : ''}
              style={{ width: `${Math.max(0, Math.min(100, drone.batteryPercent))}%` }}
            />
          </div>
          <span className="muted" style={{ fontSize: 12 }}>
            Reserve {drone.limits.reservePercent}% · range {drone.limits.maxRangeM} m ·
            ceiling {drone.limits.maxAltitudeM} m
          </span>

          {activeMission ? (
            <div className="panel" style={{ background: 'var(--bg-panel-2)' }}>
              <div className="panel-head"><h2>Mission in progress</h2></div>
              <div className="panel-body">
                <p style={{ marginTop: 0 }}>{activeMission.reason}</p>
                <table className="grid">
                  <tbody>
                    <tr><td className="muted">Target</td><td>{activeMission.targetLabel}</td></tr>
                    <tr><td className="muted">Status</td><td>{activeMission.status}</td></tr>
                    <tr>
                      <td className="muted">Airborne</td>
                      <td className="mono">
                        {activeMission.launchedAt ? duration(now - activeMission.launchedAt) : '—'}
                      </td>
                    </tr>
                    <tr><td className="muted">Flown</td><td>{Math.round(activeMission.distanceM)} m</td></tr>
                    <tr><td className="muted">Authorised by</td><td>{activeMission.authorisedByName ?? '—'}</td></tr>
                    <tr><td className="muted">Authority</td><td className="muted">{activeMission.authority}</td></tr>
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="panel" style={{ background: 'var(--bg-panel-2)' }}>
              <div className="panel-body muted">No mission in progress.</div>
            </div>
          )}
        </div>
      </div>

      <div className="panel">
        <div className="panel-head"><h2>Flight history</h2></div>
        {missions.length === 0 ? <Empty title="No flights yet" /> : (
          <table className="grid">
            <thead>
              <tr><th>Reason</th><th>Target</th><th>Status</th><th>Authorised by</th><th className="mono">When</th><th /></tr>
            </thead>
            <tbody>
              {missions.map((mission) => (
                <tr key={mission.id}>
                  <td>
                    {mission.reason}
                    {mission.subjectPlate ? <div className="muted mono">{mission.subjectPlate}</div> : null}
                  </td>
                  <td>{mission.targetLabel}</td>
                  <td>
                    <span className={`badge ${
                      mission.status === 'complete' ? 'ok'
                        : ['aborted', 'failed'].includes(mission.status) ? 'alarm'
                          : mission.status === 'proposed' ? 'warning' : 'info'}`}
                    >
                      {mission.status}
                    </span>
                    {mission.outcome ? <div className="muted">{mission.outcome}</div> : null}
                  </td>
                  <td className="muted">{mission.authorisedByName ?? '—'}</td>
                  <td className="mono nowrap">{fullStamp(mission.proposedAt)}</td>
                  <td className="actions">
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => {
                        void api.get<{ mission: Mission; log: MissionLogEntry[] }>(
                          `/api/drones/missions/${mission.id}`,
                        ).then(setOpenLog).catch(() => undefined);
                      }}
                    >
                      Log
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {authorising ? (
        <Modal
          title="Authorise this flight"
          onClose={() => setAuthorising(null)}
          footer={(
            <>
              <button type="button" className="btn" onClick={() => setAuthorising(null)}>Cancel</button>
              <button
                type="button"
                className="btn primary"
                disabled={authority.trim().length < 3}
                onClick={() => void authorise()}
              >
                Authorise and launch
              </button>
            </>
          )}
        >
          <p className="muted" style={{ marginTop: 0 }}>
            You are taking responsibility for this flight. In most places that means being, or acting for, the
            remote pilot in command, and it means the flight is within the permissions your operation holds.
            Your name and the authority below are recorded against it.
          </p>
          <table className="grid" style={{ marginBottom: 12 }}>
            <tbody>
              <tr><td className="muted">Aircraft</td><td>{authorising.droneName}</td></tr>
              <tr><td className="muted">Target</td><td>{authorising.targetLabel}</td></tr>
              <tr><td className="muted">Reason</td><td>{authorising.reason}</td></tr>
            </tbody>
          </table>
          <Field label="Authority" hint="Pilot in command, waiver or operations log reference.">
            <input
              className="input"
              autoFocus
              value={authority}
              placeholder="RPIC J. Okafor, ops log 2026-114"
              onChange={(event) => setAuthority(event.target.value)}
            />
          </Field>
        </Modal>
      ) : null}

      {manualTarget ? (
        <Modal
          title="Propose a flight to this point"
          onClose={() => setManualTarget(null)}
          footer={(
            <>
              <button type="button" className="btn" onClick={() => setManualTarget(null)}>Cancel</button>
              <button type="button" className="btn primary" onClick={() => void proposeManual()}>Propose</button>
            </>
          )}
        >
          <p className="muted mono" style={{ marginTop: 0 }}>
            {manualTarget.latitude.toFixed(6)}, {manualTarget.longitude.toFixed(6)}
          </p>
          <Field label="Why">
            <input
              className="input"
              autoFocus
              value={manualReason}
              placeholder="Investigate activity by the east fence"
              onChange={(event) => setManualReason(event.target.value)}
            />
          </Field>
          <p className="muted" style={{ marginBottom: 0 }}>
            This creates a proposal. It still has to be authorised before anything flies.
          </p>
        </Modal>
      ) : null}

      {openLog ? (
        <Modal title={`Flight log — ${openLog.mission.targetLabel}`} wide onClose={() => setOpenLog(null)}>
          <table className="grid">
            <thead><tr><th className="mono">Time</th><th>Event</th><th>Detail</th><th>Battery</th></tr></thead>
            <tbody>
              {openLog.log.map((entry) => (
                <tr key={entry.id}>
                  <td className="mono nowrap">{clockTime(entry.at)}</td>
                  <td className="mono">{entry.kind}</td>
                  <td className="muted">{entry.detail}</td>
                  <td className="mono">{entry.batteryPercent !== null ? `${entry.batteryPercent.toFixed(0)}%` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Modal>
      ) : null}
    </div>
  );
}
