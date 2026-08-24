import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { mediaUrl } from '../api/client';
import type { TimelineTrack } from '../api/types';
import { clockDate, clockTime } from '../format';

interface Props {
  cameraIds: string[];
  cameraNames: Record<string, string>;
  tracks: TimelineTrack[];
  windowStart: number;
  windowEnd: number;
  playhead: number;
  selection: { start: number; end: number } | null;
  onSeek: (ts: number) => void;
  onWindow: (start: number, end: number) => void;
  onSelection: (selection: { start: number; end: number } | null) => void;
}

const RULER_HEIGHT = 22;
const MIN_SPAN_MS = 30_000;
const MAX_SPAN_MS = 14 * 86_400_000;

const COLORS = {
  ruler: '#5c687c',
  rulerLine: '#232c3b',
  rowAlt: '#0f141d',
  block: '#2c5c9e',
  blockEdge: '#4680cc',
  event: '#d99a2b',
  alarm: '#e5534b',
  bookmark: '#35c2a8',
  playhead: '#ff5f56',
  selection: 'rgba(61, 139, 253, 0.22)',
  selectionEdge: '#3d8bfd',
  label: '#8794aa',
};

/** Tick spacing that lands on human numbers for the current zoom level. */
function tickStep(spanMs: number): number {
  const targets = [
    1000, 5000, 10_000, 30_000,
    60_000, 300_000, 600_000, 900_000, 1_800_000,
    3_600_000, 7_200_000, 21_600_000, 43_200_000,
    86_400_000, 7 * 86_400_000,
  ];
  const ideal = spanMs / 8;
  return targets.find((step) => step >= ideal) ?? targets[targets.length - 1]!;
}

function tickLabel(ts: number, step: number): string {
  if (step >= 86_400_000) return clockDate(ts);
  if (step >= 3_600_000) return clockTime(ts).slice(0, 5);
  return clockTime(ts);
}

