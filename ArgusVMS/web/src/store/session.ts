import { create } from 'zustand';
import { api, getToken, setToken } from '../api/client';
import { connectSocket, disconnectSocket } from '../api/socket';
import type { SessionInfo } from '../api/types';

interface SessionState {
  ready: boolean;
  user: SessionInfo['user'] | null;
  permissions: string[];
  restore: () => Promise<void>;
  signIn: (username: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  can: (permission: string) => boolean;
}

export const useSession = create<SessionState>((set, get) => ({
  ready: false,
  user: null,
  permissions: [],

  restore: async () => {
    // No token means nobody is signed in; asking the server would just 401.
    if (!getToken()) {
      set({ user: null, permissions: [], ready: true });
      return;
    }
    try {
      const info = await api.get<SessionInfo>('/api/auth/me');
      set({ user: info.user, permissions: info.permissions, ready: true });
      connectSocket();
    } catch {
      set({ user: null, permissions: [], ready: true });
    }
  },

  signIn: async (username, password) => {
    const result = await api.post<{ token: string; user: SessionInfo['user']; permissions: string[] }>(
      '/api/auth/login',
      { username, password },
    );
    setToken(result.token);
    set({ user: result.user, permissions: result.permissions, ready: true });
    connectSocket();
  },

  signOut: async () => {
    try {
      await api.post('/api/auth/logout');
    } catch {
      /* signing out locally matters more than the round trip */
    }
    disconnectSocket();
    setToken(null);
    set({ user: null, permissions: [] });
  },

  can: (permission) => {
    const { permissions } = get();
    return permissions.includes('*') || permissions.includes(permission);
  },
}));
