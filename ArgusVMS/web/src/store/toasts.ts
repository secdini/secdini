import { create } from 'zustand';

export interface Toast {
  id: number;
  title: string;
  body?: string;
  kind: 'info' | 'error' | 'alarm';
}

interface ToastState {
  toasts: Toast[];
  push: (toast: Omit<Toast, 'id'>) => void;
  dismiss: (id: number) => void;
}

let nextId = 1;

export const useToasts = create<ToastState>((set) => ({
  toasts: [],
  push: (toast) => {
    const id = nextId++;
    set((current) => ({ toasts: [...current.toasts, { ...toast, id }].slice(-5) }));
    // Alarms stay until dismissed; everything else clears itself.
    if (toast.kind !== 'alarm') {
      window.setTimeout(() => {
        set((current) => ({ toasts: current.toasts.filter((entry) => entry.id !== id) }));
      }, 6000);
    }
  },
  dismiss: (id) => set((current) => ({ toasts: current.toasts.filter((entry) => entry.id !== id) })),
}));
