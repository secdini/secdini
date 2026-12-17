import { useCallback, useEffect, useState } from 'react';
import { api, mediaUrl } from '../api/client';
import { onServerMessage } from '../api/socket';
import type { ExportJob, Investigation } from '../api/types';
import { Confirm, Empty, Field, Modal } from '../components/ui';
import { bytes, duration, fullStamp } from '../format';
import { useSession } from '../store/session';
import { useToasts } from '../store/toasts';

export function Investigations() {
  const can = useSession((state) => state.can);
  const push = useToasts((state) => state.push);

  const [investigations, setInvestigations] = useState<Investigation[]>([]);
  const [open, setOpen] = useState<Investigation | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [removing, setRemoving] = useState<Investigation | null>(null);
  const [jobs, setJobs] = useState<Record<string, ExportJob>>({});

  const refresh = useCallback(async () => {
    setInvestigations(await api.get<Investigation[]>('/api/investigations'));
  }, []);

  const reopen = useCallback(async (id: string) => {
    setOpen(await api.get<Investigation>(`/api/investigations/${id}`));
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    if (!can('video.export')) return undefined;
    api.get<ExportJob[]>('/api/exports')
      .then((list) => setJobs(Object.fromEntries(list.map((job) => [job.id, job]))))
      .catch(() => undefined);
    return onServerMessage((type, payload) => {
      if (type !== 'export.updated') return;
      const job = payload as ExportJob;
      setJobs((current) => ({ ...current, [job.id]: job }));
    });
  }, [can]);

  const create = async () => {
    try {
      const investigation = await api.post<Investigation>('/api/investigations', { name, description });
      setCreating(false);
      setName('');
      setDescription('');
      await refresh();
      setOpen(investigation);
    } catch (error) {
      push({ kind: 'error', title: 'Could not create', body: error instanceof Error ? error.message : '' });
    }
  };

  const exportAll = async (investigation: Investigation) => {
    try {
      await api.post(`/api/investigations/${investigation.id}/export`, { format: 'mp4-annotated' });
      push({ kind: 'info', title: 'Export started', body: 'Clips are being prepared.' });
      await reopen(investigation.id);
    } catch (error) {
      push({ kind: 'error', title: 'Export refused', body: error instanceof Error ? error.message : '' });
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Investigations</h1>
          <p>A case file: the clips that belong together, and the exports made from them.</p>
        </div>
        <div className="spacer" />
        {can('investigations.manage') ? (
          <button type="button" className="btn primary" onClick={() => setCreating(true)}>New investigation</button>
        ) : null}
      </div>

      <div className="panel">
        {investigations.length === 0 ? (
          <Empty title="No investigations">
            <p className="muted">Select a range on the playback timeline and add it to a case.</p>
          </Empty>
        ) : (
          <table className="grid">
            <thead>
              <tr><th>Name</th><th>Status</th><th>Opened by</th><th className="mono">Updated</th><th /></tr>
            </thead>
            <tbody>
              {investigations.map((investigation) => (
                <tr key={investigation.id}>
                  <td>
                    <strong>{investigation.name}</strong>
                    {investigation.description ? <div className="muted">{investigation.description}</div> : null}
                  </td>
                  <td>
                    <span className={`badge ${investigation.status === 'open' ? 'info' : 'ok'}`}>
                      {investigation.status}
                    </span>
                  </td>
                  <td className="muted">{investigation.createdByName ?? '—'}</td>
                  <td className="mono">{fullStamp(investigation.updatedAt)}</td>
                  <td className="actions">
                    <button type="button" className="btn sm" onClick={() => void reopen(investigation.id)}>Open</button>
                    {can('investigations.manage') ? (
                      <>
                        {' '}
                        <button type="button" className="btn sm danger" onClick={() => setRemoving(investigation)}>
                          Delete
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

      {creating ? (
        <Modal
          title="New investigation"
          onClose={() => setCreating(false)}
          footer={(
            <>
              <button type="button" className="btn" onClick={() => setCreating(false)}>Cancel</button>
              <button type="button" className="btn primary" onClick={() => void create()}>Create</button>
            </>
          )}
        >
          <Field label="Name">
            <input className="input" autoFocus value={name} onChange={(event) => setName(event.target.value)} />
          </Field>
          <Field label="What is being looked into?">
            <textarea className="textarea" value={description} onChange={(event) => setDescription(event.target.value)} />
          </Field>
        </Modal>
      ) : null}

      {open ? (
        <Modal
          title={open.name}
          wide
          onClose={() => setOpen(null)}
          footer={can('video.export') && (open.clips?.length ?? 0) > 0 ? (
            <button type="button" className="btn primary" onClick={() => void exportAll(open)}>
              Export every clip
            </button>
          ) : undefined}
        >
          {open.description ? <p className="muted" style={{ marginTop: 0 }}>{open.description}</p> : null}
          {(open.clips?.length ?? 0) === 0 ? (
            <Empty title="No clips yet">
              <p className="muted">Add ranges from the playback timeline.</p>
            </Empty>
          ) : (
            <table className="grid">
              <thead>
                <tr><th>Clip</th><th>Camera</th><th className="mono">From</th><th>Length</th><th>Export</th></tr>
              </thead>
              <tbody>
                {open.clips!.map((clip) => {
                  const job = clip.exportId ? jobs[clip.exportId] : undefined;
                  return (
                    <tr key={clip.id}>
                      <td>{clip.name}</td>
                      <td>{clip.cameraName ?? clip.cameraId}</td>
                      <td className="mono">{fullStamp(clip.startTs)}</td>
                      <td>{duration(clip.endTs - clip.startTs)}</td>
                      <td>
                        {!job ? <span className="muted">—</span> : job.status === 'done' ? (
                          <a className="btn sm" href={mediaUrl(`/api/media/exports/${job.id}/download`)}>
                            Download {bytes(job.bytes)}
                          </a>
                        ) : job.status === 'failed' ? (
                          <span className="badge alarm" title={job.error}>failed</span>
                        ) : (
                          <span className="badge info">{Math.round(job.progress * 100)}%</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Modal>
      ) : null}

      {removing ? (
        <Confirm
          title="Delete investigation"
          message={`"${removing.name}" and its clip list will be removed. Exports already made are kept.`}
          confirmLabel="Delete"
          danger
          onClose={() => setRemoving(null)}
          onConfirm={() => {
            void api.delete(`/api/investigations/${removing.id}`).then(refresh).catch(() => undefined);
          }}
        />
      ) : null}
    </div>
  );
}
