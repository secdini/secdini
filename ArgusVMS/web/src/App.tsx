import { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { api } from './api/client';
import { onServerMessage } from './api/socket';
import type { VmsEvent } from './api/types';
import { Modal, Field, Toasts } from './components/ui';
import { clockTime } from './format';
import { Admin } from './pages/Admin';
import { Bookmarks } from './pages/Bookmarks';
import { Detections } from './pages/Detections';
import { Drones } from './pages/Drones';
import { Events } from './pages/Events';
import { Health } from './pages/Health';
import { Investigations } from './pages/Investigations';
import { LiveWall } from './pages/LiveWall';
import { Login } from './pages/Login';
import { Playback } from './pages/Playback';
import { bindCatalogToSocket, useCatalog } from './store/catalog';
import { useSession } from './store/session';
import { useToasts } from './store/toasts';

function Clock() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <span className="clock">{clockTime(now)}</span>;
}

function PasswordModal({ onClose }: { onClose: () => void }) {
  const push = useToasts((state) => state.push);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    try {
      await api.post('/api/auth/me/password', { currentPassword: current, newPassword: next });
      push({ kind: 'info', title: 'Password changed' });
      onClose();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not change password.');
    }
  };

  return (
    <Modal
      title="Change password"
      onClose={onClose}
      footer={(
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn primary" onClick={() => void submit()}>Change</button>
        </>
      )}
    >
      {error ? <div className="login-error">{error}</div> : null}
      <Field label="Current password">
        <input className="input" type="password" value={current} onChange={(event) => setCurrent(event.target.value)} />
      </Field>
      <Field label="New password" hint="At least ten characters.">
        <input className="input" type="password" value={next} onChange={(event) => setNext(event.target.value)} />
      </Field>
    </Modal>
  );
}

function Shell() {
  const { user, signOut, can } = useSession();
  const unacknowledged = useCatalog((state) => state.unacknowledged);
  const setUnacknowledged = useCatalog((state) => state.setUnacknowledged);
  const push = useToasts((state) => state.push);
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);

  useEffect(() => bindCatalogToSocket(), []);

  // Alarms surface as a toast wherever the operator happens to be.
  useEffect(() => onServerMessage((type, payload) => {
    if (type !== 'event.new') return;
    const event = payload as VmsEvent;
    if (event.severity === 'alarm' || event.severity === 'critical') {
      push({ kind: 'alarm', title: event.message || event.type, body: event.cameraName ?? undefined });
    }
  }), [push]);

  useEffect(() => {
    if (!can('events.view')) return undefined;
    const pull = () => {
      api.get<{ total: number }>('/api/events?unacknowledged=true&limit=1')
        .then((result) => setUnacknowledged(result.total))
        .catch(() => undefined);
    };
    pull();
    const timer = window.setInterval(pull, 20_000);
    return () => window.clearInterval(timer);
  }, [can, setUnacknowledged]);

  const initials = (user?.displayName ?? user?.username ?? '?')
    .split(/\s+/).map((part) => part[0]).slice(0, 2).join('').toUpperCase();

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" />
          <span>Argus <small>VMS</small></span>
        </div>

        <nav className="nav">
          <NavLink to="/live">Live</NavLink>
          {can('video.playback') ? <NavLink to="/playback">Playback</NavLink> : null}
          {can('events.view') ? <NavLink to="/events">Events</NavLink> : null}
          {can('analytics.view') ? <NavLink to="/detections">Detections</NavLink> : null}
          {can('drone.view') ? <NavLink to="/drones">Dispatch</NavLink> : null}
          {can('bookmarks.view') ? <NavLink to="/bookmarks">Bookmarks</NavLink> : null}
          {can('investigations.view') ? <NavLink to="/investigations">Investigations</NavLink> : null}
          {can('camera.manage') || can('users.manage') || can('roles.manage') || can('system.manage') || can('audit.view')
            ? <NavLink to="/admin">Admin</NavLink>
            : null}
          <NavLink to="/health">Health</NavLink>
        </nav>

        <div className="topbar-right">
          {can('events.view') ? (
            <button
              type="button"
              className={unacknowledged > 0 ? 'alarm-chip' : 'alarm-chip quiet'}
              onClick={() => navigate('/events')}
            >
              {unacknowledged > 0 ? `${unacknowledged} unacknowledged` : 'No open alarms'}
            </button>
          ) : null}
          <Clock />
          <div className="user-menu">
            <button type="button" className="user-button" onClick={() => setMenuOpen((value) => !value)}>
              <span className="avatar">{initials}</span>
              <span>{user?.displayName}</span>
            </button>
            {menuOpen ? (
              <div className="dropdown" onMouseLeave={() => setMenuOpen(false)}>
                <div className="meta">
                  <strong>{user?.displayName}</strong>
                  <span>{user?.roleName}</span>
                </div>
                <button type="button" onClick={() => { setMenuOpen(false); setPasswordOpen(true); }}>
                  Change password
                </button>
                <button type="button" onClick={() => void signOut()}>Sign out</button>
              </div>
            ) : null}
          </div>
        </div>
      </header>

      <Routes>
        <Route path="/live" element={<LiveWall />} />
        <Route path="/playback" element={<Playback />} />
        <Route path="/events" element={<Events />} />
        <Route path="/detections" element={<Detections />} />
        <Route path="/drones" element={<Drones />} />
        <Route path="/bookmarks" element={<Bookmarks />} />
        <Route path="/investigations" element={<Investigations />} />
        <Route path="/admin" element={<Admin />} />
        <Route path="/health" element={<Health />} />
        <Route path="*" element={<Navigate to="/live" replace />} />
      </Routes>

      {passwordOpen ? <PasswordModal onClose={() => setPasswordOpen(false)} /> : null}
      <Toasts />
    </div>
  );
}

export function App() {
  const { ready, user, restore } = useSession();

  useEffect(() => { void restore(); }, [restore]);

  if (!ready) {
    return <div className="login-shell"><span className="muted">Starting…</span></div>;
  }
  return user ? <Shell /> : <Login />;
}
