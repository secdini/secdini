import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import type { Bookmark } from '../api/types';
import { Confirm, Empty, Field, Modal } from '../components/ui';
import { duration, fullStamp } from '../format';
import { useCatalog } from '../store/catalog';
import { useSession } from '../store/session';
import { useToasts } from '../store/toasts';

export function Bookmarks() {
  const { cameras, load } = useCatalog();
  const can = useSession((state) => state.can);
  const push = useToasts((state) => state.push);

  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [search, setSearch] = useState('');
  const [cameraId, setCameraId] = useState('');
  const [editing, setEditing] = useState<Bookmark | null>(null);
  const [removing, setRemoving] = useState<Bookmark | null>(null);

  const refresh = useCallback(async () => {
    const params = new URLSearchParams();
    if (search.trim()) params.set('search', search.trim());
    if (cameraId) params.set('cameraIds', cameraId);
    setBookmarks(await api.get<Bookmark[]>(`/api/bookmarks?${params.toString()}`));
  }, [search, cameraId]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { void refresh(); }, [refresh]);

  const save = async () => {
    if (!editing) return;
    try {
      await api.patch(`/api/bookmarks/${editing.id}`, {
        name: editing.name,
        description: editing.description,
        locked: editing.locked,
      });
      setEditing(null);
      void refresh();
    } catch (error) {
      push({ kind: 'error', title: 'Could not save', body: error instanceof Error ? error.message : '' });
    }
  };

  const remove = async (bookmark: Bookmark) => {
    try {
      await api.delete(`/api/bookmarks/${bookmark.id}`);
      void refresh();
    } catch (error) {
      push({ kind: 'error', title: 'Could not delete', body: error instanceof Error ? error.message : '' });
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Bookmarks</h1>
          <p>Moments somebody marked. Locked bookmarks hold their footage against retention.</p>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <input
            className="input"
            style={{ width: 240 }}
            placeholder="Search bookmarks…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <select className="select" style={{ width: 200 }} value={cameraId} onChange={(event) => setCameraId(event.target.value)}>
            <option value="">All cameras</option>
            {cameras.map((camera) => <option key={camera.id} value={camera.id}>{camera.name}</option>)}
          </select>
        </div>

        {bookmarks.length === 0 ? (
          <Empty title="No bookmarks yet">
            <p className="muted">Mark a moment from the live wall or the playback timeline.</p>
          </Empty>
        ) : (
          <table className="grid">
            <thead>
              <tr>
                <th>Name</th><th>Camera</th><th className="mono">When</th><th>Length</th><th>Author</th><th />
              </tr>
            </thead>
            <tbody>
              {bookmarks.map((bookmark) => (
                <tr key={bookmark.id}>
                  <td>
                    <strong>{bookmark.name}</strong>
                    {bookmark.locked ? <span className="badge warning" style={{ marginLeft: 6 }}>locked</span> : null}
                    {bookmark.description ? <div className="muted">{bookmark.description}</div> : null}
                  </td>
                  <td>{bookmark.cameraName ?? '—'}</td>
                  <td className="mono">{fullStamp(bookmark.atTs)}</td>
                  <td>{duration(bookmark.durationMs)}</td>
                  <td className="muted">{bookmark.createdByName ?? 'system'}</td>
                  <td className="actions">
                    {can('bookmarks.manage') ? (
                      <>
                        <button type="button" className="btn sm" onClick={() => setEditing(bookmark)}>Edit</button>
                        {' '}
                        <button type="button" className="btn sm danger" onClick={() => setRemoving(bookmark)}>Delete</button>
                      </>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {editing ? (
        <Modal
          title="Edit bookmark"
          onClose={() => setEditing(null)}
          footer={(
            <>
              <button type="button" className="btn" onClick={() => setEditing(null)}>Cancel</button>
              <button type="button" className="btn primary" onClick={() => void save()}>Save</button>
            </>
          )}
        >
          <Field label="Name">
            <input
              className="input"
              value={editing.name}
              onChange={(event) => setEditing({ ...editing, name: event.target.value })}
            />
          </Field>
          <Field label="Notes">
            <textarea
              className="textarea"
              value={editing.description}
              onChange={(event) => setEditing({ ...editing, description: event.target.value })}
            />
          </Field>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={editing.locked}
              onChange={(event) => setEditing({ ...editing, locked: event.target.checked })}
            />
            <span>Lock this footage — retention will not delete it</span>
          </label>
        </Modal>
      ) : null}

      {removing ? (
        <Confirm
          title="Delete bookmark"
          message={`"${removing.name}" will be removed. The recorded video itself is not deleted.`}
          confirmLabel="Delete"
          danger
          onConfirm={() => void remove(removing)}
          onClose={() => setRemoving(null)}
        />
      ) : null}
    </div>
  );
}
