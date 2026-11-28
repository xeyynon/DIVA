import type { Role } from '@diva/contracts';

/** Where every role lands after signing in. */
export const LANDING = '/dashboard';

export const ROLE_HOME: Record<Role, { path: string; title: string }> = {
  CENTRE: { path: '/centre', title: 'My batches' },
  DISTRICT_OFFICER: { path: '/district', title: 'District queue' },
  STATE_OFFICER: { path: '/state', title: 'State office queue' },
  QUALITY_REVIEWER: { path: '/quality', title: 'Quality review' },
};
