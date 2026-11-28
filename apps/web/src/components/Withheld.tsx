import type { WithheldView } from '@diva/contracts';
import { Link } from 'react-router-dom';
import { DataTable } from './DataTable';
import { StatusMark } from './StatusMark';

const differ = (a: string, b: string) => a.trim().toLowerCase() !== b.trim().toLowerCase();

/** Eligible candidates the issuance service gave no certificate, because the candidate id already holds one. */
export function Withheld({ rows }: { rows: WithheldView[] }) {
  if (rows.length === 0) return null;
  const title = `${rows.length} eligible ${rows.length === 1 ? 'candidate' : 'candidates'} got no certificate because their candidate id already holds one`;
  return (
    <div className="warning">
      <h3 className="state">
        <StatusMark mark="warn" />
        {title}
      </h3>
      <DataTable
        caption="Compare the names: two people may have been given the same candidate id"
        rows={rows}
        rowKey={(r) => r.candidateId}
        columns={[
          { header: 'Candidate id', cell: (r) => <code>{r.candidateId}</code> },
          { header: 'Name on this sheet', cell: (r) => r.fullName },
          {
            header: 'Existing certificate',
            cell: (r) => (
              <Link to={`/verify/${encodeURIComponent(r.existingCertificateNumber)}`}>
                <code>{r.existingCertificateNumber}</code>
              </Link>
            ),
          },
          {
            header: 'Its holder',
            cell: (r) => (
              <>
                {r.existingHolderName}
                {differ(r.fullName, r.existingHolderName) && (
                  <p>
                    <strong className="status-warn">Different name</strong>
                  </p>
                )}
              </>
            ),
          },
        ]}
      />
    </div>
  );
}
