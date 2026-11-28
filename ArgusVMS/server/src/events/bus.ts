import { EventEmitter } from 'node:events';
import type { WatchlistHit } from '../domain/analytics.js';
import type { Mission } from '../domain/drones.js';
import type { CameraState, ExportJob, VmsEvent } from '../domain/types.js';

export interface BusMessages {
  'camera.state': { cameraId: string; state: CameraState; error: string };
  'camera.changed': { cameraId: string };
  'camera.snapshot': { cameraId: string; at: number };
  'event.new': VmsEvent;
  'event.updated': VmsEvent;
  'export.updated': ExportJob;
  'motion.level': { cameraId: string; level: number; at: number };
  'object.detected': { cameraId: string; objectId: string; class: string; text: string; at: number };
  'watchlist.hit': WatchlistHit;
  'storage.pressure': { usedBytes: number; quotaBytes: number };
  'drone.mission': Mission;
  'drone.telemetry': {
    droneId: string; state: string; batteryPercent: number; latitude: number;
    longitude: number; altitudeM: number; headingDeg: number; at: number;
  };
}

type Handler<K extends keyof BusMessages> = (payload: BusMessages[K]) => void;

class Bus {
  private readonly emitter = new EventEmitter();

  constructor() {
    // Live view can hold a lot of subscribers; the default cap of 10 is noise.
    this.emitter.setMaxListeners(200);
  }

  emit<K extends keyof BusMessages>(type: K, payload: BusMessages[K]): void {
    this.emitter.emit(type, payload);
    this.emitter.emit('*', { type, payload });
  }

  on<K extends keyof BusMessages>(type: K, handler: Handler<K>): () => void {
    this.emitter.on(type, handler as (payload: unknown) => void);
    return () => this.emitter.off(type, handler as (payload: unknown) => void);
  }

  onAny(handler: (message: { type: keyof BusMessages; payload: unknown }) => void): () => void {
    this.emitter.on('*', handler);
    return () => this.emitter.off('*', handler);
  }
}

export const bus = new Bus();
