// The PDF shows the holder's full name and certificate numbers are sequential, so the number alone must not
// open it: each certificate has its own random token. It reaches the holder inside their WhatsApp/SMS link
// (and the state office, which may re-send that link).
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const newDownloadToken = (): string => randomBytes(32).toString('base64url'); // 256 bits

export function isDownloadToken(expected: string, given: unknown): boolean {
  if (typeof given !== 'string' || !expected) return false;
  // Compare digests: equal length, so the comparison takes the same time whatever was sent.
  const digest = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(digest(expected), digest(given));
}

const base = (webUrl: string) => webUrl.replace(/\/$/, '');

/** The link in the message: the holder's own page in the web app. */
export const candidateLink = (webUrl: string, number: string, token: string): string =>
  `${base(webUrl)}/certificate/${number}?t=${token}`;

/** The PDF download (through the web app's proxy to this service). */
export const pdfLink = (webUrl: string, number: string, token: string): string =>
  `${base(webUrl)}/api/issuance/certificates/${number}/pdf?t=${token}`;

/** What the QR code on the PDF opens. */
export const verifyLink = (webUrl: string, number: string): string => `${base(webUrl)}/verify/${number}`;
