// HTTP routes of the issuance service (contract: packages/contracts/src/http.ts, "issuance :4003").
import { eq } from 'drizzle-orm';
import type { Request } from 'express';
import { z } from 'zod';
import { CERT_NUMBER_RE } from '@diva/contracts';
import { createApp, HttpError, requireAuth, type Db } from '@diva/platform';
import { cancelCertificate, listCertificates, replaceCertificate } from './certificates';
import { certificates } from './db/schema';
import type { IssuerKey } from './domain/credential';
import { isDownloadToken, verifyLink } from './domain/download';
import { renderCertificatePdf } from './pdf';

const CancelBody = z.object({ reason: z.string().trim().min(3).max(500) });
const ReplaceBody = z.object({ fullName: z.string().trim().min(1).max(200).optional(), reason: z.string().trim().min(3).max(500) });

export type IssuanceAppDeps = {
  db: Db;
  issuer: IssuerKey;
  publicJwk: Record<string, unknown>;
  webUrl: string;
};

function certificateIdOf(req: Request): string {
  const id = z.string().uuid().safeParse(req.params.certificateId);
  if (!id.success) throw new HttpError(404, 'NOT_FOUND', 'No such certificate');
  return id.data;
}

export function createIssuanceApp(deps: IssuanceAppDeps) {
  const { db } = deps;
  const app = createApp('issuance');

  app.get('/.well-known/jwks.json', (_req, res) => {
    res.json({ keys: [deps.publicJwk] });
  });

  app.get('/certificates', requireAuth(), async (req, res) => {
    const batchId = z.string().min(1).parse(req.query.batchId);
    res.json(await listCertificates(db, req.user!, batchId));
  });

  // No login: the token is the permission. A wrong token and an unknown number give the same 404.
  app.get('/certificates/:number/pdf', async (req, res) => {
    const number = String(req.params.number);
    const [row] = CERT_NUMBER_RE.test(number)
      ? await db.select().from(certificates).where(eq(certificates.certificateNumber, number))
      : [];
    if (!row || !isDownloadToken(row.downloadToken, req.query.t)) {
      throw new HttpError(404, 'NOT_FOUND', 'No such certificate');
    }
    const pdf = await renderCertificatePdf({
      certificateNumber: row.certificateNumber,
      holderName: row.holderName,
      courseName: row.courseName,
      issuedAt: row.issuedAt,
      status: row.status,
      replacedBy: row.replacedByNumber,
      verifyUrl: verifyLink(deps.webUrl, row.certificateNumber),
    });
    res.type('application/pdf');
    res.setHeader('content-disposition', `inline; filename="${row.certificateNumber}.pdf"`);
    res.setHeader('cache-control', 'no-store'); // the status can change at any time
    res.setHeader('referrer-policy', 'no-referrer'); // the token is in the URL
    res.send(pdf);
  });

  app.post('/certificates/:certificateId/cancel', requireAuth('STATE_OFFICER'), async (req, res) => {
    const certificateId = certificateIdOf(req);
    const { reason } = CancelBody.parse(req.body);
    res.json(await cancelCertificate(db, { certificateId, reason, by: req.user!.sub, correlationId: req.correlationId }));
  });

  app.post('/certificates/:certificateId/replace', requireAuth('STATE_OFFICER'), async (req, res) => {
    const certificateId = certificateIdOf(req);
    const body = ReplaceBody.parse(req.body);
    res.json(
      await replaceCertificate(db, deps.issuer, { certificateId, ...body, by: req.user!.sub, correlationId: req.correlationId }),
    );
  });

  return app;
}
