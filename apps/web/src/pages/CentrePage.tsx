import type { BatchView, Course, RowError } from '@diva/contracts';
import { useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, ApiError } from '../api';
import { eligibleCount } from '../batchText';
import { DataTable } from '../components/DataTable';
import { Loaded, messageOf } from '../components/Loaded';
import { Page } from '../components/Page';
import { StatusText } from '../components/StatusText';
import { formatMoment } from '../format';
import { useRequest } from '../useRequest';

function Upload({ courses }: { courses: Course[] }) {
  const navigate = useNavigate();
  const [courseId, setCourseId] = useState(courses[0]?.courseId ?? '');
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ message: string; rows: RowError[] }>();
  const inFlight = useRef(false);
  const rules = courses.find((c) => c.courseId === courseId)?.currentRuleVersion;

  async function upload(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    if (!file) return setFailure({ message: 'Choose a CSV file first.', rows: [] });
    inFlight.current = true;
    setBusy(true);
    setFailure(undefined);
    try {
      const batch = await api.uploadBatch(courseId, file);
      navigate(`/batches/${encodeURIComponent(batch.batchId)}`);
    } catch (cause) {
      const rows = cause instanceof ApiError && Array.isArray(cause.details) ? (cause.details as RowError[]) : [];
      setFailure({ message: messageOf(cause), rows });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  if (courses.length === 0) return <p>No courses are set up yet, so nothing can be uploaded.</p>;

  return (
    <>
      <form className="card" onSubmit={upload} noValidate>
        <label htmlFor="course">Course</label>
        <select id="course" value={courseId} onChange={(e) => setCourseId(e.target.value)}>
          {courses.map((course) => (
            <option key={course.courseId} value={course.courseId}>
              {course.name}
            </option>
          ))}
        </select>
        {rules && (
          <p className="hint">
            Rule version {rules.version}: attendance at least {rules.minAttendancePct}%, marks at least {rules.minMarks}.
          </p>
        )}
        <label htmlFor="sheet">Candidate sheet (CSV)</label>
        <input
          id="sheet"
          type="file"
          accept=".csv,text/csv"
          aria-describedby="sheet-columns"
          onChange={(e) => {
            setFile(e.target.files?.[0]);
            setFailure(undefined);
          }}
        />
        <p id="sheet-columns" className="hint">
          Header row: <code>candidate_id,<wbr />full_name,<wbr />phone,<wbr />attendance_pct,<wbr />marks</code>
        </p>
        <button type="submit" className="button button-primary" aria-busy={busy}>
          {busy ? 'Checking the sheet…' : 'Upload and check sheet'}
        </button>
      </form>
      {failure && (
        <div className="failure" role="alert">
          <p className="form-error">{failure.rows.length > 0 ? 'Nothing was saved. Fix these rows and upload the sheet again.' : failure.message}</p>
          {failure.rows.length > 0 && (
            <>
              <DataTable
                caption={`${failure.rows.length} ${failure.rows.length === 1 ? 'error' : 'errors'} in the sheet`}
                rows={failure.rows}
                rowKey={(e) => `${e.row}-${e.field}-${e.message}`}
                columns={[
                  { header: 'Row', cell: (e) => e.row },
                  { header: 'Field', cell: (e) => <code>{e.field}</code> },
                  { header: 'Problem', cell: (e) => e.message },
                ]}
              />
            </>
          )}
        </div>
      )}
    </>
  );
}

export function CentrePage() {
  const courses = useRequest('courses', () => api.courses());
  const batches = useRequest('batches', () => api.batches());
  const courseName = (id: string) => courses.data?.find((c) => c.courseId === id)?.name ?? id;

  return (
    <Page title="My batches" intro={<p className="lead">Upload a candidate sheet. Eligibility is checked as soon as it arrives.</p>}>
      <h2>Upload a batch</h2>
      <Loaded request={courses} what="courses">
        {(list) => <Upload courses={list} />}
      </Loaded>

      <h2>Uploaded batches</h2>
      <Loaded request={batches} what="your batches">
        {(list: BatchView[]) =>
          list.length === 0 ? (
            <p>No batches yet. A sheet that passes the checks appears here.</p>
          ) : (
            <DataTable
              caption="Newest first"
              rows={list}
              rowKey={(b) => b.batchId}
              columns={[
                {
                  header: 'Course',
                  cell: (b) => <Link to={`/batches/${encodeURIComponent(b.batchId)}`}>{courseName(b.courseId)}</Link>,
                },
                {
                  header: 'Status',
                  cell: (b) => (
                    <>
                      <StatusText status={b.status} />
                      {(b.status === 'RETURNED' || b.status === 'REJECTED') && b.lastReason && <p>Reason: {b.lastReason}</p>}
                    </>
                  ),
                },
                { header: 'Eligible', cell: (b) => eligibleCount(b) },
                { header: 'Updated', cell: (b) => formatMoment(b.updatedAt) },
              ]}
            />
          )
        }
      </Loaded>
    </Page>
  );
}
