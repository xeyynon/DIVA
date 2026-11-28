import type { AuditEntry, BatchStatus, BatchView, CertificateView, JwtClaims, QueueItem } from '@diva/contracts';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { DashboardPage, DashboardView, loadDashboard } from './DashboardPage';

// Static rendering has no browser session, so the signed-in user is supplied here.
const signedIn = vi.hoisted(() => ({ user: undefined as JwtClaims | undefined }));
vi.mock('../session', async (original) => ({
  ...(await original<typeof import('../session')>()),
  useSession: () => ({ session: signedIn.user && { token: 'test', user: signedIn.user }, expired: false }),
}));
// The shared page chrome (sidebar, theme) is not under test here, so a bare heading stands in for it.
vi.mock('../components/Page', async () => {
  const { createElement } = await import('react');
  return {
    Page: (props: { title: string; intro?: unknown; children?: unknown }) =>
      createElement('main', null, createElement('h1', null, props.title), props.intro as string, props.children as string),
  };
});

const batch = (batchId: string, status: BatchStatus, minute = 0): BatchView => ({
  batchId,
  centreId: 'C-TEST',
  district: 'North',
  courseId: 'COURSE',
  ruleVersion: 1,
  status,
  candidates: [
    { candidateId: '1', fullName: 'Sample One', eligible: true, reasons: [] },
    { candidateId: '2', fullName: 'Sample Two', eligible: false, reasons: ['marks 1 < 40 (rule v1)'] },
  ],
  updatedAt: `2026-11-28T05:${String(minute).padStart(2, '0')}:00.000Z`,
});

const queued = (batchId: string, votes: number): QueueItem => ({
  batchId,
  district: 'North',
  courseName: 'Sample course',
  candidates: 2,
  eligible: 1,
  stage: 'DISTRICT',
  votes,
  submittedAt: '2026-11-28T05:00:00.000Z',
});

type Fake = { batches?: BatchView[]; queue?: QueueItem[]; history?: AuditEntry[]; certificates?: number | Error };

function source({ batches = [], queue = [], history = [], certificates = 0 }: Fake) {
  return {
    batches: async () => batches,
    courses: async () => [
      {
        courseId: 'COURSE',
        name: 'Sample course',
        currentRuleVersion: { ruleVersionId: 'r', version: 1, minAttendancePct: 75, minMarks: 40, createdAt: '' },
      },
    ],
    queue: async () => queue,
    history: async () => history,
    certificates: async () => {
      if (certificates instanceof Error) throw certificates;
      return Array.from({ length: certificates }, () => ({}) as CertificateView);
    },
  };
}

const centre: JwtClaims = { sub: 'centre', name: 'Centre', role: 'CENTRE', district: 'North', centreId: 'C-TEST' };
const officer: JwtClaims = { sub: 'officer-1', name: 'Officer', role: 'DISTRICT_OFFICER', district: 'North' };
const state: JwtClaims = { sub: 'state', name: 'State', role: 'STATE_OFFICER' };

const values = (data: Awaited<ReturnType<typeof loadDashboard>>) =>
  Object.fromEntries(data.tiles.map((t) => [t.label, t.value]));

describe('dashboard figures', () => {
  it('counts a centre’s batches by status and its eligible candidates', async () => {
    const data = await loadDashboard(
      source({ batches: [batch('a', 'DRAFT'), batch('b', 'SUBMITTED'), batch('c', 'RETURNED')] }),
      centre,
    );
    expect(values(data)).toMatchObject({ Drafts: '1', 'With district officers': '1', Returned: '1', Approved: '0' });
    expect(values(data)['Candidates eligible']).toBe('3 of 6');
  });

  it('gives no figure, and says why, when there is nothing', async () => {
    for (const user of [centre, officer, state]) {
      const data = await loadDashboard(source({}), user);
      expect(data.tiles.every((t) => t.value === undefined && t.note.length > 0)).toBe(true);
    }
  });

  it('does not count a batch the officer already approved as waiting for them', async () => {
    const data = await loadDashboard(
      source({
        batches: [batch('a', 'SUBMITTED'), batch('b', 'SUBMITTED'), batch('c', 'STATE_APPROVED')],
        queue: [queued('a', 1), queued('b', 0)],
        history: [{ at: '', actorId: 'officer-1', action: 'approve', stage: 'DISTRICT' }],
      }),
      officer,
    );
    expect(values(data)).toEqual({ 'Waiting for me': '1', 'Waiting for a colleague': '1', Decided: '1' });
    expect(data.recent.find((r) => r.batch.batchId === 'a')?.votes).toBe(1);
  });

  it('totals the certificates of approved batches for the state office', async () => {
    const batches = [batch('a', 'STATE_APPROVED'), batch('b', 'STATE_APPROVED')];
    const data = await loadDashboard(source({ batches, certificates: 3 }), state);
    expect(values(data)).toMatchObject({ Approved: '2', 'Certificates issued': '6' });
  });

  it('gives no certificate total when issuance does not answer', async () => {
    const data = await loadDashboard(
      source({ batches: [batch('a', 'STATE_APPROVED')], certificates: new Error('down') }),
      state,
    );
    const tile = data.tiles.find((t) => t.label === 'Certificates issued');
    expect(tile?.value).toBeUndefined();
    expect(tile?.note).toContain('did not answer');
    expect(data.recent[0]?.certificates).toBeUndefined();
  });

  it('lists the five most recently updated batches, each with a link and its progress', async () => {
    const batches = [1, 2, 3, 4, 5, 6].map((n) => batch(`b${n}`, 'SUBMITTED', n));
    const data = await loadDashboard(source({ batches }), centre);
    expect(data.recent.map((r) => r.batch.batchId)).toEqual(['b6', 'b5', 'b4', 'b3', 'b2']);
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <DashboardView data={data} />
      </MemoryRouter>,
    );
    expect(html).toContain('href="/batches/b6"');
    expect(html).not.toContain('href="/batches/b1"');
    expect(html.match(/aria-label="Batch progress"/g)).toHaveLength(5);
  });
});

describe('dashboard page', () => {
  const page = () =>
    renderToStaticMarkup(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>,
    );

  it('says it is loading before any figure is shown', () => {
    signedIn.user = centre;
    const html = page();
    expect(html).toContain('Loading your dashboard');
    expect(html).not.toContain('dashboard-value');
  });

  it('shows no figures to a role that has no batches', () => {
    signedIn.user = { sub: 'q', name: 'Q', role: 'QUALITY_REVIEWER' };
    const html = page();
    expect(html).toContain('Quality review is not built');
    expect(html).not.toContain('Loading');
  });

  it('shows nothing to someone signed out', () => {
    signedIn.user = undefined;
    expect(page()).not.toContain('Dashboard');
  });

  it('writes no literal colour in its styles', () => {
    const css = readFileSync(new URL('../styles/dashboard.css', import.meta.url), 'utf8');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}|rgba?[(]|hsla?[(]/i);
  });
});
