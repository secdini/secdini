import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import type {
  AlarmRule, AnalyticsStatus, AuditEntry, Camera, CameraAnalytics, Role, Tag, User,
} from '../api/types';
import { Confirm, Empty, Field, Modal, StateDot } from '../components/ui';
import { fullStamp, relative } from '../format';
import { AccessAdmin } from './AccessAdmin';
import { AnalyticsAdmin } from './AnalyticsAdmin';
import { FleetAdmin } from './FleetAdmin';
import { useCatalog } from '../store/catalog';
import { useSession } from '../store/session';
import { useToasts } from '../store/toasts';

type AdminTab = 'cameras' | 'people' | 'analytics' | 'fleet' | 'access' | 'rules' | 'audit';

export function Admin() {
  const can = useSession((state) => state.can);
  const tabs: Array<{ id: AdminTab; label: string; allowed: boolean }> = [
    { id: 'cameras', label: 'Cameras', allowed: can('camera.manage') },
    { id: 'people', label: 'Users & roles', allowed: can('users.manage') || can('roles.manage') },
    { id: 'analytics', label: 'Analytics', allowed: can('analytics.view') },
    { id: 'fleet', label: 'Gates & aircraft', allowed: can('access.view') || can('drone.view') },
    { id: 'access', label: 'Access control', allowed: can('access.view') },
    { id: 'rules', label: 'Alarm rules', allowed: can('system.manage') },
    { id: 'audit', label: 'Audit trail', allowed: can('audit.view') },
  ];
  const firstAllowed = tabs.find((tab) => tab.allowed)?.id ?? 'cameras';
  const [tab, setTab] = useState<AdminTab>(firstAllowed);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Administration</h1>
          <p>Devices, people and the rules that turn events into alarms.</p>
        </div>
        <div className="spacer" />
        <div className="segmented">
          {tabs.filter((entry) => entry.allowed).map((entry) => (
            <button key={entry.id} type="button" className={tab === entry.id ? 'on' : ''} onClick={() => setTab(entry.id)}>
              {entry.label}
            </button>
          ))}
        </div>
      </div>

      {tab === 'cameras' ? <CameraAdmin /> : null}
      {tab === 'people' ? <PeopleAdmin /> : null}
      {tab === 'analytics' ? <AnalyticsAdmin /> : null}
      {tab === 'fleet' ? <FleetAdmin /> : null}
      {tab === 'access' ? <AccessAdmin /> : null}
      {tab === 'rules' ? <RuleAdmin /> : null}
      {tab === 'audit' ? <AuditTrail /> : null}
    </div>
  );
}

/* -------------------------------- cameras -------------------------------- */

const BLANK: Partial<Camera> & { password?: string } = {
  name: '',
  location: '',
  description: '',
  sourceKind: 'rtsp',
  sourceUrl: '',
  username: '',
  password: '',
  transport: 'tcp',
  enabled: true,
  recordingMode: 'continuous',
  retentionDays: 7,
  transcode: false,
  motionEnabled: true,
  motionSensitivity: 55,
  ptzKind: 'none',
  ptzUrl: '',
  analytics: {},
  tags: [],
};

