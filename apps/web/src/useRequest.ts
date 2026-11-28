import { useEffect, useState } from 'react';

/** Loads once per key. While a new key or a reload is pending, no older answer is returned. */
export function useRequest<T>(key: string, load: () => Promise<T>) {
  const [attempt, setAttempt] = useState(0);
  const id = `${attempt}:${key}`;
  const [answer, setAnswer] = useState<{ id: string; data?: T; error?: unknown }>();

  useEffect(() => {
    let live = true;
    load().then(
      (data) => live && setAnswer({ id, data }),
      (error: unknown) => live && setAnswer({ id, error }),
    );
    return () => {
      live = false;
    };
    // `load` is a new function on every render; `id` says when to call it again.
  }, [id]);

  const current = answer?.id === id ? answer : undefined;
  return {
    loading: !current,
    data: current?.data,
    error: current?.error,
    reload: () => setAttempt((n) => n + 1),
  };
}
