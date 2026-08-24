import Hls from 'hls.js';
import { useEffect, useRef, useState } from 'react';
import { getToken, mediaUrl } from '../api/client';
import type { Camera } from '../api/types';
import { clockTime } from '../format';
import { useCatalog } from '../store/catalog';
import { PtzPad } from './PtzPad';

export type TileMode = 'live' | 'playback';

interface Props {
  camera: Camera | undefined;
  mode: TileMode;
  /** Playback only: the absolute instant the tile should be showing. */
  seekTo?: number;
  playing?: boolean;
  rate?: number;
  selected?: boolean;
  canPtz?: boolean;
  onTime?: (absoluteMs: number) => void;
  onSelect?: () => void;
  onRemove?: () => void;
  onBookmark?: (camera: Camera, atMs: number) => void;
  onExpand?: () => void;
}

/** How much recorded video to pull into the player around a seek. */
const PLAYBACK_WINDOW_MS = 20 * 60_000;
/** Reload the playlist when the playhead comes within this of its end. */
const REFRESH_MARGIN_MS = 60_000;

function hlsConfig(): Partial<Hls['config']> {
  const token = getToken();
  return {
    lowLatencyMode: true,
    backBufferLength: 30,
    maxBufferLength: 20,
    liveSyncDurationCount: 2,
    manifestLoadingMaxRetry: 4,
    levelLoadingMaxRetry: 4,
    fragLoadingMaxRetry: 6,
    xhrSetup: (xhr: XMLHttpRequest) => {
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    },
  } as Partial<Hls['config']>;
}

/** Ticks on its own so the wall clock stays live without re-rendering video. */
function LiveClock() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <span>LIVE {clockTime(now)}</span>;
}

