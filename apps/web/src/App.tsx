import type { Role } from '@diva/contracts';
import type { ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { BatchPage } from './pages/BatchPage';
import { CertificatePage } from './pages/CertificatePage';
import { CentrePage } from './pages/CentrePage';
import { DashboardPage } from './pages/DashboardPage';
import { HomePage } from './pages/HomePage';
import { LoginPage } from './pages/LoginPage';
import { NotFoundPage, RolePlaceholder } from './pages/Placeholders';
import { QueuePage } from './pages/QueuePage';
import { VerifyPage } from './pages/VerifyPage';
import { LANDING, ROLE_HOME } from './roles';
import { useSession } from './session';

/** Convenience only: the services enforce who may see and do what. */
function ForRole({ role, children }: { role: Role; children: ReactNode }) {
  const { session } = useSession();
  if (!session) return <Navigate to="/login" replace />;
  if (session.user.role !== role) return <Navigate to={ROLE_HOME[session.user.role].path} replace />;
  return children;
}

function Start() {
  const { session } = useSession();
  return session ? <Navigate to={LANDING} replace /> : <HomePage />;
}

export function App() {
  return (
    <Routes>
      <Route path="/" element={<Start />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path={LANDING} element={<DashboardPage />} />
      {/* Public: no sign-in and no identity call, so it works with only verification running. */}
      <Route path="/verify/:number?" element={<VerifyPage />} />
      <Route
        path={ROLE_HOME.CENTRE.path}
        element={
          <ForRole role="CENTRE">
            <CentrePage />
          </ForRole>
        }
      />
      <Route
        path={ROLE_HOME.DISTRICT_OFFICER.path}
        element={
          <ForRole role="DISTRICT_OFFICER">
            <QueuePage key="district" title={ROLE_HOME.DISTRICT_OFFICER.title} />
          </ForRole>
        }
      />
      <Route
        path={ROLE_HOME.STATE_OFFICER.path}
        element={
          <ForRole role="STATE_OFFICER">
            <QueuePage key="state" title={ROLE_HOME.STATE_OFFICER.title} state />
          </ForRole>
        }
      />
      <Route
        path={ROLE_HOME.QUALITY_REVIEWER.path}
        element={
          <ForRole role="QUALITY_REVIEWER">
            <RolePlaceholder title={ROLE_HOME.QUALITY_REVIEWER.title} />
          </ForRole>
        }
      />
      <Route path="/batches/:batchId" element={<BatchPage />} />
      {/* The holder's page: opened from their message, no sign-in. */}
      <Route path="/certificate/:number" element={<CertificatePage />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
