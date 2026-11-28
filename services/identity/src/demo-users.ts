// Sample accounts for the demo. All of them are fictional and share one published password.
import type { Role } from '@diva/contracts';

export const DEMO_PASSWORD = 'test-demo';

export type DemoUser = {
  username: string;
  name: string;
  role: Role;
  district?: string;
  centreId?: string;
};

export const DEMO_USERS: DemoUser[] = [
  { username: 'centre.north', name: 'Sample Centre North', role: 'CENTRE', district: 'North', centreId: 'C-NORTH-01' },
  { username: 'officer.north.1', name: 'Sample Officer North 1', role: 'DISTRICT_OFFICER', district: 'North' },
  { username: 'officer.north.2', name: 'Sample Officer North 2', role: 'DISTRICT_OFFICER', district: 'North' },
  { username: 'officer.north.3', name: 'Sample Officer North 3', role: 'DISTRICT_OFFICER', district: 'North' },
  { username: 'officer.south.1', name: 'Sample Officer South 1', role: 'DISTRICT_OFFICER', district: 'South' },
  { username: 'state.1', name: 'Sample State Officer 1', role: 'STATE_OFFICER' },
];
