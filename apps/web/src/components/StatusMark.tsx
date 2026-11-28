// One shape per kind of state, so states read apart without colour. Always shown beside the word.
export type Mark = 'done' | 'progress' | 'todo' | 'draft' | 'warn' | 'blocked';

export function StatusMark({ mark }: { mark: Mark }) {
  return (
    <svg className={`state-mark state-${mark}`} viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      {mark === 'done' && (
        <>
          <circle cx="12" cy="12" r="11" className="mark-fill" />
          <path d="m7 12.5 3.5 3.5L17 9" className="mark-cut" />
        </>
      )}
      {mark === 'progress' && (
        <>
          <circle cx="12" cy="12" r="10" />
          <path d="M12 6a6 6 0 0 1 0 12Z" className="mark-fill" />
        </>
      )}
      {mark === 'todo' && <circle cx="12" cy="12" r="10" />}
      {mark === 'draft' && <circle cx="12" cy="12" r="10" strokeDasharray="4 3" />}
      {mark === 'warn' && <path d="M12 2.5 22.5 21h-21ZM12 9.5v5M12 17.5v.5" />}
      {mark === 'blocked' && <path d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20ZM5 19 19 5" />}
    </svg>
  );
}
