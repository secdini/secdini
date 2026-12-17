import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import type { Camera, PtzPreset } from '../api/types';
import { useToasts } from '../store/toasts';

interface Props {
  camera: Camera;
  onClose: () => void;
}

/**
 * Press-and-hold pan/tilt/zoom. Holding sends a repeating continuous-move at a
 * fixed cadence and releasing sends a stop, which is how ONVIF devices expect
 * to be driven — a single move command with no stop leaves the head running.
 */
export function PtzPad({ camera, onClose }: Props) {
  const [presets, setPresets] = useState<PtzPreset[]>([]);
  const [speed, setSpeed] = useState(0.6);
  const repeatRef = useRef<number | null>(null);
  const push = useToasts((state) => state.push);

  useEffect(() => {
    let cancelled = false;
    api.get<{ presets: PtzPreset[] }>(`/api/cameras/${camera.id}/ptz`)
      .then((result) => { if (!cancelled) setPresets(result.presets); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [camera.id]);

  const move = (pan: number, tilt: number, zoom: number) => {
    void api.post(`/api/cameras/${camera.id}/ptz/move`, { pan, tilt, zoom, speed }).catch(() => undefined);
  };

  const stop = () => {
    if (repeatRef.current !== null) {
      window.clearInterval(repeatRef.current);
      repeatRef.current = null;
    }
    void api.post(`/api/cameras/${camera.id}/ptz/stop`).catch(() => undefined);
  };

  const hold = (pan: number, tilt: number, zoom: number) => {
    move(pan, tilt, zoom);
    if (repeatRef.current !== null) window.clearInterval(repeatRef.current);
    repeatRef.current = window.setInterval(() => move(pan, tilt, zoom), 300);
  };

  useEffect(() => () => {
    if (repeatRef.current !== null) window.clearInterval(repeatRef.current);
  }, []);

  const padButton = (label: string, pan: number, tilt: number, zoom = 0) => (
    <button
      type="button"
      onPointerDown={(event) => { event.stopPropagation(); hold(pan, tilt, zoom); }}
      onPointerUp={stop}
      onPointerLeave={() => { if (repeatRef.current !== null) stop(); }}
      onClick={(event) => event.stopPropagation()}
    >
      {label}
    </button>
  );

  const savePreset = async () => {
    const name = window.prompt('Name this preset');
    if (!name) return;
    try {
      const preset = await api.post<PtzPreset>(`/api/cameras/${camera.id}/ptz/presets`, { name });
      setPresets((current) => [...current.filter((entry) => entry.id !== preset.id), preset]
        .sort((a, b) => a.number - b.number));
    } catch (error) {
      push({ kind: 'error', title: 'Could not save preset', body: error instanceof Error ? error.message : '' });
    }
  };

  return (
    <div className="ptz" onClick={(event) => event.stopPropagation()}>
      <div className="ptz-pad">
        {padButton('↖', -1, 1)}{padButton('↑', 0, 1)}{padButton('↗', 1, 1)}
        {padButton('←', -1, 0)}
        <button type="button" onClick={(event) => { event.stopPropagation(); stop(); }} title="Stop">■</button>
        {padButton('→', 1, 0)}
        {padButton('↙', -1, -1)}{padButton('↓', 0, -1)}{padButton('↘', 1, -1)}
      </div>

      <div className="ptz-zoom">
        {padButton('－', 0, 0, -1)}
        {padButton('＋', 0, 0, 1)}
      </div>

      <input
        className="range"
        type="range"
        min={0.1}
        max={1}
        step={0.1}
        value={speed}
        title={`Speed ${(speed * 100).toFixed(0)}%`}
        onChange={(event) => setSpeed(Number(event.target.value))}
        style={{ marginTop: 8 }}
      />

      <div className="ptz-presets">
        {presets.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="chip"
            onClick={(event) => {
              event.stopPropagation();
              void api.post(`/api/cameras/${camera.id}/ptz/presets/${preset.id}/go`).catch(() => undefined);
            }}
          >
            {preset.number}. {preset.name}
          </button>
        ))}
      </div>

      <div className="row" style={{ marginTop: 7, gap: 4 }}>
        <button type="button" className="btn sm grow" onClick={(event) => { event.stopPropagation(); void savePreset(); }}>
          Save preset
        </button>
        <button type="button" className="btn sm ghost" onClick={(event) => { event.stopPropagation(); onClose(); }}>
          ✕
        </button>
      </div>
    </div>
  );
}
