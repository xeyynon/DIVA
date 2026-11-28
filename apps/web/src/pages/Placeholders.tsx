import { Link } from 'react-router-dom';
import { Page } from '../components/Page';

// Slice 2 replaces the role screens. Until then each says plainly that it does not exist yet.

export function RolePlaceholder({ title }: { title: string }) {
  return (
    <Page title={title}>
      <p>This screen is not built yet.</p>
    </Page>
  );
}

export function NotFoundPage() {
  return (
    <Page title="Page not found" narrow>
      <p>
        There is nothing at this address. <Link to="/">Go to the start page</Link>
      </p>
    </Page>
  );
}