function CameraAdmin() {
  const { cameras, tags, load } = useCatalog();
  const push = useToasts((state) => state.push);
  const [editing, setEditing] = useState<(Partial<Camera> & { password?: string }) | null>(null);
  const [removing, setRemoving] = useState<Camera | null>(null);
  const [newTag, setNewTag] = useState('');

  useEffect(() => { void load(); }, [load]);

  const save = async () => {
    if (!editing) return;
    const body = {
      name: editing.name,
      description: editing.description,
      location: editing.location,
      sourceKind: editing.sourceKind,
      sourceUrl: editing.sourceUrl,
      username: editing.username,
      // An untouched password field must not wipe the stored one.
      password: editing.password ? editing.password : null,
      transport: editing.transport,
      enabled: editing.enabled,
      recordingMode: editing.recordingMode,
      retentionDays: Number(editing.retentionDays),
      transcode: editing.transcode,
      motionEnabled: editing.motionEnabled,
      motionSensitivity: Number(editing.motionSensitivity),
      ptzKind: editing.ptzKind,
      ptzUrl: editing.ptzUrl,
      analytics: editing.analytics ?? {},
      tags: editing.tags ?? [],
    };
    try {
      if (editing.id) await api.patch(`/api/cameras/${editing.id}`, body);
      else await api.post('/api/cameras', body);
      setEditing(null);
      await load();
      push({ kind: 'info', title: editing.id ? 'Camera updated' : 'Camera added' });
    } catch (error) {
      push({ kind: 'error', title: 'Could not save camera', body: error instanceof Error ? error.message : '' });
    }
  };

  const addTag = async () => {
    if (!newTag.trim()) return;
    await api.post<Tag>('/api/tags', { name: newTag.trim(), kind: 'group', parentId: null });
    setNewTag('');
    await load();
  };

  return (
    <>
      <div className="panel">
        <div className="panel-head">
          <h2>Cameras</h2>
          <span className="muted">{cameras.length} device{cameras.length === 1 ? '' : 's'}</span>
          <span className="spacer" />
          <button type="button" className="btn primary" onClick={() => setEditing({ ...BLANK })}>Add camera</button>
        </div>

        {cameras.length === 0 ? (
          <Empty title="No cameras yet">
            <p className="muted">Add an RTSP device, or a simulated source to try the system out.</p>
          </Empty>
        ) : (
          <table className="grid">
            <thead>
              <tr>
                <th>Name</th><th>Source</th><th>Recording</th><th>Motion</th><th>PTZ</th><th>State</th><th />
              </tr>
            </thead>
            <tbody>
              {cameras.map((camera) => (
                <tr key={camera.id}>
                  <td>
                    <strong>{camera.name}</strong>
                    <div className="muted">{camera.location || '—'}</div>
                  </td>
                  <td className="mono" style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {camera.sourceKind === 'simulated' ? 'simulated' : camera.sourceUrl || '—'}
                  </td>
                  <td>{camera.recordingMode} · {camera.retentionDays}d</td>
                  <td>{camera.motionEnabled ? `${camera.motionSensitivity}%` : 'off'}</td>
                  <td>{camera.ptzKind === 'none' ? '—' : camera.ptzKind}</td>
                  <td>
                    <span className="row">
                      <StateDot state={camera.state} />
                      <span>{camera.state}</span>
                    </span>
                    {camera.lastError ? <div className="muted" title={camera.lastError}>
                      {camera.lastError.slice(0, 40)}…
                    </div> : null}
                  </td>
                  <td className="actions">
                    <button type="button" className="btn sm" onClick={() => setEditing({ ...camera, password: '' })}>
                      Edit
                    </button>{' '}
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => {
                        void api.post(`/api/cameras/${camera.id}/restart`)
                          .then(() => push({ kind: 'info', title: `Restarting ${camera.name}` }))
                          .catch(() => undefined);
                      }}
                    >
                      Restart
                    </button>{' '}
                    <button type="button" className="btn sm danger" onClick={() => setRemoving(camera)}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="panel">
        <div className="panel-head">
          <h2>Groups</h2>
          <span className="spacer" />
          <input
            className="input"
            style={{ width: 180 }}
            placeholder="New group name"
            value={newTag}
            onChange={(event) => setNewTag(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') void addTag(); }}
          />
          <button type="button" className="btn" onClick={() => void addTag()}>Add</button>
        </div>
        <div className="panel-body row" style={{ flexWrap: 'wrap' }}>
          {tags.length === 0 ? <span className="muted">No groups yet.</span> : null}
          {tags.map((tag) => (
            <span key={tag.id} className="chip">
              {tag.name} · {tag.cameraCount ?? 0}
              <button
                type="button"
                className="btn ghost sm"
                title="Delete group"
                onClick={() => { void api.delete(`/api/tags/${tag.id}`).then(load).catch(() => undefined); }}
              >
                ✕
              </button>
            </span>
          ))}
        </div>
      </div>

      {editing ? (
        <Modal
          title={editing.id ? `Edit ${editing.name}` : 'Add a camera'}
          wide
          onClose={() => setEditing(null)}
          footer={(
            <>
              <button type="button" className="btn" onClick={() => setEditing(null)}>Cancel</button>
              <button type="button" className="btn primary" onClick={() => void save()}>Save</button>
            </>
          )}
        >
          <div className="field-row">
            <Field label="Name">
              <input
                className="input"
                value={editing.name ?? ''}
                onChange={(event) => setEditing({ ...editing, name: event.target.value })}
              />
            </Field>
            <Field label="Location">
              <input
                className="input"
                value={editing.location ?? ''}
                onChange={(event) => setEditing({ ...editing, location: event.target.value })}
              />
            </Field>
          </div>

          <div className="field-row">
            <Field label="Source type">
              <select
                className="select"
                value={editing.sourceKind}
                onChange={(event) => setEditing({ ...editing, sourceKind: event.target.value as Camera['sourceKind'] })}
              >
                <option value="rtsp">RTSP (IP camera)</option>
                <option value="http">HTTP / MJPEG</option>
                <option value="rtmp">RTMP</option>
                <option value="file">File on disk</option>
                <option value="simulated">Simulated (no hardware)</option>
              </select>
            </Field>
            <Field label="Transport" hint="TCP is safer across networks; UDP is lower latency on a quiet LAN.">
              <select
                className="select"
                value={editing.transport}
                onChange={(event) => setEditing({ ...editing, transport: event.target.value as 'tcp' | 'udp' })}
              >
                <option value="tcp">TCP</option>
                <option value="udp">UDP</option>
              </select>
            </Field>
          </div>

          {editing.sourceKind !== 'simulated' ? (
            <>
              <Field label="Source URL" hint="rtsp://192.168.1.64:554/Streaming/Channels/101">
                <input
                  className="input mono"
                  value={editing.sourceUrl ?? ''}
                  onChange={(event) => setEditing({ ...editing, sourceUrl: event.target.value })}
                />
              </Field>
              <div className="field-row">
                <Field label="Username">
                  <input
                    className="input"
                    autoComplete="off"
                    value={editing.username ?? ''}
                    onChange={(event) => setEditing({ ...editing, username: event.target.value })}
                  />
                </Field>
                <Field label="Password" hint={editing.hasPassword ? 'Stored. Leave blank to keep it.' : undefined}>
                  <input
                    className="input"
                    type="password"
                    autoComplete="new-password"
                    value={editing.password ?? ''}
                    onChange={(event) => setEditing({ ...editing, password: event.target.value })}
                  />
                </Field>
              </div>
            </>
          ) : null}

          <div className="field-row">
            <Field label="Recording">
              <select
                className="select"
                value={editing.recordingMode}
                onChange={(event) => setEditing({ ...editing, recordingMode: event.target.value as Camera['recordingMode'] })}
              >
                <option value="continuous">Continuous</option>
                <option value="motion">Motion only (with pre-roll)</option>
                <option value="off">Do not record</option>
              </select>
            </Field>
            <Field label="Retention (days)">
              <input
                className="input"
                type="number"
                min={1}
                max={365}
                value={editing.retentionDays ?? 7}
                onChange={(event) => setEditing({ ...editing, retentionDays: Number(event.target.value) })}
              />
            </Field>
          </div>

          <Field
            label={`Motion sensitivity — ${editing.motionSensitivity ?? 55}`}
            hint="Higher notices smaller movement. Around 55 suits a normally framed indoor scene."
          >
            <input
              className="range"
              type="range"
              min={0}
              max={100}
              value={editing.motionSensitivity ?? 55}
              onChange={(event) => setEditing({ ...editing, motionSensitivity: Number(event.target.value) })}
            />
          </Field>

          <div className="field-row">
            <Field label="PTZ">
              <select
                className="select"
                value={editing.ptzKind}
                onChange={(event) => setEditing({ ...editing, ptzKind: event.target.value as Camera['ptzKind'] })}
              >
                <option value="none">Fixed camera</option>
                <option value="onvif">ONVIF PTZ</option>
                <option value="simulated">Simulated PTZ</option>
              </select>
            </Field>
            {editing.ptzKind === 'onvif' ? (
              <Field label="ONVIF PTZ service URL">
                <input
                  className="input mono"
                  value={editing.ptzUrl ?? ''}
                  placeholder="http://192.168.1.64/onvif/PTZ"
                  onChange={(event) => setEditing({ ...editing, ptzUrl: event.target.value })}
                />
              </Field>
            ) : <div />}
          </div>

          <Field label="Groups">
            <div className="row" style={{ flexWrap: 'wrap' }}>
              {tags.length === 0 ? <span className="muted">No groups defined yet.</span> : null}
              {tags.map((tag) => {
                const on = (editing.tags ?? []).includes(tag.id);
                return (
                  <button
                    key={tag.id}
                    type="button"
                    className={`chip${on ? ' on' : ''}`}
                    onClick={() => setEditing({
                      ...editing,
                      tags: on
                        ? (editing.tags ?? []).filter((id) => id !== tag.id)
                        : [...(editing.tags ?? []), tag.id],
                    })}
                  >
                    {tag.name}
                  </button>
                );
              })}
            </div>
          </Field>

          <label className="checkbox">
            <input
              type="checkbox"
              checked={editing.enabled ?? true}
              onChange={(event) => setEditing({ ...editing, enabled: event.target.checked })}
            />
            <span>Enabled — run this camera's pipeline</span>
          </label>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={editing.transcode ?? false}
              onChange={(event) => setEditing({ ...editing, transcode: event.target.checked })}
            />
            <span>Re-encode instead of copying — only needed if the camera's codec will not play</span>
          </label>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={editing.motionEnabled ?? true}
              onChange={(event) => setEditing({ ...editing, motionEnabled: event.target.checked })}
            />
            <span>Run motion analytics</span>
          </label>

          <CameraRecognition
            analytics={editing.analytics ?? {}}
            onChange={(analytics) => setEditing({ ...editing, analytics })}
          />
        </Modal>
      ) : null}

      {removing ? (
        <Confirm
          title={`Delete ${removing.name}`}
          message="The camera, its recorded video and its events are removed. This cannot be undone."
          confirmLabel="Delete camera"
          danger
          onClose={() => setRemoving(null)}
          onConfirm={() => {
            void api.delete(`/api/cameras/${removing.id}`).then(load).catch((error: Error) => {
              push({ kind: 'error', title: 'Could not delete', body: error.message });
            });
          }}
        />
      ) : null}
    </>
  );
}

/* ------------------------------ users & roles ----------------------------- */

function PeopleAdmin() {
  const can = useSession((state) => state.can);
  const push = useToasts((state) => state.push);
  const { tags } = useCatalog();

  const [users, setUsers] = useState<User[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [permissions, setPermissions] = useState<Array<{ id: string; label: string }>>([]);
  const [editingUser, setEditingUser] = useState<(Partial<User> & { password?: string }) | null>(null);
  const [editingRole, setEditingRole] = useState<Partial<Role> | null>(null);
  const [removingUser, setRemovingUser] = useState<User | null>(null);

  const refresh = useCallback(async () => {
    if (can('users.manage')) setUsers(await api.get<User[]>('/api/users'));
    if (can('roles.manage')) setRoles(await api.get<Role[]>('/api/roles'));
    setPermissions(await api.get<Array<{ id: string; label: string }>>('/api/auth/permissions'));
  }, [can]);

  useEffect(() => { void refresh(); }, [refresh]);

  const saveUser = async () => {
    if (!editingUser) return;
    try {
      if (editingUser.id) {
        await api.patch(`/api/users/${editingUser.id}`, {
          displayName: editingUser.displayName,
          email: editingUser.email,
          roleId: editingUser.roleId,
          disabled: editingUser.disabled,
          ...(editingUser.password ? { password: editingUser.password } : {}),
        });
      } else {
        await api.post('/api/users', {
          username: editingUser.username,
          displayName: editingUser.displayName || editingUser.username,
          email: editingUser.email ?? '',
          password: editingUser.password,
          roleId: editingUser.roleId,
        });
      }
      setEditingUser(null);
      await refresh();
    } catch (error) {
      push({ kind: 'error', title: 'Could not save user', body: error instanceof Error ? error.message : '' });
    }
  };

  const saveRole = async () => {
    if (!editingRole) return;
    try {
      const body = {
        name: editingRole.name,
        description: editingRole.description ?? '',
        permissions: editingRole.permissions ?? [],
        tagScope: editingRole.tagScope ?? [],
      };
      if (editingRole.id) await api.patch(`/api/roles/${editingRole.id}`, body);
      else await api.post('/api/roles', body);
      setEditingRole(null);
      await refresh();
    } catch (error) {
      push({ kind: 'error', title: 'Could not save role', body: error instanceof Error ? error.message : '' });
    }
  };

  return (
    <>
      {can('users.manage') ? (
        <div className="panel">
          <div className="panel-head">
            <h2>Users</h2>
            <span className="spacer" />
            <button
              type="button"
              className="btn primary"
              onClick={() => setEditingUser({ username: '', roleId: roles[roles.length - 1]?.id ?? '', password: '' })}
            >
              Add user
            </button>
          </div>
          <table className="grid">
            <thead>
              <tr><th>User</th><th>Role</th><th>Last seen</th><th>Status</th><th /></tr>
            </thead>
            <tbody>
              {users.map((user) => (
                <tr key={user.id}>
                  <td>
                    <strong>{user.displayName}</strong>
                    <div className="muted mono">{user.username}{user.email ? ` · ${user.email}` : ''}</div>
                  </td>
                  <td>{user.roleName}</td>
                  <td className="muted">{user.lastLoginAt ? relative(user.lastLoginAt) : 'never'}</td>
                  <td>
                    {user.disabled
                      ? <span className="badge alarm">disabled</span>
                      : <span className="badge ok">active</span>}
                  </td>
                  <td className="actions">
                    <button type="button" className="btn sm" onClick={() => setEditingUser({ ...user, password: '' })}>
                      Edit
                    </button>{' '}
                    <button type="button" className="btn sm danger" onClick={() => setRemovingUser(user)}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {can('roles.manage') ? (
        <div className="panel">
          <div className="panel-head">
            <h2>Roles</h2>
            <span className="spacer" />
            <button
              type="button"
              className="btn"
              onClick={() => setEditingRole({ name: '', description: '', permissions: [], tagScope: [] })}
            >
              Add role
            </button>
          </div>
          <table className="grid">
            <thead>
              <tr><th>Role</th><th>Permissions</th><th>Camera scope</th><th>Users</th><th /></tr>
            </thead>
            <tbody>
              {roles.map((role) => (
                <tr key={role.id}>
                  <td>
                    <strong>{role.name}</strong>
                    {role.builtin ? <span className="badge" style={{ marginLeft: 6 }}>built-in</span> : null}
                    <div className="muted">{role.description}</div>
                  </td>
                  <td>{role.permissions.includes('*') ? 'everything' : `${role.permissions.length} granted`}</td>
                  <td className="muted">
                    {role.tagScope.length === 0
                      ? 'all cameras'
                      : role.tagScope.map((id) => tags.find((tag) => tag.id === id)?.name ?? id).join(', ')}
                  </td>
                  <td>{role.userCount ?? 0}</td>
                  <td className="actions">
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => setEditingRole(role.builtin
                        ? { ...role, id: undefined, name: `${role.name} (copy)`, builtin: false }
                        : role)}
                    >
                      {role.builtin ? 'Duplicate' : 'Edit'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {editingUser ? (
        <Modal
          title={editingUser.id ? `Edit ${editingUser.username}` : 'Add a user'}
          onClose={() => setEditingUser(null)}
          footer={(
            <>
              <button type="button" className="btn" onClick={() => setEditingUser(null)}>Cancel</button>
              <button type="button" className="btn primary" onClick={() => void saveUser()}>Save</button>
            </>
          )}
        >
          {!editingUser.id ? (
            <Field label="Username">
              <input
                className="input mono"
                autoFocus
                value={editingUser.username ?? ''}
                onChange={(event) => setEditingUser({ ...editingUser, username: event.target.value })}
              />
            </Field>
          ) : null}
          <Field label="Display name">
            <input
              className="input"
              value={editingUser.displayName ?? ''}
              onChange={(event) => setEditingUser({ ...editingUser, displayName: event.target.value })}
            />
          </Field>
          <Field label="Email">
            <input
              className="input"
              value={editingUser.email ?? ''}
              onChange={(event) => setEditingUser({ ...editingUser, email: event.target.value })}
            />
          </Field>
          <Field label="Role">
            <select
              className="select"
              value={editingUser.roleId ?? ''}
              onChange={(event) => setEditingUser({ ...editingUser, roleId: event.target.value })}
            >
              {roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
            </select>
          </Field>
          <Field
            label={editingUser.id ? 'New password' : 'Password'}
            hint="At least ten characters, and not a word an attacker would guess first."
          >
            <input
              className="input"
              type="password"
              autoComplete="new-password"
              value={editingUser.password ?? ''}
              onChange={(event) => setEditingUser({ ...editingUser, password: event.target.value })}
            />
          </Field>
          {editingUser.id ? (
            <label className="checkbox">
              <input
                type="checkbox"
                checked={editingUser.disabled ?? false}
                onChange={(event) => setEditingUser({ ...editingUser, disabled: event.target.checked })}
              />
              <span>Disabled — cannot sign in</span>
            </label>
          ) : null}
        </Modal>
      ) : null}

      {editingRole ? (
        <Modal
          title={editingRole.id ? `Edit ${editingRole.name}` : 'New role'}
          wide
          onClose={() => setEditingRole(null)}
          footer={(
            <>
              <button type="button" className="btn" onClick={() => setEditingRole(null)}>Cancel</button>
              <button type="button" className="btn primary" onClick={() => void saveRole()}>Save</button>
            </>
          )}
        >
          <div className="field-row">
            <Field label="Name">
              <input
                className="input"
                value={editingRole.name ?? ''}
                onChange={(event) => setEditingRole({ ...editingRole, name: event.target.value })}
              />
            </Field>
            <Field label="Description">
              <input
                className="input"
                value={editingRole.description ?? ''}
                onChange={(event) => setEditingRole({ ...editingRole, description: event.target.value })}
              />
            </Field>
          </div>

          <Field label="Permissions">
            <div className="stack">
              {permissions.map((permission) => {
                const on = (editingRole.permissions ?? []).includes(permission.id);
                return (
                  <label key={permission.id} className="checkbox" style={{ marginBottom: 0 }}>
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => setEditingRole({
                        ...editingRole,
                        permissions: on
                          ? (editingRole.permissions ?? []).filter((id) => id !== permission.id)
                          : [...(editingRole.permissions ?? []), permission.id],
                      })}
                    />
                    <span>
                      <span className="mono">{permission.id}</span>
                      <span className="muted"> — {permission.label}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </Field>

          <Field label="Camera scope" hint="Leave empty for every camera; otherwise this role only sees these groups.">
            <div className="row" style={{ flexWrap: 'wrap' }}>
              {tags.map((tag) => {
                const on = (editingRole.tagScope ?? []).includes(tag.id);
                return (
                  <button
                    key={tag.id}
                    type="button"
                    className={`chip${on ? ' on' : ''}`}
                    onClick={() => setEditingRole({
                      ...editingRole,
                      tagScope: on
                        ? (editingRole.tagScope ?? []).filter((id) => id !== tag.id)
                        : [...(editingRole.tagScope ?? []), tag.id],
                    })}
                  >
                    {tag.name}
                  </button>
                );
              })}
            </div>
          </Field>
        </Modal>
      ) : null}

      {removingUser ? (
        <Confirm
          title={`Delete ${removingUser.username}`}
          message="The account is removed. Their bookmarks and events stay."
          confirmLabel="Delete user"
          danger
          onClose={() => setRemovingUser(null)}
          onConfirm={() => {
            void api.delete(`/api/users/${removingUser.id}`).then(refresh).catch((error: Error) => {
              push({ kind: 'error', title: 'Could not delete', body: error.message });
            });
          }}
        />
      ) : null}
    </>
  );
}

/* -------------------------------- rules ---------------------------------- */

function RuleAdmin() {
  const { cameras } = useCatalog();
  const push = useToasts((state) => state.push);
  const [rules, setRules] = useState<AlarmRule[]>([]);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    api.get<AlarmRule[]>('/api/system/rules').then(setRules).catch(() => undefined);
  }, []);

  const update = (id: string, patch: Partial<AlarmRule>) => {
    setRules((current) => current.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)));
    setDirty(true);
  };

  const save = async () => {
    try {
      await api.put('/api/system/rules', rules);
      setDirty(false);
      push({ kind: 'info', title: 'Rules saved' });
    } catch (error) {
      push({ kind: 'error', title: 'Could not save rules', body: error instanceof Error ? error.message : '' });
    }
  };

  return (
    <div className="panel">
      <div className="panel-head">
        <h2>Alarm rules</h2>
        <span className="muted">What turns an event into something an operator is told about.</span>
        <span className="spacer" />
        <button
          type="button"
          className="btn"
          onClick={() => {
            setRules((current) => [...current, {
              id: `rule_${Date.now().toString(36)}`,
              name: 'New rule',
              enabled: false,
              eventTypes: ['motion'],
              cameraIds: [],
              minSeverity: 'warning',
              actions: ['notify'],
            }]);
            setDirty(true);
          }}
        >
          Add rule
        </button>
        <button type="button" className="btn primary" disabled={!dirty} onClick={() => void save()}>Save</button>
      </div>

      <div className="panel-body stack">
        {rules.map((rule) => (
          <div key={rule.id} className="panel" style={{ background: 'var(--bg-panel-2)' }}>
            <div className="panel-head">
              <label className="checkbox" style={{ margin: 0 }}>
                <input
                  type="checkbox"
                  checked={rule.enabled}
                  onChange={(event) => update(rule.id, { enabled: event.target.checked })}
                />
                <input
                  className="input"
                  style={{ width: 220 }}
                  value={rule.name}
                  onChange={(event) => update(rule.id, { name: event.target.value })}
                />
              </label>
              <span className="spacer" />
              <button
                type="button"
                className="btn sm danger"
                onClick={() => { setRules((current) => current.filter((entry) => entry.id !== rule.id)); setDirty(true); }}
              >
                Remove
              </button>
            </div>
            <div className="panel-body">
              <div className="field-row">
                <Field label="Event types" hint="Comma separated. Leave empty for every type.">
                  <input
                    className="input mono"
                    value={rule.eventTypes.join(',')}
                    onChange={(event) => update(rule.id, {
                      eventTypes: event.target.value.split(',').map((entry) => entry.trim()).filter(Boolean),
                    })}
                  />
                </Field>
                <Field label="Minimum severity">
                  <select
                    className="select"
                    value={rule.minSeverity}
                    onChange={(event) => update(rule.id, { minSeverity: event.target.value as AlarmRule['minSeverity'] })}
                  >
                    <option value="info">info</option>
                    <option value="warning">warning</option>
                    <option value="alarm">alarm</option>
                    <option value="critical">critical</option>
                  </select>
                </Field>
              </div>

              <Field label="Cameras" hint="None selected means every camera.">
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  {cameras.map((camera) => {
                    const on = rule.cameraIds.includes(camera.id);
                    return (
                      <button
                        key={camera.id}
                        type="button"
                        className={`chip${on ? ' on' : ''}`}
                        onClick={() => update(rule.id, {
                          cameraIds: on
                            ? rule.cameraIds.filter((id) => id !== camera.id)
                            : [...rule.cameraIds, camera.id],
                        })}
                      >
                        {camera.name}
                      </button>
                    );
                  })}
                </div>
              </Field>

              <Field label="Actions">
                <div className="row">
                  {(['notify', 'bookmark'] as const).map((action) => {
                    const on = rule.actions.includes(action);
                    return (
                      <button
                        key={action}
                        type="button"
                        className={`chip${on ? ' on' : ''}`}
                        onClick={() => update(rule.id, {
                          actions: on
                            ? rule.actions.filter((entry) => entry !== action)
                            : [...rule.actions, action],
                        })}
                      >
                        {action === 'notify' ? 'Alert operators' : 'Lock a bookmark on the footage'}
                      </button>
                    );
                  })}
                </div>
              </Field>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* -------------------------------- audit ---------------------------------- */

function AuditTrail() {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [filter, setFilter] = useState('');

  useEffect(() => {
    api.get<AuditEntry[]>('/api/system/audit?limit=300').then(setEntries).catch(() => undefined);
  }, []);

  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return entries;
    return entries.filter((entry) => (
      `${entry.username} ${entry.action} ${entry.target} ${entry.detail}`.toLowerCase().includes(needle)
    ));
  }, [entries, filter]);

  return (
    <div className="panel">
      <div className="panel-head">
        <h2>Audit trail</h2>
        <span className="spacer" />
        <input
          className="input"
          style={{ width: 240 }}
          placeholder="Filter…"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
      </div>
      <table className="grid">
        <thead>
          <tr><th className="mono">When</th><th>Who</th><th>Action</th><th>Detail</th><th className="mono">From</th></tr>
        </thead>
        <tbody>
          {shown.map((entry) => (
            <tr key={entry.id}>
              <td className="mono nowrap">{fullStamp(entry.at)}</td>
              <td>{entry.username || '—'}</td>
              <td className="mono">{entry.action}</td>
              <td className="muted">{entry.detail || entry.target}</td>
              <td className="mono muted">{entry.ip}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------------------------- camera recognition -------------------------- */

/**
 * Recognition settings for one camera. Face recognition is presented with its
 * consequences attached, and the purpose field is required rather than
 * optional — the server refuses the change without it.
 */
function CameraRecognition(props: {
  analytics: CameraAnalytics;
  onChange: (analytics: CameraAnalytics) => void;
}) {
  const can = useSession((state) => state.can);
  const [status, setStatus] = useState<AnalyticsStatus | null>(null);

  useEffect(() => {
    api.get<AnalyticsStatus>('/api/analytics/status').then(setStatus).catch(() => undefined);
  }, []);

  if (!can('analytics.view')) return null;
  const plate = props.analytics.plate ?? { enabled: false };
  const face = props.analytics.face ?? { enabled: false };
  const faceAllowedSystemWide = status?.policy.faceEnabled ?? false;
  const plateReady = status?.engines.find((engine) => engine.id === 'plate')?.ok ?? false;
  const faceReady = status?.engines.find((engine) => engine.id === 'face')?.ok ?? false;

  return (
    <div className="panel" style={{ marginTop: 14, background: 'var(--bg-panel-2)' }}>
      <div className="panel-head"><h2>Recognition</h2></div>
      <div className="panel-body">
        <label className="checkbox">
          <input
            type="checkbox"
            checked={plate.enabled}
            disabled={!plateReady}
            onChange={(event) => props.onChange({
              ...props.analytics,
              plate: { ...plate, enabled: event.target.checked },
            })}
          />
          <span>
            Read licence plates
            {!plateReady ? <span className="muted"> — engine unavailable</span> : null}
          </span>
        </label>

        {plate.enabled ? (
          <Field label="Plate format" hint="Choosing the local format lets the reader correct O for 0 and similar.">
            <select
              className="select"
              value={plate.grammar ?? 'free'}
              onChange={(event) => props.onChange({
                ...props.analytics,
                plate: { ...plate, enabled: true, grammar: event.target.value },
              })}
            >
              {(status?.grammars ?? []).map((grammar) => (
                <option key={grammar.id} value={grammar.id}>{grammar.label}</option>
              ))}
            </select>
          </Field>
        ) : null}

        <label className="checkbox" style={{ marginTop: 10 }}>
          <input
            type="checkbox"
            checked={face.enabled}
            disabled={!faceAllowedSystemWide || !faceReady || !can('analytics.manage')}
            onChange={(event) => props.onChange({
              ...props.analytics,
              face: { ...face, enabled: event.target.checked },
            })}
          />
          <span>
            Identify faces against watchlists
            {!faceAllowedSystemWide
              ? <span className="muted"> — switched off system-wide</span>
              : !faceReady ? <span className="muted"> — models not installed</span> : null}
          </span>
        </label>

        {face.enabled ? (
          <>
            <Field
              label="Purpose"
              hint="Required. Why this camera identifies people, and under what authority."
            >
              <textarea
                className="textarea"
                style={{ minHeight: 52 }}
                value={face.purpose ?? ''}
                onChange={(event) => props.onChange({
                  ...props.analytics,
                  face: { ...face, enabled: true, purpose: event.target.value },
                })}
              />
            </Field>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={face.storeAllDetections ?? false}
                onChange={(event) => props.onChange({
                  ...props.analytics,
                  face: { ...face, enabled: true, storeAllDetections: event.target.checked },
                })}
              />
              <span>
                Keep a template for every face seen, not only watchlist matches
                <span className="muted"> — this records everybody who walks past</span>
              </span>
            </label>
          </>
        ) : null}
      </div>
    </div>
  );
}