export function Timeline(props: Props) {
  const {
    cameraIds, cameraNames, tracks, windowStart, windowEnd, playhead, selection,
    onSeek, onWindow, onSelection,
  } = props;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ kind: 'scrub' | 'select' | 'pan'; startX: number; startTs: number } | null>(null);
  const [hover, setHover] = useState<{ x: number; ts: number; cameraId: string | null } | null>(null);

  const span = Math.max(MIN_SPAN_MS, windowEnd - windowStart);
  const trackMap = useMemo(() => new Map(tracks.map((track) => [track.cameraId, track])), [tracks]);

  const toX = useCallback(
    (ts: number, width: number) => ((ts - windowStart) / span) * width,
    [windowStart, span],
  );
  const toTs = useCallback(
    (x: number, width: number) => windowStart + (x / width) * span,
    [windowStart, span],
  );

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

    // Ruler
    context.fillStyle = '#0d1219';
    context.fillRect(0, 0, width, RULER_HEIGHT);
    context.strokeStyle = COLORS.rulerLine;
    context.beginPath();
    context.moveTo(0, RULER_HEIGHT + 0.5);
    context.lineTo(width, RULER_HEIGHT + 0.5);
    context.stroke();

    const step = tickStep(span);
    const offset = new Date().getTimezoneOffset() * 60_000;
    const firstTick = Math.ceil((windowStart - offset) / step) * step + offset;
    context.font = '11px ui-monospace, monospace';
    context.textBaseline = 'middle';

    for (let ts = firstTick; ts <= windowEnd; ts += step) {
      const x = Math.round(toX(ts, width)) + 0.5;
      context.strokeStyle = COLORS.rulerLine;
      context.beginPath();
      context.moveTo(x, 0);
      context.lineTo(x, height);
      context.stroke();
      context.fillStyle = COLORS.ruler;
      context.fillText(tickLabel(ts, step), x + 4, RULER_HEIGHT / 2);
    }

    // Tracks
    const rows = Math.max(1, cameraIds.length);
    const rowHeight = (height - RULER_HEIGHT) / rows;

    cameraIds.forEach((cameraId, index) => {
      const top = RULER_HEIGHT + index * rowHeight;
      if (index % 2 === 1) {
        context.fillStyle = COLORS.rowAlt;
        context.fillRect(0, top, width, rowHeight);
      }

      const track = trackMap.get(cameraId);
      const barTop = top + rowHeight * 0.32;
      const barHeight = Math.max(6, rowHeight * 0.4);

      if (track) {
        for (const block of track.blocks) {
          const x1 = toX(block.start, width);
          const x2 = toX(block.end, width);
          const w = Math.max(1, x2 - x1);
          context.fillStyle = COLORS.block;
          context.fillRect(x1, barTop, w, barHeight);
          if (w > 3) {
            context.fillStyle = COLORS.blockEdge;
            context.fillRect(x1, barTop, w, 1);
          }
        }

        for (const event of track.events) {
          const x = toX(event.startedAt, width);
          const end = event.endedAt ? toX(event.endedAt, width) : x + 2;
          context.fillStyle = event.severity === 'alarm' || event.severity === 'critical'
            ? COLORS.alarm
            : COLORS.event;
          context.fillRect(x, top + rowHeight * 0.12, Math.max(2, end - x), rowHeight * 0.16);
        }

        for (const bookmark of track.bookmarks) {
          const x = toX(bookmark.atTs, width);
          context.fillStyle = COLORS.bookmark;
          context.beginPath();
          context.moveTo(x, top + rowHeight - 3);
          context.lineTo(x - 5, top + rowHeight - 11);
          context.lineTo(x + 5, top + rowHeight - 11);
          context.closePath();
          context.fill();
        }
      }

      context.fillStyle = COLORS.label;
      context.font = '11px system-ui, sans-serif';
      context.fillText(cameraNames[cameraId] ?? cameraId, 6, top + 10);

      context.strokeStyle = COLORS.rulerLine;
      context.beginPath();
      context.moveTo(0, Math.round(top) + 0.5);
      context.lineTo(width, Math.round(top) + 0.5);
      context.stroke();
    });

    // Selection
    if (selection) {
      const x1 = toX(selection.start, width);
      const x2 = toX(selection.end, width);
      context.fillStyle = COLORS.selection;
      context.fillRect(x1, RULER_HEIGHT, x2 - x1, height - RULER_HEIGHT);
      context.strokeStyle = COLORS.selectionEdge;
      context.beginPath();
      context.moveTo(x1 + 0.5, RULER_HEIGHT);
      context.lineTo(x1 + 0.5, height);
      context.moveTo(x2 - 0.5, RULER_HEIGHT);
      context.lineTo(x2 - 0.5, height);
      context.stroke();
    }

    // Playhead
    const playX = Math.round(toX(playhead, width)) + 0.5;
    context.strokeStyle = COLORS.playhead;
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(playX, 0);
    context.lineTo(playX, height);
    context.stroke();
    context.fillStyle = COLORS.playhead;
    context.beginPath();
    context.moveTo(playX - 5, 0);
    context.lineTo(playX + 5, 0);
    context.lineTo(playX, 8);
    context.closePath();
    context.fill();
  }, [cameraIds, cameraNames, playhead, selection, span, toX, trackMap, windowEnd, windowStart]);

  useEffect(() => {
    draw();
  }, [draw]);

  useEffect(() => {
    const observer = new ResizeObserver(() => draw());
    if (wrapRef.current) observer.observe(wrapRef.current);
    return () => observer.disconnect();
  }, [draw]);

  const pointerTs = (event: React.PointerEvent | React.MouseEvent): { ts: number; x: number; row: number } => {
    const wrap = wrapRef.current!;
    const rect = wrap.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const rowHeight = (rect.height - RULER_HEIGHT) / Math.max(1, cameraIds.length);
    const row = y <= RULER_HEIGHT ? -1 : Math.floor((y - RULER_HEIGHT) / rowHeight);
    return { ts: toTs(x, rect.width), x, row };
  };

  const onPointerDown = (event: React.PointerEvent) => {
    const { ts, x } = pointerTs(event);
    (event.target as Element).setPointerCapture?.(event.pointerId);
    if (event.shiftKey) {
      dragRef.current = { kind: 'select', startX: x, startTs: ts };
      onSelection({ start: ts, end: ts });
    } else if (event.altKey || event.button === 1) {
      dragRef.current = { kind: 'pan', startX: x, startTs: ts };
    } else {
      dragRef.current = { kind: 'scrub', startX: x, startTs: ts };
      onSeek(ts);
    }
  };

  const onPointerMove = (event: React.PointerEvent) => {
    const { ts, x, row } = pointerTs(event);
    setHover({ x, ts, cameraId: row >= 0 ? cameraIds[row] ?? null : null });

    const drag = dragRef.current;
    if (!drag) return;
    if (drag.kind === 'scrub') {
      onSeek(ts);
    } else if (drag.kind === 'select') {
      onSelection({ start: Math.min(drag.startTs, ts), end: Math.max(drag.startTs, ts) });
    } else {
      const width = wrapRef.current!.clientWidth;
      const shift = ((drag.startX - x) / width) * span;
      onWindow(windowStart + shift, windowEnd + shift);
      dragRef.current = { ...drag, startX: x };
    }
  };

  const endDrag = () => { dragRef.current = null; };

  const onWheel = (event: React.WheelEvent) => {
    event.preventDefault();
    const { ts } = pointerTs(event);
    const factor = event.deltaY > 0 ? 1.25 : 0.8;
    const nextSpan = Math.min(MAX_SPAN_MS, Math.max(MIN_SPAN_MS, span * factor));
    const ratio = (ts - windowStart) / span;
    const start = ts - nextSpan * ratio;
    onWindow(start, start + nextSpan);
  };

  return (
    <div
      className="timeline-canvas-wrap"
      ref={wrapRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onPointerLeave={() => { endDrag(); setHover(null); }}
      onWheel={onWheel}
      onContextMenu={(event) => event.preventDefault()}
      title="Drag to scrub · Shift-drag to select a range · Alt-drag to pan · Wheel to zoom"
    >
      <canvas ref={canvasRef} />
      {hover?.cameraId ? (
        <div
          className="timeline-preview"
          style={{ left: Math.max(96, hover.x), top: RULER_HEIGHT + 4 }}
        >
          <img
            src={mediaUrl(`/api/media/frame/${hover.cameraId}.jpg`, { at: Math.round(hover.ts) })}
            alt=""
            onError={(event) => { (event.currentTarget as HTMLImageElement).style.visibility = 'hidden'; }}
          />
          <span>{clockTime(hover.ts)}</span>
        </div>
      ) : null}
    </div>
  );
}
