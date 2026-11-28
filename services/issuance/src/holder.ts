// What the holder reaches with their private link: their own certificate, as page data or as a PDF.
import { eq } from 'drizzle-orm';
import QRCode from 'qrcode';
import { CERT_NUMBER_RE, type CertificatePublicView } from '@diva/contracts';
import { HttpError, type Db } from '@diva/platform';
import { certificates, type CertificateRow } from './db/schema';
import { isDownloadToken, pdfLink, verifyLink } from './domain/download';

export const DEFAULT_ISSUER_NAME = 'DIVA Skills Programme (sample issuer)';

/**
 * No login: the token is the permission. An unknown number, a malformed one and a wrong or missing token all
 * give the same 404, so walking certificate numbers reveals nothing.
 */
export async function certificateForHolder(db: Db, number: string, token: unknown): Promise<CertificateRow> {
  const [row] = CERT_NUMBER_RE.test(number)
    ? await db.select().from(certificates).where(eq(certificates.certificateNumber, number))
    : [];
  if (!row || !isDownloadToken(row.downloadToken, token)) throw new HttpError(404, 'NOT_FOUND', 'No such certificate');
  return row;
}

/** Cancelled and replaced certificates are answered too: the page must say they are no longer valid. */
export async function publicView(
  row: CertificateRow,
  options: { webUrl: string; issuerName: string },
): Promise<CertificatePublicView> {
  const verifyUrl = verifyLink(options.webUrl, row.certificateNumber);
  return {
    certificateNumber: row.certificateNumber,
    holderName: row.holderName,
    courseName: row.courseName,
    issuerName: options.issuerName,
    issuedAt: row.issuedAt.toISOString(),
    status: row.status,
    ...(row.replacedByNumber ? { replacedBy: row.replacedByNumber } : {}),
    verifyUrl,
    pdfUrl: pdfLink(options.webUrl, row.certificateNumber, row.downloadToken),
    qrDataUrl: await QRCode.toDataURL(verifyUrl, { margin: 1, width: 360 }),
  };
}
