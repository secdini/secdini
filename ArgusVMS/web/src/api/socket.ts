import { getToken } from './client';

type Handler = (type: string, payload: unknown) => void;

const handlers = new Set<Handler>();
let socket: WebSocket | null = null;
let retry = 0;
let reconnectTimer: number | null = null;
let motionCameras: string[] = [];

function url(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${protocol}://${window.location.host}/ws?t=${encodeURIComponent(getToken() ?? '')}`;
}

function open(): void {
  if (socket || !getToken()) return;
  const next = new WebSocket(url());
  socket = next;

  next.onopen = () => {
    retry = 0;
    if (motionCameras.length > 0) {
      next.send(JSON.stringify({ type: 'motion.subscribe', cameraIds: motionCameras }));
    }
  };
  next.onmessage = (message) => {
    try {
      const parsed = JSON.parse(message.data as string) as { type: string; payload: unknown };
      for (const handler of handlers) handler(parsed.type, parsed.payload);
    } catch {
      /* ignore malformed frames */
    }
  };
  next.onclose = () => {
    socket = null;
    scheduleReconnect();
  };
  next.onerror = () => next.close();
}

function scheduleReconnect(): void {
  if (reconnectTimer !== null || !getToken()) return;
  const delay = Math.min(15000, 500 * 2 ** retry);
  retry += 1;
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    open();
  }, delay);
}

export function connectSocket(): void {
  retry = 0;
  open();
}

export function disconnectSocket(): void {
  if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
  reconnectTimer = null;
  socket?.close();
  socket = null;
}

export function onServerMessage(handler: Handler): () => void {
  handlers.add(handler);
  return () => handlers.delete(handler);
}

/** Motion meters are opt-in: only cameras currently on screen are streamed. */
export function subscribeMotion(cameraIds: string[]): void {
  motionCameras = cameraIds;
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'motion.subscribe', cameraIds }));
  }
}
