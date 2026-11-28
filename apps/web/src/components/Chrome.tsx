// The app's frame: a sidebar once signed in (a top bar on a phone), a plain top bar for visitors.
import type { JwtClaims, Role } from '@diva/contracts';
import type { ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { LANDING, ROLE_HOME } from '../roles';
import { sessionStore } from '../session';
import { setTheme, useTheme } from '../theme';
import { Mark } from './Art';

const ROLE_NAME: Record<Role, string> = {
  CENTRE: 'Training centre',
  DISTRICT_OFFICER: 'District officer',
  STATE_OFFICER: 'State office',
  QUALITY_REVIEWER: 'Quality reviewer',
};

export function Icon({ children }: { children: ReactNode }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      {children}
    </svg>
  );
}

const ICONS = {
  dashboard: <path d="M4 4h7v7H4ZM13 4h7v4h-7ZM13 11h7v9h-7ZM4 14h7v6H4Z" />,
  batches: <path d="M4 7h16M4 12h16M4 17h10" />,
  check: <path d="M12 3 4 6v6c0 5 3.4 8 8 9 4.6-1 8-4 8-9V6ZM8.5 12l2.5 2.5L15.5 10" />,
  out: <path d="M10 4H5v16h5M15 8l4 4-4 4M19 12H9" />,
  moon: <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" />,
  sun: <path d="M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8ZM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M19 5l-1.5 1.5M6.5 17.5 5 19" />,
};

function Brand() {
  return (
    <Link to="/" className="app-name">
      <Mark />
      <strong>DIVA</strong> <span>Skills certificates</span>
    </Link>
  );
}

function ThemeSwitch() {
  const theme = useTheme();
  const next = theme === 'dark' ? 'light' : 'dark';
  return (
    <button type="button" className="button theme-switch" onClick={() => setTheme(next)}>
      <Icon>{next === 'dark' ? ICONS.moon : ICONS.sun}</Icon>
      <span>
        {next === 'dark' ? 'Dark' : 'Light'}
        <span className="theme-word"> theme</span>
      </span>
    </button>
  );
}

export function Sidebar({ user }: { user: JwtClaims }) {
  const home = ROLE_HOME[user.role];
  return (
    <header className="sidebar glass">
      <Brand />
      <nav aria-label="Main">
        <NavLink to={LANDING} className="nav-link">
          <Icon>{ICONS.dashboard}</Icon>
          Dashboard
        </NavLink>
        <NavLink to={home.path} className="nav-link">
          <Icon>{ICONS.batches}</Icon>
          {home.title}
        </NavLink>
        <NavLink to="/verify" className="nav-link">
          <Icon>{ICONS.check}</Icon>
          Check a certificate
        </NavLink>
      </nav>
      <div className="sidebar-user">
        <p>
          <strong>{user.name}</strong>
          <span>
            {ROLE_NAME[user.role]}
            {user.district ? `, ${user.district} district` : ''}
          </span>
        </p>
        <div className="sidebar-actions">
          <ThemeSwitch />
          <button type="button" className="button" onClick={sessionStore.signOut}>
            <Icon>{ICONS.out}</Icon>
            Sign out
          </button>
        </div>
      </div>
    </header>
  );
}

export function TopBar() {
  const { pathname } = useLocation();
  return (
    <header className="app-bar glass">
      <Brand />
      <div className="app-user">
        <ThemeSwitch />
        {pathname !== '/login' && (
          <Link to="/login" className="button">
            Sign in
          </Link>
        )}
      </div>
    </header>
  );
}
