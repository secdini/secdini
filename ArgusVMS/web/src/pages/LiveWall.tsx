import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import { subscribeMotion } from '../api/socket';
import type { Camera, Layout } from '../api/types';
import { CameraTree } from '../components/CameraTree';
import { cellArea, templateById, WALL_TEMPLATES } from '../components/layouts';
import { Field, Modal } from '../components/ui';
import { VideoTile } from '../components/VideoTile';
import { useCatalog } from '../store/catalog';
import { useSession } from '../store/session';
import { useToasts } from '../store/toasts';

const STORAGE_KEY = 'argus.wall';

interface WallState {
  template: string;
  cells: Array<string | null>;
}

function loadWall(): WallState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw) as WallState;
  } catch {
    /* fall through to the default */
  }
  return { template: '2x2', cells: Array(4).fill(null) };
}

export function LiveWall() {
  const { cameras, tags, load } = useCatalog();
  const can = useSession((state) => state.can);
  const push = useToasts((state) => state.push);

  const [wall, setWall] = useState<WallState>(loadWall);
  const [selected, setSelected] = useState<number | null>(null);
  const [dropTarget, setDropTarget] = useState<number | null>(null);
  const [layouts, setLayouts] = useState<Layout[]>([]);
  const [savingLayout, setSavingLayout] = useState(false);
  const [layoutName, setLayoutName] = useState('');
  const [shareLayout, setShareLayout] = useState(false);
  const [bookmarkFor, setBookmarkFor] = useState<{ camera: Camera; at: number } | null>(null);
  const [bookmarkName, setBookmarkName] = useState('');
  const [sequence, setSequence] = useState(false);

  const template = templateById(wall.template);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { localStorage.setItem(STORAGE_KEY, JSON.stringify(wall)); }, [wall]);

  useEffect(() => {
    api.get<Layout[]>('/api/layouts').then(setLayouts).catch(() => undefined);
  }, []);

  // Only meter the cameras actually on the wall.
  useEffect(() => {
    subscribeMotion(wall.cells.filter((id): id is string => id !== null));
  }, [wall.cells]);

  const setTemplate = (id: string) => {
    const next = templateById(id);
    setWall((current) => {
      const cells = Array.from({ length: next.cells }, (_, index) => current.cells[index] ?? null);
      return { template: id, cells };
    });
  };

  const place = useCallback((index: number, cameraId: string | null) => {
    setWall((current) => {
      const cells = [...current.cells];
      cells[index] = cameraId;
      return { ...current, cells };
    });
  }, []);

  const placeInFirstFree = useCallback((cameraId: string) => {
    setWall((current) => {
      const cells = [...current.cells];
      const free = cells.indexOf(null);
      cells[free === -1 ? 0 : free] = cameraId;
      return { ...current, cells };
    });
  }, []);

  /** Rotate the cameras that are not on the wall through the last cell. */
  useEffect(() => {
    if (!sequence) return undefined;
    const timer = window.setInterval(() => {
      setWall((current) => {
        const onWall = new Set(current.cells.filter(Boolean) as string[]);
        const pool = cameras.filter((camera) => camera.enabled && !onWall.has(camera.id));
        if (pool.length === 0) return current;
        const cells = [...current.cells];
        cells[cells.length - 1] = pool[Math.floor(Math.random() * pool.length)]!.id;
        return { ...current, cells };
      });
    }, 12_000);
    return () => window.clearInterval(timer);
  }, [sequence, cameras]);

  const saveLayout = async () => {
    try {
      const layout = await api.post<Layout>('/api/layouts', {
        name: layoutName || 'Untitled layout',
        template: wall.template,
        cells: wall.cells.map((cameraId, index) => ({ index, cameraId })),
        shared: shareLayout,
      });
      setLayouts((current) => [...current, layout]);
      setSavingLayout(false);
      setLayoutName('');
      push({ kind: 'info', title: 'Layout saved', body: layout.name });
    } catch (error) {
      push({ kind: 'error', title: 'Could not save layout', body: error instanceof Error ? error.message : '' });
    }
  };

  const applyLayout = (layout: Layout) => {
    const size = templateById(layout.template).cells;
    const cells = Array<string | null>(size).fill(null);
    for (const cell of layout.cells) {
      if (cell.index < size) cells[cell.index] = cell.cameraId;
    }
    setWall({ template: layout.template, cells });
  };

  const createBookmark = async () => {
    if (!bookmarkFor) return;
    try {
      await api.post('/api/bookmarks', {
        cameraId: bookmarkFor.camera.id,
        atTs: Math.round(bookmarkFor.at),
        durationMs: 60_000,
        name: bookmarkName || `Bookmark on ${bookmarkFor.camera.name}`,
      });
      push({ kind: 'info', title: 'Bookmark saved' });
      setBookmarkFor(null);
      setBookmarkName('');
    } catch (error) {
      push({ kind: 'error', title: 'Could not bookmark', body: error instanceof Error ? error.message : '' });
    }
  };

  const cameraMap = useMemo(() => new Map(cameras.map((camera) => [camera.id, camera])), [cameras]);

  return (
    <div className="workspace">
      <aside className="sidebar">
        <CameraTree
          cameras={cameras}
          tags={tags}
          onActivate={(camera) => placeInFirstFree(camera.id)}
          onSelect={(camera) => { if (selected !== null) place(selected, camera.id); }}
        />
      </aside>

      <div className="main">
        <div className="toolbar">
          <span className="toolbar-label">Layout</span>
          <div className="segmented">
            {WALL_TEMPLATES.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={entry.id === wall.template ? 'on' : ''}
                onClick={() => setTemplate(entry.id)}
              >
                {entry.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className={`btn sm${sequence ? ' active' : ''}`}
            title="Cycle unwatched cameras through the last cell"
            onClick={() => setSequence((value) => !value)}
          >
            Sequence
          </button>

          <span className="spacer" />

          {layouts.length > 0 ? (
            <select
              className="select"
              style={{ width: 190 }}
              value=""
              onChange={(event) => {
                const layout = layouts.find((entry) => entry.id === event.target.value);
                if (layout) applyLayout(layout);
              }}
            >
              <option value="">Saved layouts…</option>
              {layouts.map((layout) => (
                <option key={layout.id} value={layout.id}>
                  {layout.name}{layout.shared ? ' (shared)' : ''}
                </option>
              ))}
            </select>
          ) : null}

          <button type="button" className="btn sm" onClick={() => setSavingLayout(true)}>Save layout</button>
          <button
            type="button"
            className="btn sm ghost"
            onClick={() => setWall((current) => ({ ...current, cells: current.cells.map(() => null) }))}
          >
            Clear
          </button>
        </div>

        <div
          className="wall"
          style={{
            gridTemplateColumns: template.columns,
            gridTemplateRows: template.rows,
            gridTemplateAreas: template.areas,
          }}
        >
          {wall.cells.map((cameraId, index) => (
            <div
              key={index}
              style={{ gridArea: cellArea(template, index), display: 'flex', minHeight: 0 }}
              className={dropTarget === index ? 'dropping' : ''}
              onDragOver={(event) => {
                if (!event.dataTransfer.types.includes('text/argus-camera')) return;
                event.preventDefault();
                setDropTarget(index);
              }}
              onDragLeave={() => setDropTarget((current) => (current === index ? null : current))}
              onDrop={(event) => {
                event.preventDefault();
                const id = event.dataTransfer.getData('text/argus-camera');
                if (id) place(index, id);
                setDropTarget(null);
              }}
            >
              <VideoTile
                camera={cameraId ? cameraMap.get(cameraId) : undefined}
                mode="live"
                selected={selected === index}
                canPtz={can('ptz.control')}
                onSelect={() => setSelected(index)}
                onRemove={cameraId ? () => place(index, null) : undefined}
                onBookmark={can('bookmarks.manage')
                  ? (camera, at) => { setBookmarkFor({ camera, at }); setBookmarkName(''); }
                  : undefined}
              />
            </div>
          ))}
        </div>
      </div>

      {savingLayout ? (
        <Modal
          title="Save this layout"
          onClose={() => setSavingLayout(false)}
          footer={(
            <>
              <button type="button" className="btn" onClick={() => setSavingLayout(false)}>Cancel</button>
              <button type="button" className="btn primary" onClick={() => void saveLayout()}>Save</button>
            </>
          )}
        >
          <Field label="Name">
            <input
              className="input"
              value={layoutName}
              autoFocus
              placeholder="Night shift — main entrances"
              onChange={(event) => setLayoutName(event.target.value)}
            />
          </Field>
          {can('layouts.share') ? (
            <label className="checkbox">
              <input type="checkbox" checked={shareLayout} onChange={(event) => setShareLayout(event.target.checked)} />
              <span>Share with everybody</span>
            </label>
          ) : null}
        </Modal>
      ) : null}

      {bookmarkFor ? (
        <Modal
          title={`Bookmark — ${bookmarkFor.camera.name}`}
          onClose={() => setBookmarkFor(null)}
          footer={(
            <>
              <button type="button" className="btn" onClick={() => setBookmarkFor(null)}>Cancel</button>
              <button type="button" className="btn primary" onClick={() => void createBookmark()}>Save bookmark</button>
            </>
          )}
        >
          <Field label="What happened?" hint="Bookmarks are searchable and show up on the playback timeline.">
            <input
              className="input"
              autoFocus
              value={bookmarkName}
              placeholder="Delivery van at the gate"
              onChange={(event) => setBookmarkName(event.target.value)}
            />
          </Field>
        </Modal>
      ) : null}
    </div>
  );
}
