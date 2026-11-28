import { Link } from 'react-router-dom';
import { api } from '../api';
import { eligibleCount, votesText } from '../batchText';
import { DataTable } from '../components/DataTable';
import { Loaded } from '../components/Loaded';
import { Page } from '../components/Page';
import { formatMoment } from '../format';
import { useRequest } from '../useRequest';

const review = (batchId: string, label: string) => <Link to={`/batches/${encodeURIComponent(batchId)}`}>{label}</Link>;

function Approved() {
  const request = useRequest('approved', async () => {
    const [batches, courses] = await Promise.all([api.batches(), api.courses()]);
    return batches
      .filter((b) => b.status === 'STATE_APPROVED')
      .map((b) => ({ ...b, courseName: courses.find((c) => c.courseId === b.courseId)?.name ?? b.courseId }));
  });
  return (
    <>
      <h2>Approved batches</h2>
      <Loaded request={request} what="approved batches">
        {(list) =>
          list.length === 0 ? (
            <p>No batch has state approval yet.</p>
          ) : (
            <DataTable
              caption="Certificates are listed inside each batch"
              rows={list}
              rowKey={(b) => b.batchId}
              columns={[
                { header: 'Course', cell: (b) => b.courseName },
                { header: 'District', cell: (b) => b.district },
                { header: 'Eligible', cell: (b) => eligibleCount(b) },
                { header: 'Approved', cell: (b) => formatMoment(b.updatedAt) },
                { header: 'Open', cell: (b) => review(b.batchId, 'View certificates') },
              ]}
            />
          )
        }
      </Loaded>
    </>
  );
}

export function QueuePage({ title, state }: { title: string; state?: boolean }) {
  const queue = useRequest('queue', () => api.queue());
  return (
    <Page
      title={title}
      intro={
        <p className="lead">
          {state ? 'Give final approval, then find certificates and cancel them.' : 'Open a batch to approve it, return it or reject it.'}
        </p>
      }
    >
      <Loaded request={queue} what="the queue">
        {(items) =>
          items.length === 0 ? (
            <p>Nothing is waiting for you. Batches appear here when they reach your stage.</p>
          ) : (
            <DataTable
              caption="Oldest first"
              rows={items}
              rowKey={(i) => i.batchId}
              columns={[
                { header: 'Course', cell: (i) => i.courseName },
                { header: 'District', cell: (i) => i.district },
                { header: 'Eligible', cell: (i) => `${i.eligible} of ${i.candidates}` },
                ...(state ? [] : [{ header: 'Votes', cell: (i: (typeof items)[number]) => votesText(i.votes) }]),
                { header: 'Submitted', cell: (i) => formatMoment(i.submittedAt) },
                { header: 'Open', cell: (i) => review(i.batchId, 'Review batch') },
              ]}
            />
          )
        }
      </Loaded>
      <button type="button" className="button" onClick={queue.reload}>
        Refresh queue
      </button>
      {state && <Approved />}
    </Page>
  );
}
