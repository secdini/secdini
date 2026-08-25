import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export interface LatLon {
  latitude: number;
  longitude: number;
}

export interface MapMarker extends LatLon {
  id: string;
  label: string;
  kind: 'dock' | 'gate' | 'camera' | 'target';
}

interface Props {
  origin: LatLon;
  geofenceRadiusM: number;
  markers: MapMarker[];
  aircraft?: (LatLon & { headingDeg: number; state: string }) | null;
  track?: LatLon[];
  onPick?: (point: LatLon) => void;
  height?: number;
}

const EARTH_RADIUS_M = 6371008.8;
const toRadians = (degrees: number): number => (degrees * Math.PI) / 180;

/** Flat-earth offsets in metres — accurate well past the size of any one site. */
function toLocal(origin: LatLon, point: LatLon): { east: number; north: number } {
  const scale = Math.cos(toRadians(origin.latitude));
  return {
    north: toRadians(point.latitude - origin.latitude) * EARTH_RADIUS_M,
    east: toRadians(point.longitude - origin.longitude) * EARTH_RADIUS_M * scale,
  };
}

function fromLocal(origin: LatLon, east: number, north: number): LatLon {
  const scale = Math.cos(toRadians(origin.latitude));
  return {
    latitude: origin.latitude + (north / EARTH_RADIUS_M) * (180 / Math.PI),
    longitude: origin.longitude + (east / (EARTH_RADIUS_M * scale)) * (180 / Math.PI),
  };
}

const COLOURS = {
  grid: '#1a2230',
  fence: '#2c4a74',
  fenceFill: 'rgba(61, 139, 253, 0.05)',
  dock: '#3fb950',
  gate: '#d99a2b',
  camera: '#5c687c',
  target: '#e5534b',
  track: 'rgba(61, 139, 253, 0.55)',
  aircraft: '#3d8bfd',
  label: '#8794aa',
};

/**
 * A site plan drawn from local coordinates.
 *
 * There is no tile server and no network call: everything is positioned
 * relative to the dock in metres, which is all a site of this size needs and
 * means the map works on an isolated network — which is where a VMS usually
 * lives.
 */
