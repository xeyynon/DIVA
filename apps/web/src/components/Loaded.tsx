import type { ReactNode } from 'react';
import type { useRequest } from '../useRequest';

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : 'Unknown error.');

/** Loading, failure with a retry, or the data: a failed request never looks like an empty list. */
export function Loaded<T>({ request, what, children }: { request: ReturnType<typeof useRequest<T>>; what: string; children: (data: T) => ReactNode }) {
  if (request.loading) return <p role="status">Loading {what}…</p>;
  if (request.error !== undefined) {
    return (
      <div className="notice" role="alert">
        <p>
          Couldn't load {what}. {messageOf(request.error)}
        </p>
        <button type="button" className="button" onClick={request.reload}>
          Try again
        </button>
      </div>
    );
  }
  return children(request.data as T);
}
