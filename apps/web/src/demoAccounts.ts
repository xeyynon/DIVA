// Public sample accounts, seeded by the identity service. Shown on the sign-in screen for judges.
export const DEMO_PASSWORD = 'test-demo';

export const DEMO_ACCOUNTS = [
  { username: 'centre.north', label: 'Training centre, North district' },
  { username: 'officer.north.1', label: 'District officer 1, North' },
  { username: 'officer.north.2', label: 'District officer 2, North' },
  { username: 'state.1', label: 'State office' },
] as const;
