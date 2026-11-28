import type { Role } from '@diva/contracts';
import type { ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { HomePage } from './pages/HomePage';
import { LoginPage } from './pages/LoginPage';
import { NotFoundPage, RolePlaceholder } from './pages/Placeholders';
import { VerifyPage } from './pages/VerifyPage';
import { ROLE_HOME } from './roles';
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
  return session ? <Navigate to={ROLE_HOME[session.user.role].path} replace /> : <HomePage />;
}

export function App() {
  return (
    <Routes>
      <Route path="/" element={<Start />} />
      <Route path="/login" element={<LoginPage />} />
      {/* Public: no sign-in and no identity call, so it works with only verification running. */}
      <Route path="/verify/:number?" element={<VerifyPage />} />
      {Object.entries(ROLE_HOME).map(([role, home]) => (
        <Route
          key={role}
          path={home.path}
          element={
            <ForRole role={role as Role}>
              <RolePlaceholder title={home.title} />
            </ForRole>
          }
        />
      ))}
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
