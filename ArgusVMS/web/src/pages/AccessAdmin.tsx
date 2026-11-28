import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import type {
  AccessProviderSummary, AccessTag, Gate, LenelConfig, ReaderMapping, SyncResult,
} from '../api/types';
import { Empty, Field } from '../components/ui';
import { fullStamp, relative } from '../format';
import { useSession } from '../store/session';
import { useToasts } from '../store/toasts';

const BLANK: LenelConfig = {
  enabled: false,
  baseUrl: '',
  username: '',
  password: '',
  directory: '',
  verifyTls: true,
  pollSeconds: 10,
  syncMinutes: 30,
  applicationId: '',
  hasPassword: false,
};

/**
 * The link to the access control system.
 *
 * Argus keeps working without one: readers can post to the webhook and an
 * operator can register tags by hand. A provider takes that over — OnGuard
 * owns the credential register, and its events become tag reads, alarms and,
 * where a gate is breached, a dispatch proposal.
 */
export function AccessAdmin() {
  const can = useSession((state) => state.can);
  const push = useToasts((state) => state.push);

  const [provider, setProvider] = useState<AccessProviderSummary | null>(null);
  const [draft, setDraft] = useState<LenelConfig>(BLANK);
  const [readers, setReaders] = useState<ReaderMapping[]>([]);
  const [gates, setGates] = useState<Gate[]>([]);
  const [tags, setTags] = useState<AccessTag[]>([]);
  const [busy, setBusy] = useState<'' | 'save' | 'test' | 'sync'>('');

  const refresh = useCallback(async () => {
    const [list, readerList, gateList, tagList] = await Promise.all([
      api.get<AccessProviderSummary[]>('/api/access/providers').catch(() => [] as AccessProviderSummary[]),
      api.get<ReaderMapping[]>('/api/access/providers/lenel/readers').catch(() => [] as ReaderMapping[]),
      api.get<Gate[]>('/api/access/gates').catch(() => [] as Gate[]),
      api.get<AccessTag[]>('/api/access/tags').catch(() => [] as AccessTag[]),
    ]);
    const lenel = list.find((entry) => entry.id === 'lenel') ?? null;
    setProvider(lenel);
    if (lenel?.config) setDraft({ ...BLANK, ...lenel.config, password: '' });
    setReaders(readerList);
    setGates(gateList);
    setTags(tagList);
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  // Status is worth watching while a sync or a poll is in flight.
  useEffect(() => {
    const timer = window.setInterval(() => {
      api.get<AccessProviderSummary[]>('/api/access/providers')
        .then((list) => setProvider(list.find((entry) => entry.id === 'lenel') ?? null))
        .catch(() => undefined);
    }, 15_000);
    return () => window.clearInterval(timer);
  }, []);

  const save = async () => {
    setBusy('save');
    try {
      // An empty password field means "leave the stored one alone".
      const body: Partial<LenelConfig> = { ...draft };
      delete body.hasPassword;
      if (!draft.password) delete body.password;
      await api.put('/api/access/providers/lenel/config', body);
      push({ kind: 'info', title: 'OnGuard settings saved' });
      await refresh();
    } catch (error) {
      push({ kind: 'error', title: 'Could not save', body: error instanceof Error ? error.message : '' });
    } finally {
      setBusy('');
    }
  };

  const testConnection = async () => {
    setBusy('test');
    try {
      const health = await api.post<{ ok: boolean; detail: string }>('/api/access/providers/lenel/test', {});
      push({
        kind: health.ok ? 'info' : 'error',
        title: health.ok ? 'OnGuard answered' : 'OnGuard did not answer',
        body: health.detail,
      });
      await refresh();
    } catch (error) {
      push({ kind: 'error', title: 'Test failed', body: error instanceof Error ? error.message : '' });
    } finally {
      setBusy('');
    }
  };

  const syncNow = async () => {
    setBusy('sync');
    try {
      const result = await api.post<SyncResult>('/api/access/providers/lenel/sync', {});
      push({
        kind: 'info',
        title: 'Register reconciled',
        body: `${result.added} added, ${result.updated} updated, ${result.deactivated} deactivated, `
          + `${result.readers} reader(s)`,
      });
      await refresh();
    } catch (error) {
      push({ kind: 'error', title: 'Sync failed', body: error instanceof Error ? error.message : '' });
    } finally {
      setBusy('');
    }
  };

  const mapReader = async (reader: ReaderMapping, gateId: string) => {
    try {
      await api.put(`/api/access/providers/lenel/readers/${encodeURIComponent(reader.externalId)}`, {
        gateId: gateId || null,
      });
      await refresh();
    } catch (error) {
      push({ kind: 'error', title: 'Could not map reader', body: error instanceof Error ? error.message : '' });
    }
  };

  const state = provider?.state;
  const synced = tags.filter((tag) => tag.source === 'lenel');
  const manage = can('access.manage');

  return (
    <>
      <div className="panel">
        <div className="panel-head">
          <h2>Lenel OnGuard</h2>
          <span className="muted">Credentials, readers and events over OpenAccess.</span>
          <span className="spacer" />
          <span className={state?.healthy ? 'badge ok' : 'badge'}>
            {!provider?.configured ? 'not configured' : state?.healthy ? 'connected' : 'not connected'}
          </span>
        </div>

        <div className="panel-body">
          <div className="field-row">
          <Field label="OpenAccess base URL" hint="The OnGuard web host, e.g. https://onguard.example.com">
            <input
              className="input"
              value={draft.baseUrl}
              disabled={!manage}
              onChange={(event) => setDraft({ ...draft, baseUrl: event.target.value })}
            />
          </Field>
          <Field label="Application id" hint="The id OnGuard issues for this OpenAccess client.">
            <input
              className="input"
              value={draft.applicationId}
              disabled={!manage}
              onChange={(event) => setDraft({ ...draft, applicationId: event.target.value })}
            />
          </Field>
          <Field label="User">
            <input
              className="input"
              value={draft.username}
              disabled={!manage}
              onChange={(event) => setDraft({ ...draft, username: event.target.value })}
            />
          </Field>
          <Field
            label="Password"
            hint={draft.hasPassword ? 'A password is stored. Leave blank to keep it.' : 'No password stored yet.'}
          >
            <input
              className="input"
              type="password"
              value={draft.password}
              disabled={!manage}
              placeholder={draft.hasPassword ? '••••••••' : ''}
              onChange={(event) => setDraft({ ...draft, password: event.target.value })}
            />
          </Field>
          <Field label="Directory" hint="Blank for the OnGuard internal directory.">
            <input
              className="input"
              value={draft.directory}
              disabled={!manage}
              onChange={(event) => setDraft({ ...draft, directory: event.target.value })}
            />
          </Field>
          <Field label="Poll events every" hint="Seconds between event pulls (2–300).">
            <input
              className="input"
              type="number"
              min={2}
              max={300}
              value={draft.pollSeconds}
              disabled={!manage}
              onChange={(event) => setDraft({ ...draft, pollSeconds: Number(event.target.value) })}
            />
          </Field>
          <Field label="Reconcile register every" hint="Minutes between credential syncs (1–1440).">
            <input
              className="input"
              type="number"
              min={1}
              max={1440}
              value={draft.syncMinutes}
              disabled={!manage}
              onChange={(event) => setDraft({ ...draft, syncMinutes: Number(event.target.value) })}
            />
          </Field>
          </div>

          <label className="checkbox" style={{ marginTop: 12 }}>
            <input
              type="checkbox"
              checked={draft.verifyTls}
              disabled={!manage}
              onChange={(event) => setDraft({ ...draft, verifyTls: event.target.checked })}
            />
            <span>Verify the OnGuard certificate — turn this off only on a lab appliance you control</span>
          </label>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={draft.enabled}
              disabled={!manage}
              onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })}
            />
            <span>Poll OnGuard for events and let it own the tag register</span>
          </label>
        </div>

        {manage ? (
          <div className="form-actions">
            <button type="button" className="btn primary" disabled={busy !== ''} onClick={() => void save()}>
              {busy === 'save' ? 'Saving…' : 'Save settings'}
            </button>
            <button type="button" className="btn" disabled={busy !== ''} onClick={() => void testConnection()}>
              {busy === 'test' ? 'Testing…' : 'Test connection'}
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy !== '' || !provider?.configured}
              onClick={() => void syncNow()}
            >
              {busy === 'sync' ? 'Syncing…' : 'Sync now'}
            </button>
          </div>
        ) : null}
      </div>

      <div className="panel">
        <div className="panel-head">
          <h2>Status</h2>
          <span className="muted">What the link has actually done.</span>
        </div>
        <table className="grid">
          <tbody>
            <tr>
              <th>Last contact</th>
              <td>{state?.detail || '—'}</td>
            </tr>
            <tr>
              <th>Register reconciled</th>
              <td>{state?.lastSyncAt ? `${relative(state.lastSyncAt)} — ${fullStamp(state.lastSyncAt)}` : 'never'}</td>
            </tr>
            <tr>
              <th>Last event</th>
              <td>{state?.lastEventAt ? `${relative(state.lastEventAt)} — ${fullStamp(state.lastEventAt)}` : 'none yet'}</td>
            </tr>
            <tr>
              <th>Event cursor</th>
              <td className="mono">{state?.cursor || '—'}</td>
            </tr>
            <tr>
              <th>Credentials held</th>
              <td>{synced.length} from OnGuard, {tags.length - synced.length} entered by hand</td>
            </tr>
            {state?.lastError ? (
              <tr>
                <th>Last error</th>
                <td className="text-bad">{state.lastError}</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <div className="panel">
        <div className="panel-head">
          <h2>Readers</h2>
          <span className="muted">
            Map an OnGuard reader onto a gate so its events land on the right barrier and camera.
          </span>
        </div>
        {readers.length === 0 ? (
          <Empty title="No readers seen yet">Run a sync once OnGuard is reachable.</Empty>
        ) : (
          <table className="grid">
            <thead>
              <tr><th>Reader</th><th className="mono">OnGuard id</th><th>Gate</th></tr>
            </thead>
            <tbody>
              {readers.map((reader) => (
                <tr key={reader.id}>
                  <td>{reader.externalName}</td>
                  <td className="mono">{reader.externalId}</td>
                  <td>
                    <select
                      className="input"
                      value={reader.gateId ?? ''}
                      disabled={!manage}
                      onChange={(event) => void mapReader(reader, event.target.value)}
                    >
                      <option value="">Not mapped</option>
                      {gates.map((gate) => (
                        <option key={gate.id} value={gate.id}>{gate.name}</option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
