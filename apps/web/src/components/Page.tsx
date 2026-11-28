import { useEffect, useRef, type ReactNode } from 'react';
import { fixturesOn, sessionStore, useSession } from '../session';

/** Shared chrome: sample-data notice, app bar, one <main> with one <h1>. */
export function Page({ title, narrow, children }: { title: string; narrow?: boolean; children: ReactNode }) {
  const { session } = useSession();
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    document.title = `${title} | DIVA`;
    heading.current?.focus(); // after navigation, focus starts at the new heading, not on <body>
  }, [title]);

  return (
    <>
      {fixturesOn && <p className="sample-notice">Sample data (offline fixtures). Nothing here comes from the services.</p>}
      <header className="app-bar">
        <p className="app-name">
          <strong>DIVA</strong> <span>Skills certificates</span>
        </p>
        {session && (
          <div className="app-user">
            <span>{session.user.name}</span>
            <button type="button" className="button" onClick={sessionStore.signOut}>
              Sign out
            </button>
          </div>
        )}
      </header>
      <main className={narrow ? 'page page-narrow' : 'page'}>
        <h1 ref={heading} tabIndex={-1}>
          {title}
        </h1>
        {children}
      </main>
    </>
  );
}
