import { create } from 'zustand';
import { api } from '../api/client';
import { onServerMessage } from '../api/socket';
import type { Camera, CameraState, Tag, VmsEvent } from '../api/types';

interface CatalogState {
  cameras: Camera[];
  tags: Tag[];
  loading: boolean;
  error: string | null;
  /** Latest motion level per camera, for the meters on live tiles. */
  motion: Record<string, { level: number; at: number }>;
  recentEvents: VmsEvent[];
  unacknowledged: number;

  load: () => Promise<void>;
  cameraById: (id: string) => Camera | undefined;
  applyState: (cameraId: string, state: CameraState, error: string) => void;
  pushEvent: (event: VmsEvent) => void;
  setUnacknowledged: (count: number) => void;
}

export const useCatalog = create<CatalogState>((set, get) => ({
  cameras: [],
  tags: [],
  loading: false,
  error: null,
  motion: {},
  recentEvents: [],
  unacknowledged: 0,

  load: async () => {
    set({ loading: true, error: null });
    try {
      const [cameras, tags] = await Promise.all([
        api.get<Camera[]>('/api/cameras'),
        api.get<Tag[]>('/api/tags'),
      ]);
      set({ cameras, tags, loading: false });
    } catch (error) {
      set({ loading: false, error: error instanceof Error ? error.message : 'Could not load cameras' });
    }
  },

  cameraById: (id) => get().cameras.find((camera) => camera.id === id),

  applyState: (cameraId, state, error) => set((current) => ({
    cameras: current.cameras.map((camera) => (
      camera.id === cameraId ? { ...camera, state, lastError: error } : camera
    )),
  })),

  pushEvent: (event) => set((current) => ({
    recentEvents: [event, ...current.recentEvents.filter((entry) => entry.id !== event.id)].slice(0, 60),
    unacknowledged: event.ackAt === null ? current.unacknowledged + 1 : current.unacknowledged,
  })),

  setUnacknowledged: (count) => set({ unacknowledged: count }),
}));

/** Wire live server pushes into the catalogue exactly once, at boot. */
export function bindCatalogToSocket(): () => void {
  return onServerMessage((type, payload) => {
    const state = useCatalog.getState();
    if (type === 'camera.state') {
      const message = payload as { cameraId: string; state: CameraState; error: string };
      state.applyState(message.cameraId, message.state, message.error);
    } else if (type === 'camera.changed') {
      void state.load();
    } else if (type === 'motion.level') {
      const message = payload as { cameraId: string; level: number; at: number };
      useCatalog.setState((current) => ({
        motion: { ...current.motion, [message.cameraId]: { level: message.level, at: message.at } },
      }));
    } else if (type === 'event.new') {
      state.pushEvent(payload as VmsEvent);
    } else if (type === 'event.updated') {
      const event = payload as VmsEvent;
      useCatalog.setState((current) => ({
        recentEvents: current.recentEvents.map((entry) => (entry.id === event.id ? event : entry)),
      }));
    }
  });
}
