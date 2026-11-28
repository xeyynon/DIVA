import { Navigate } from 'react-router-dom';
import { Page } from '../components/Page';
import { SignInPanel } from '../components/SignInPanel';
import { ROLE_HOME } from '../roles';
import { useSession } from '../session';

export function LoginPage() {
  const { session } = useSession();
  if (session) return <Navigate to={ROLE_HOME[session.user.role].path} replace />;
  return (
    <Page title="Sign in">
      <SignInPanel />
    </Page>
  );
}
