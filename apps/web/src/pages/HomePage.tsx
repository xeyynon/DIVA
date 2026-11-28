import { CertificateArt } from '../components/Art';
import { NumberForm } from '../components/NumberForm';
import { Page } from '../components/Page';
import { SignInPanel } from '../components/SignInPanel';

/** The front page: check a certificate first, staff sign-in below. */
export function HomePage() {
  return (
    <Page
      title="Check a skills certificate in seconds"
      art={<CertificateArt />}
      intro={
        <>
          <p className="lead">
            Enter the certificate number, or scan the QR code on the certificate with your phone camera. No sign-in needed.
          </p>
          <NumberForm label="Certificate number" primary />
        </>
      }
    >
      <h2 id="staff">Staff sign in</h2>
      <p>For training centres, district officers and the state office.</p>
      <SignInPanel secondary />
    </Page>
  );
}
