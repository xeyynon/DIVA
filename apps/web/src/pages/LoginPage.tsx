import { Navigate } from 'react-router-dom';
import { Page } from '../components/Page';
import { SignInPanel } from '../components/SignInPanel';
import { LANDING } from '../roles';
import { useSession } from '../session';

export function LoginPage() {
  const { session } = useSession();
  if (session) return <Navigate to={LANDING} replace />;
  return (
    <Page title="Sign in" intro={<p className="lead">For training centres, district officers and the state office.</p>}>
      <SignInPanel />
    </Page>
  );
}