export function VideoTile(props: Props) {
  const { camera, mode, seekTo, playing = true, rate = 1 } = props;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const baseTimeRef = useRef<number | null>(null);
  const windowRef = useRef<{ from: number; to: number } | null>(null);
  const [status, setStatus] = useState<string | null>('Connecting…');
  const [error, setError] = useState(false);
  const [showPtz, setShowPtz] = useState(false);
  const motion = useCatalog((state) => (camera ? state.motion[camera.id] : undefined));

  // Attach a player to the element once per camera and mode.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !camera) return undefined;

    setStatus('Connecting…');
    setError(false);
    baseTimeRef.current = null;
    windowRef.current = null;

    if (!Hls.isSupported()) {
      // Safari plays HLS natively; the token rides in the query string there.
      video.src = mode === 'live'
        ? mediaUrl(`/api/media/live/${camera.id}/index.m3u8`)
        : mediaUrl(`/api/media/playback/${camera.id}/index.m3u8`, {
          from: seekTo ?? Date.now() - 60_000,
          to: (seekTo ?? Date.now()) + PLAYBACK_WINDOW_MS,
        });
      setStatus(null);
      return () => { video.removeAttribute('src'); video.load(); };
    }

    const hls = new Hls(hlsConfig());
    hlsRef.current = hls;
    hls.attachMedia(video);

    hls.on(Hls.Events.LEVEL_LOADED, (_event, data) => {
      const first = data.details.fragments[0];
      if (first?.programDateTime) baseTimeRef.current = first.programDateTime;
      setStatus(null);
    });

    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (!data.fatal) return;
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
        setStatus(mode === 'live' ? 'Waiting for stream…' : 'No recorded video here');
        setError(mode !== 'live');
        if (mode === 'live') window.setTimeout(() => hls.startLoad(), 2000);
      } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
        hls.recoverMediaError();
      } else {
        setStatus('Stream error');
        setError(true);
      }
    });

    if (mode === 'live') {
      hls.loadSource(mediaUrl(`/api/media/live/${camera.id}/index.m3u8`));
    }

    return () => {
      hls.destroy();
      hlsRef.current = null;
    };
  }, [camera?.id, mode]);

  // Playback: (re)load a window whenever the playhead leaves the loaded one.
  useEffect(() => {
    const hls = hlsRef.current;
    const video = videoRef.current;
    if (mode !== 'playback' || !hls || !video || !camera || seekTo === undefined) return;

    const loaded = windowRef.current;
    const insideWindow = loaded
      && seekTo >= loaded.from
      && seekTo <= loaded.to - REFRESH_MARGIN_MS;

    if (insideWindow && baseTimeRef.current !== null) {
      const target = (seekTo - baseTimeRef.current) / 1000;
      if (Number.isFinite(target) && Math.abs(video.currentTime - target) > 1.2) {
        video.currentTime = Math.max(0, target);
      }
      return;
    }

    const from = seekTo;
    const to = seekTo + PLAYBACK_WINDOW_MS;
    windowRef.current = { from, to };
    baseTimeRef.current = null;
    setStatus('Loading…');
    hls.loadSource(mediaUrl(`/api/media/playback/${camera.id}/index.m3u8`, { from, to }));

    const onLevel = (_event: unknown, data: { details: { fragments: Array<{ programDateTime?: number | null }> } }) => {
      const first = data.details.fragments[0];
      if (!first?.programDateTime) return;
      baseTimeRef.current = first.programDateTime;
      video.currentTime = Math.max(0, (from - first.programDateTime) / 1000);
      hls.off(Hls.Events.LEVEL_LOADED, onLevel as never);
    };
    hls.on(Hls.Events.LEVEL_LOADED, onLevel as never);
  }, [mode, seekTo, camera?.id]);

  // Transport controls.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.playbackRate = rate;
    if (playing) void video.play().catch(() => undefined);
    else video.pause();
  }, [playing, rate, status]);

  // Report the absolute instant on screen so the timeline can follow it.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !props.onTime) return undefined;
    const handler = () => {
      const base = baseTimeRef.current;
      if (base === null) return;
      props.onTime?.(base + video.currentTime * 1000);
    };
    video.addEventListener('timeupdate', handler);
    return () => video.removeEventListener('timeupdate', handler);
  }, [props.onTime]);

  if (!camera) {
    return (
      <div className="cell">
        <div className="cell-empty">
          <span>Drop a camera here</span>
        </div>
      </div>
    );
  }

  const recording = camera.recordingMode !== 'off' && camera.state === 'streaming';
  const motionActive = motion !== undefined && Date.now() - motion.at < 4000 && motion.level > 0.01;

  return (
    <div
      className={`cell${props.selected ? ' selected' : ''}`}
      onClick={props.onSelect}
      onDoubleClick={props.onExpand}
    >
      <video ref={videoRef} muted playsInline autoPlay={mode === 'live'} />

      {status ? <div className={`cell-status${error ? ' error' : ''}`}>{status}</div> : null}

      <div className="cell-overlay">
        <div className="cell-bar">
          <span className={`state-dot ${camera.state}`} />
          <span className="title">{camera.name}</span>
          {recording ? <span className="rec-badge"><i className="dot" />REC</span> : null}
          {motionActive ? <span className="motion-flag">MOTION</span> : null}

          <div className="cell-actions">
            {camera.ptzKind !== 'none' && props.canPtz ? (
              <button
                type="button"
                className={`btn sm icon${showPtz ? ' active' : ''}`}
                title="PTZ controls"
                onClick={(event) => { event.stopPropagation(); setShowPtz((value) => !value); }}
              >
                ⊕
              </button>
            ) : null}
            {props.onBookmark ? (
              <button
                type="button"
                className="btn sm icon"
                title="Bookmark this moment"
                onClick={(event) => {
                  event.stopPropagation();
                  const base = baseTimeRef.current;
                  const video = videoRef.current;
                  const at = mode === 'playback' && base !== null && video
                    ? base + video.currentTime * 1000
                    : Date.now();
                  props.onBookmark?.(camera, at);
                }}
              >
                ⚑
              </button>
            ) : null}
            <button
              type="button"
              className="btn sm icon"
              title="Full screen"
              onClick={(event) => {
                event.stopPropagation();
                void videoRef.current?.parentElement?.requestFullscreen?.().catch(() => undefined);
              }}
            >
              ⛶
            </button>
            {props.onRemove ? (
              <button
                type="button"
                className="btn sm icon"
                title="Clear this cell"
                onClick={(event) => { event.stopPropagation(); props.onRemove?.(); }}
              >
                ✕
              </button>
            ) : null}
          </div>
        </div>

        <div className="cell-bar bottom">
          <span>{camera.location || camera.sourceKind}</span>
          <span className="grow" />
          {motion ? (
            <span className="motion-meter" title={`Motion ${(motion.level * 100).toFixed(1)}%`}>
              <i style={{ width: `${Math.min(100, motion.level * 900)}%` }} />
            </span>
          ) : null}
          {mode === 'live' ? <LiveClock /> : <span>PLAYBACK</span>}
        </div>
      </div>

      {showPtz && props.canPtz ? (
        <div className="cell-overlay" style={{ pointerEvents: 'none' }}>
          <PtzPad camera={camera} onClose={() => setShowPtz(false)} />
        </div>
      ) : null}
    </div>
  );
}