export function SiteMap(props: Props) {
  const { origin, geofenceRadiusM, markers, aircraft, track = [], onPick } = props;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [hover, setHover] = useState<{ x: number; y: number; label: string } | null>(null);

  const points = useMemo(() => markers.map((marker) => ({
    marker,
    local: toLocal(origin, marker),
  })), [markers, origin]);

  /**
   * Scale to the site, not to the geofence.
   *
   * Fitting the whole fence in view leaves the buildings and gates squashed
   * into the middle where their labels collide; the fence is drawn anyway and
   * simply runs off the edge, which is how it reads on any tactical map.
   */
  const view = useMemo(() => {
    let extent = 0;
    for (const point of points) {
      extent = Math.max(extent, Math.abs(point.local.east), Math.abs(point.local.north));
    }
    if (aircraft) {
      const local = toLocal(origin, aircraft);
      extent = Math.max(extent, Math.abs(local.east), Math.abs(local.north));
    }
    // Never zoom in past the fence entirely, and never so far out that a small
    // site becomes a dot.
    return { extent: Math.max(Math.min(extent * 1.35, geofenceRadiusM * 1.15), 80) };
  }, [points, geofenceRadiusM, aircraft, origin]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    const ratio = window.devicePixelRatio || 1;
    const width = wrap.clientWidth;
    const height = wrap.clientHeight;
    if (canvas.width !== width * ratio || canvas.height !== height * ratio) {
      canvas.width = width * ratio;
      canvas.height = height * ratio;
    }
    const context = canvas.getContext('2d');
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);

    const centreX = width / 2;
    const centreY = height / 2;
    const scale = Math.min(width, height) / (view.extent * 2);
    const project = (east: number, north: number) => ({
      x: centreX + east * scale,
      // Screen y grows downwards; north does not.
      y: centreY - north * scale,
    });

    // Grid at a round spacing that stays legible as the view scales.
    const step = view.extent > 400 ? 100 : view.extent > 150 ? 50 : 20;
    context.strokeStyle = COLOURS.grid;
    context.lineWidth = 1;
    for (let metres = -Math.ceil(view.extent / step) * step; metres <= view.extent; metres += step) {
      const vertical = project(metres, 0);
      const horizontal = project(0, metres);
      context.beginPath();
      context.moveTo(vertical.x, 0);
      context.lineTo(vertical.x, height);
      context.moveTo(0, horizontal.y);
      context.lineTo(width, horizontal.y);
      context.stroke();
    }

    // Geofence.
    const dock = project(0, 0);
    context.beginPath();
    context.arc(dock.x, dock.y, geofenceRadiusM * scale, 0, Math.PI * 2);
    context.fillStyle = COLOURS.fenceFill;
    context.fill();
    context.strokeStyle = COLOURS.fence;
    context.setLineDash([6, 5]);
    context.stroke();
    context.setLineDash([]);
    context.fillStyle = COLOURS.fence;
    context.font = '11px ui-monospace, monospace';
    const fenceLabelX = Math.min(width - 60, dock.x + geofenceRadiusM * scale - 44);
    context.fillText(`geofence ${geofenceRadiusM} m`, Math.max(8, fenceLabelX), Math.max(14, dock.y - 6));

    // Flown track.
    if (track.length > 1) {
      context.strokeStyle = COLOURS.track;
      context.lineWidth = 2;
      context.beginPath();
      track.forEach((point, index) => {
        const local = toLocal(origin, point);
        const screen = project(local.east, local.north);
        if (index === 0) context.moveTo(screen.x, screen.y);
        else context.lineTo(screen.x, screen.y);
      });
      context.stroke();
      context.lineWidth = 1;
    }

    // Markers.
    for (const { marker, local } of points) {
      const screen = project(local.east, local.north);
      const colour = COLOURS[marker.kind];
      context.fillStyle = colour;

      if (marker.kind === 'dock') {
        context.fillRect(screen.x - 6, screen.y - 6, 12, 12);
      } else if (marker.kind === 'gate') {
        context.beginPath();
        context.moveTo(screen.x, screen.y - 7);
        context.lineTo(screen.x + 7, screen.y);
        context.lineTo(screen.x, screen.y + 7);
        context.lineTo(screen.x - 7, screen.y);
        context.closePath();
        context.fill();
      } else if (marker.kind === 'target') {
        context.beginPath();
        context.arc(screen.x, screen.y, 9, 0, Math.PI * 2);
        context.strokeStyle = colour;
        context.lineWidth = 2;
        context.stroke();
        context.beginPath();
        context.arc(screen.x, screen.y, 3, 0, Math.PI * 2);
        context.fill();
        context.lineWidth = 1;
      } else {
        context.beginPath();
        context.arc(screen.x, screen.y, 4, 0, Math.PI * 2);
        context.fill();
      }

      context.font = '11px system-ui, sans-serif';
      context.shadowColor = '#0a0f16';
      context.shadowBlur = 4;
      context.fillStyle = COLOURS.label;
      context.fillText(marker.label, screen.x + 10, screen.y + 4);
      context.shadowBlur = 0;
    }

    // Aircraft, drawn as an arrow pointing where it is going.
    if (aircraft) {
      const local = toLocal(origin, aircraft);
      const screen = project(local.east, local.north);
      const heading = toRadians(aircraft.headingDeg);
      context.save();
      context.translate(screen.x, screen.y);
      context.rotate(heading);
      context.fillStyle = COLOURS.aircraft;
      context.beginPath();
      context.moveTo(0, -11);
      context.lineTo(7, 8);
      context.lineTo(0, 4);
      context.lineTo(-7, 8);
      context.closePath();
      context.fill();
      context.restore();

      context.beginPath();
      context.arc(screen.x, screen.y, 15, 0, Math.PI * 2);
      context.strokeStyle = 'rgba(61, 139, 253, 0.35)';
      context.stroke();
    }
  }, [points, view, geofenceRadiusM, aircraft, track, origin]);

  useEffect(() => { draw(); }, [draw]);

  useEffect(() => {
    const observer = new ResizeObserver(() => draw());
    if (wrapRef.current) observer.observe(wrapRef.current);
    return () => observer.disconnect();
  }, [draw]);

  const pointFromEvent = (event: React.MouseEvent): LatLon => {
    const rect = wrapRef.current!.getBoundingClientRect();
    const scale = Math.min(rect.width, rect.height) / (view.extent * 2);
    const east = (event.clientX - rect.left - rect.width / 2) / scale;
    const north = -(event.clientY - rect.top - rect.height / 2) / scale;
    return fromLocal(origin, east, north);
  };

  return (
    <div
      className="site-map"
      ref={wrapRef}
      style={{ height: props.height ?? 340 }}
      onClick={(event) => onPick?.(pointFromEvent(event))}
      onMouseMove={(event) => {
        const rect = wrapRef.current!.getBoundingClientRect();
        const scale = Math.min(rect.width, rect.height) / (view.extent * 2);
        const east = (event.clientX - rect.left - rect.width / 2) / scale;
        const north = -(event.clientY - rect.top - rect.height / 2) / scale;
        const range = Math.round(Math.hypot(east, north));
        setHover({
          x: event.clientX - rect.left,
          y: event.clientY - rect.top,
          label: `${range} m from the dock`,
        });
      }}
      onMouseLeave={() => setHover(null)}
      title={onPick ? 'Click a spot to propose a flight there' : undefined}
    >
      <canvas ref={canvasRef} />
      {hover ? (
        <span className="site-map-hint" style={{ left: hover.x + 12, top: hover.y + 12 }}>{hover.label}</span>
      ) : null}
    </div>
  );
}
