import { useEffect, useRef, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { fixturesOn, sessionStore, useSession } from '../session';
import { Mark } from './Art';

type Props = {
  title: string;
  narrow?: boolean;
  /** Text and controls under the heading, inside the heading band. With `art` they form the front-page hero. */
  intro?: ReactNode;
  art?: ReactNode;
  children?: ReactNode;
};

/** Shared chrome: sample-data notice, app bar, one <main> with one <h1>. */
export function Page({ title, narrow, intro, art, children }: Props) {
  const { session } = useSession();
  const { pathname } = useLocation();
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    document.title = `${title} | DIVA`;
    heading.current?.focus(); // after navigation, focus starts at the new heading, not on <body>
  }, [title]);

  const top = (
    <>
      <h1 ref={heading} tabIndex={-1}>
        {title}
      </h1>
      {intro}
    </>
  );

  return (
    <>
      {fixturesOn && <p className="sample-notice">Sample data (offline fixtures). Nothing here comes from the services.</p>}
      <header className="app-bar">
        <Link to="/" className="app-name">
          <Mark />
          <strong>DIVA</strong> <span>Skills certificates</span>
        </Link>
        <div className="app-user">
          {session ? (
            <>
              <span>{session.user.name}</span>
              <button type="button" className="button" onClick={sessionStore.signOut}>
                Sign out
              </button>
            </>
          ) : (
            pathname !== '/login' && (
              <Link to="/login" className="button">
                Sign in
              </Link>
            )
          )}
        </div>
      </header>
      <main>
        {!narrow && (
          <div className={art ? 'hero' : 'hero band'}>
            <div className="hero-inner">
              <div>{top}</div>
              {art}
            </div>
          </div>
        )}
        <div className={narrow ? 'page page-narrow' : 'page'}>
          {narrow && top}
          {children}
        </div>
      </main>
    </>
  );
}
