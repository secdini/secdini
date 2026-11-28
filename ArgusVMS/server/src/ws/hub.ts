import type { Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { getRole, getUserRow } from '../domain/users.js';
import { visibleCameraIds } from '../domain/cameras.js';
import { verifyToken } from '../auth/tokens.js';
import { hasPermission, type Permission } from '../auth/permissions.js';
import { bus, type BusMessages } from '../events/bus.js';
import { logger } from '../util/log.js';

const log = logger('ws');

interface Client {
  socket: WebSocket;
  userId: string;
  username: string;
  permissions: string[];
  cameraScope: Set<string> | null;
  alive: boolean;
  /** Motion meters are noisy; a client opts in per camera. */
  motionCameras: Set<string>;
}

/** What a client must hold to be told about each kind of message. */
const REQUIRED: Partial<Record<keyof BusMessages, Permission>> = {
  'camera.state': 'camera.view',
  'camera.changed': 'camera.view',
  'camera.snapshot': 'camera.view',
  'event.new': 'events.view',
  'event.updated': 'events.view',
  'export.updated': 'video.export',
  'motion.level': 'camera.view',
  'object.detected': 'analytics.view',
  'watchlist.hit': 'analytics.view',
  'drone.mission': 'drone.view',
  'drone.telemetry': 'drone.view',
  'storage.pressure': 'system.manage',
};

function cameraIdOf(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const record = payload as Record<string, unknown>;
  if (typeof record.cameraId === 'string') return record.cameraId;
  return null;
}

const clients = new Set<Client>();

export function attachWebSocket(server: Server): void {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') return;

    const claims = verifyToken(url.searchParams.get('t') ?? '');
    const user = claims ? getUserRow(claims.sub) : null;
    const role = user ? getRole(user.role_id) : null;
    if (!claims || !user || user.disabled === 1 || !role) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (socket_) => {
      const client: Client = {
        socket: socket_,
        userId: user.id,
        username: user.username,
        permissions: role.permissions,
        cameraScope: visibleCameraIds(role.tagScope),
        alive: true,
        motionCameras: new Set(),
      };
      register(client);
    });
  });

  const heartbeat = setInterval(() => {
    for (const client of clients) {
      if (!client.alive) {
        client.socket.terminate();
        clients.delete(client);
        continue;
      }
      client.alive = false;
      client.socket.ping();
    }
  }, 30_000);
  heartbeat.unref();

  bus.onAny(({ type, payload }) => broadcast(type, payload));
  log.info('websocket hub listening on /ws');
}

function register(client: Client): void {
  clients.add(client);
  client.socket.on('pong', () => { client.alive = true; });
  client.socket.on('close', () => clients.delete(client));
  client.socket.on('error', () => clients.delete(client));
  client.socket.on('message', (raw) => {
    try {
      const message = JSON.parse(String(raw)) as { type?: string; cameraIds?: string[] };
      if (message.type === 'motion.subscribe' && Array.isArray(message.cameraIds)) {
        client.motionCameras = new Set(message.cameraIds.slice(0, 32));
      }
    } catch {
      /* ignore malformed frames */
    }
  });
  send(client, 'hello', { username: client.username, at: Date.now() });
  log.debug(`${client.username} connected (${clients.size} client(s))`);
}

function send(client: Client, type: string, payload: unknown): void {
  if (client.socket.readyState !== client.socket.OPEN) return;
  client.socket.send(JSON.stringify({ type, payload, at: Date.now() }));
}

function broadcast(type: keyof BusMessages, payload: unknown): void {
  const needed = REQUIRED[type];
  const cameraId = cameraIdOf(payload);

  for (const client of clients) {
    if (needed && !hasPermission(client.permissions, needed)) continue;
    if (cameraId && client.cameraScope && !client.cameraScope.has(cameraId)) continue;
    // Motion meters only go to clients watching that camera right now.
    if (type === 'motion.level' && (!cameraId || !client.motionCameras.has(cameraId))) continue;
    send(client, type, payload);
  }
}

export function connectedClients(): number {
  return clients.size;
}
