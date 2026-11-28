import { useMemo, useState } from 'react';
import type { Camera, Tag } from '../api/types';
import { StateDot } from './ui';

interface Props {
  cameras: Camera[];
  tags: Tag[];
  selectedId?: string | null;
  onActivate?: (camera: Camera) => void;
  onSelect?: (camera: Camera) => void;
  footer?: React.ReactNode;
}

const UNGROUPED = '__ungrouped__';

/**
 * The camera tree, grouped by tag. Cameras are dragged from here into a wall
 * cell; a double click drops one into the first free cell instead.
 */
export function CameraTree({ cameras, tags, selectedId, onActivate, onSelect, footer }: Props) {
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [dragging, setDragging] = useState<string | null>(null);
  const [offlineOnly, setOfflineOnly] = useState(false);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return cameras.filter((camera) => {
      if (offlineOnly && camera.state === 'streaming') return false;
      if (!needle) return true;
      return `${camera.name} ${camera.location} ${camera.description}`.toLowerCase().includes(needle);
    });
  }, [cameras, query, offlineOnly]);

  const groups = useMemo(() => {
    const byTag = new Map<string, Camera[]>();
    for (const camera of filtered) {
      const keys = camera.tags.length > 0 ? camera.tags : [UNGROUPED];
      for (const key of keys) {
        const bucket = byTag.get(key);
        if (bucket) bucket.push(camera);
        else byTag.set(key, [camera]);
      }
    }
    const named = tags
      .filter((tag) => byTag.has(tag.id))
      .map((tag) => ({ id: tag.id, name: tag.name, cameras: byTag.get(tag.id)! }));
    const loose = byTag.get(UNGROUPED);
    if (loose) named.push({ id: UNGROUPED, name: 'Ungrouped', cameras: loose });
    return named;
  }, [filtered, tags]);

  return (
    <>
      <div className="sidebar-header">
        <span className="sidebar-title">Cameras</span>
        <button
          type="button"
          className={`btn ghost sm${offlineOnly ? ' active' : ''}`}
          title="Show only cameras that are not streaming"
          onClick={() => setOfflineOnly((value) => !value)}
        >
          Issues
        </button>
      </div>

      <div style={{ padding: '8px 10px 4px' }}>
        <input
          className="input"
          placeholder="Search cameras…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>

      <div className="tree">
        {groups.length === 0 ? (
          <p className="muted" style={{ padding: '14px 10px', margin: 0 }}>Nothing matches.</p>
        ) : null}

        {groups.map((group) => (
          <div className="tree-group" key={group.id}>
            <div
              className="tree-group-head"
              onClick={() => setCollapsed((current) => ({ ...current, [group.id]: !current[group.id] }))}
            >
              <span>{collapsed[group.id] ? '▸' : '▾'}</span>
              <span>{group.name}</span>
              <span className="count">{group.cameras.length}</span>
            </div>

            {collapsed[group.id] ? null : group.cameras.map((camera) => (
              <div
                key={`${group.id}:${camera.id}`}
                className={[
                  'tree-item',
                  selectedId === camera.id ? 'selected' : '',
                  dragging === camera.id ? 'dragging' : '',
                ].filter(Boolean).join(' ')}
                draggable
                onDragStart={(event) => {
                  event.dataTransfer.setData('text/argus-camera', camera.id);
                  event.dataTransfer.effectAllowed = 'copy';
                  setDragging(camera.id);
                }}
                onDragEnd={() => setDragging(null)}
                onClick={() => onSelect?.(camera)}
                onDoubleClick={() => onActivate?.(camera)}
                title={camera.lastError || camera.description || camera.name}
              >
                <StateDot state={camera.state} />
                <span className="name">
                  {camera.name}
                  <span className="sub">{camera.location || camera.sourceKind}</span>
                </span>
                {camera.ptzKind !== 'none' ? <span className="muted" title="PTZ">⊕</span> : null}
                {camera.recordingMode === 'off' ? <span className="muted" title="Not recording">○</span> : null}
              </div>
            ))}
          </div>
        ))}
      </div>

      {footer}
    </>
  );
}
