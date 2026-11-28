import { describe, expect, it } from 'vitest';
import { createSessionStore } from './session';

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  } as Storage;
}

const session = { token: 't', user: { sub: 'u', name: 'Sample User', role: 'CENTRE' as const } };

describe('session store', () => {
  it('survives a reload and is cleared by sign out', () => {
    const storage = memoryStorage();
    createSessionStore(() => storage, 'k').signIn(session);
    const reloaded = createSessionStore(() => storage, 'k');
    expect(reloaded.get().session).toEqual(session);
    reloaded.signOut();
    expect(createSessionStore(() => storage, 'k').get()).toEqual({ session: undefined, expired: false });
  });

  it('remembers that a session expired', () => {
    const store = createSessionStore(() => memoryStorage(), 'k');
    store.signIn(session);
    store.expire();
    expect(store.get()).toEqual({ expired: true });
  });

  it.each(['not json', '{}', 'null'])('starts signed out when the saved value is %s', (saved) => {
    const store = createSessionStore(() => memoryStorage({ k: saved }), 'k');
    expect(store.get().session).toBeUndefined();
  });

  it('still works when storage is blocked', () => {
    const store = createSessionStore(() => {
      throw new Error('blocked');
    }, 'k');
    store.signIn(session);
    expect(store.get().session).toEqual(session);
  });
});
