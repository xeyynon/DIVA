import type { BatchStatus, BatchView, JwtClaims } from '@diva/contracts';
import { Link, Navigate } from 'react-router-dom';
import { api } from '../api';
import type { Api } from '../api/client';
import { approvedThisSubmission, eligibleCount } from '../batchText';
import { BatchProgress } from '../components/BatchProgress';
import { Loaded } from '../components/Loaded';
import { Page } from '../components/Page';
import { StatusText } from '../components/StatusText';
import { formatMoment } from '../format';
import { useSession } from '../session';
import { useRequest } from '../useRequest';
import '../styles/dashboard.css';

/** No `value` means there is no figure to give; the note then says why. */
export type Tile = { label: string; value?: string; note: string };
export type Recent = { batch: BatchView; courseName: string; votes?: number; certificates?: number };
export type DashboardData = { tiles: Tile[]; recent: Recent[] };

type Source = Pick<Api, 'batches' | 'courses' | 'queue' | 'history' | 'certificates'>;

const RECENT = 5;

/** Certificates per batch. A batch whose count could not be fetched is left out, never counted as 0. */
async function certificateCounts(source: Source, batches: BatchView[]) {
  const answers = await Promise.allSettled(batches.map((b) => source.certificates(b.batchId)));
  const counts = new Map<string, number>();
  answers.forEach((answer, i) => {
    if (answer.status === 'fulfilled') counts.set(batches[i]!.batchId, answer.value.length);
  });
  return counts;
}

export async function loadDashboard(source: Source, user: JwtClaims): Promise<DashboardData> {
  const officer = user.role !== 'CENTRE';
  const [batches, courses, queue] = await Promise.all([source.batches(), source.courses(), officer ? source.queue() : []]);
  const newest = [...batches].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, RECENT);
  const having = (...statuses: BatchStatus[]) => batches.filter((b) => statuses.includes(b.status));
  const count = (label: string, n: number, note: string, nothing: string): Tile =>
    batches.length === 0 ? { label, note: nothing } : { label, value: String(n), note };

  // The state office totals every approved batch; everyone else needs only the ones listed below the tiles.
  const approved = having('STATE_APPROVED');
  const wanted = user.role === 'STATE_OFFICER' ? approved : newest.filter((b) => b.status === 'STATE_APPROVED');
  const certificates = await certificateCounts(source, wanted);

  let tiles: Tile[];
  if (user.role === 'CENTRE') {
    const nothing = 'No batches uploaded yet';
    const rows = batches.flatMap((b) => b.candidates);
    tiles = [
      count('Drafts', having('DRAFT').length, 'Uploaded, not submitted', nothing),
      count('With district officers', having('SUBMITTED').length, 'Waiting for two approvals', nothing),
      count('With the state office', having('DISTRICT_APPROVED').length, 'Approved by the district', nothing),
      count('Returned', having('RETURNED').length, 'Can be resubmitted', nothing),
      count('Rejected', having('REJECTED').length, 'Stopped for good', nothing),
      count('Approved', approved.length, 'Approved by the state office', nothing),
      rows.length === 0
        ? { label: 'Candidates eligible', note: nothing }
        : {
            label: 'Candidates eligible',
            value: `${rows.filter((c) => c.eligible).length} of ${rows.length}`,
            note: 'Rows across all your batches',
          },
    ];
  } else if (user.role === 'DISTRICT_OFFICER') {
    // The queue also holds batches this officer has approved and that wait for a colleague.
    const mine = await Promise.all(
      queue.map(async (item) => item.votes > 0 && approvedThisSubmission(await source.history(item.batchId), user.sub, 'DISTRICT')),
    );
    const approvedByMe = mine.filter(Boolean).length;
    const nothing = 'No batches submitted in your district yet';
    tiles = [
      count('Waiting for me', queue.length - approvedByMe, 'Open them from your queue', nothing),
      count('Waiting for a colleague', approvedByMe, 'You approved; one more officer is needed', nothing),
      count(
        'Decided',
        having('DISTRICT_APPROVED', 'STATE_APPROVED', 'RETURNED', 'REJECTED').length,
        'Passed district review, returned or rejected',
        nothing,
      ),
    ];
  } else {
    const nothing = 'No batches submitted yet';
    const complete = approved.every((b) => certificates.has(b.batchId));
    const issued = [...certificates.values()].reduce((sum, n) => sum + n, 0);
    tiles = [
      count('Waiting for me', queue.length, 'Approved by a district', nothing),
      count('Approved', approved.length, 'Final approval given', nothing),
      approved.length === 0
        ? { label: 'Certificates issued', note: 'No batch has state approval yet' }
        : complete
          ? { label: 'Certificates issued', value: String(issued), note: 'Includes any later cancelled or replaced' }
          : { label: 'Certificates issued', note: 'The issuance service did not answer for every batch' },
    ];
  }

  return {
    tiles,
    recent: newest.map((batch) => ({
      batch,
      courseName: courses.find((c) => c.courseId === batch.courseId)?.name ?? batch.courseId,
      votes: queue.find((q) => q.batchId === batch.batchId && q.stage === 'DISTRICT')?.votes,
      certificates: certificates.get(batch.batchId),
    })),
  };
}

export function DashboardView({ data }: { data: DashboardData }) {
  return (
    <>
      <ul className="dashboard-tiles">
        {data.tiles.map((tile) => (
          <li key={tile.label} className="card glass">
            <p>{tile.label}</p>
            <p className="dashboard-value">{tile.value ?? '—'}</p>
            <p className="dashboard-note">{tile.note}</p>
          </li>
        ))}
      </ul>
      <h2>Recent batches</h2>
      {data.recent.length === 0 ? (
        <p>No batches to show yet.</p>
      ) : (
        <ul className="dashboard-recent">
          {data.recent.map(({ batch, courseName, votes, certificates }) => (
            <li key={batch.batchId} className="card">
              <div className="dashboard-recent-head">
                <Link to={`/batches/${encodeURIComponent(batch.batchId)}`}>
                  {courseName}, {batch.district}
                </Link>
                <StatusText status={batch.status} />
              </div>
              <p className="dashboard-note">
                {eligibleCount(batch)} eligible. Updated {formatMoment(batch.updatedAt)}
              </p>
              <BatchProgress
                status={batch.status}
                votes={votes}
                certificates={certificates}
                eligible={batch.candidates.filter((c) => c.eligible).length}
              />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Dashboard({ user }: { user: JwtClaims }) {
  const request = useRequest(`dashboard:${user.sub}`, () => loadDashboard(api, user));
  return (
    <Page title="Dashboard" intro={<p className="lead">Where your batches stand now.</p>}>
      <Loaded request={request} what="your dashboard">
        {(data) => <DashboardView data={data} />}
      </Loaded>
      <button type="button" className="button" onClick={request.reload}>
        Refresh
      </button>
    </Page>
  );
}

export function DashboardPage() {
  const { session } = useSession();
  if (!session) return <Navigate to="/login" replace />;
  if (session.user.role === 'QUALITY_REVIEWER') {
    return (
      <Page title="Dashboard">
        <p>Quality review is not built, so there are no batches for this role.</p>
      </Page>
    );
  }
  return <Dashboard key={session.user.sub} user={session.user} />;
}
