// The signed-in user. sessionStorage is per tab, so two officers can be signed in side by side.
import { useSyncExternalStore } from 'react';
import type { LoginResult } from './api/client';

export type SessionState = { session?: LoginResult; expired: boolean };

export function createSessionStore(storage: () => Storage, key: string) {
  const listeners = new Set<() => void>();

  const load = (): LoginResult | undefined => {
    try {
      const saved = JSON.parse(storage().getItem(key) ?? 'null') as LoginResult | null;
      return saved?.token && saved.user?.role ? saved : undefined;
    } catch {
      return undefined; // storage blocked or the value is damaged: start signed out
    }
  };

  let state: SessionState = { session: load(), expired: false };

  const set = (next: SessionState) => {
    state = next;
    try {
      if (next.session) storage().setItem(key, JSON.stringify(next.session));
      else storage().removeItem(key);
    } catch {
      // storage blocked: the session lasts until the page reloads
    }
    listeners.forEach((listener) => listener());
  };

  return {
    get: () => state,
    signIn: (session: LoginResult) => set({ session, expired: false }),
    signOut: () => set({ expired: false }),
    expire: () => set({ expired: true }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export const fixturesOn = import.meta.env.VITE_FIXTURES === '1';

// A separate key per mode, so a sample session is never sent to a real service.
export const sessionStore = createSessionStore(() => window.sessionStorage, fixturesOn ? 'diva.session.sample' : 'diva.session');

export const useSession = () => useSyncExternalStore(sessionStore.subscribe, sessionStore.get, sessionStore.get);
