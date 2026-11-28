// HTTP routes of the issuance service (contract: packages/contracts/src/http.ts, "issuance :4003").
import type { Request } from 'express';
import { z } from 'zod';
import { createApp, HttpError, requireAuth, type Db } from '@diva/platform';
import {
  cancelCertificate,
  listCertificates,
  listWithheld,
  replaceCertificate,
  resendCertificate,
} from './certificates';
import type { IssuerKey } from './domain/credential';
import { verifyLink } from './domain/download';
import { certificateForHolder, DEFAULT_ISSUER_NAME, publicView } from './holder';
import { renderCertificatePdf } from './pdf';

const CancelBody = z.object({ reason: z.string().trim().min(3).max(500) });
// The upload's rule for names (DEC-008): no line breaks, tabs or other control characters on a certificate.
const HolderName = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, 'must not contain line breaks, tabs or other control characters');
const ReplaceBody = z.object({ fullName: HolderName.optional(), reason: z.string().trim().min(3).max(500) });

export type IssuanceAppDeps = {
  db: Db;
  issuer: IssuerKey;
  publicJwk: Record<string, unknown>;
  webUrl: string;
  issuerName?: string;
};

function certificateIdOf(req: Request): string {
  const id = z.string().uuid().safeParse(req.params.certificateId);
  if (!id.success) throw new HttpError(404, 'NOT_FOUND', 'No such certificate');
  return id.data;
}

export function createIssuanceApp(deps: IssuanceAppDeps) {
  const { db, issuerName = DEFAULT_ISSUER_NAME } = deps;
  const app = createApp('issuance');

  app.get('/.well-known/jwks.json', (_req, res) => {
    res.json({ keys: [deps.publicJwk] });
  });

  app.get('/certificates', requireAuth(), async (req, res) => {
    const batchId = z.string().min(1).parse(req.query.batchId);
    res.setHeader('cache-control', 'no-store'); // the state office's answer carries private links
    res.json(await listCertificates(db, req.user!, batchId, deps.webUrl));
  });

  // Not scoped like the certificate list: each row names a second person (RV-B1), so only these two roles.
  app.get('/certificates/withheld', requireAuth('STATE_OFFICER', 'QUALITY_REVIEWER'), async (req, res) => {
    const batchId = z.string().min(1).parse(req.query.batchId);
    res.setHeader('cache-control', 'no-store');
    res.json(await listWithheld(db, req.user!, batchId));
  });

  app.get('/certificates/:number/view', async (req, res) => {
    const row = await certificateForHolder(db, String(req.params.number), req.query.t);
    res.setHeader('cache-control', 'no-store'); // the status can change at any time
    res.setHeader('referrer-policy', 'no-referrer'); // the token is in the URL
    res.json(await publicView(row, { webUrl: deps.webUrl, issuerName }));
  });

  app.get('/certificates/:number/pdf', async (req, res) => {
    const row = await certificateForHolder(db, String(req.params.number), req.query.t);
    const pdf = await renderCertificatePdf({
      certificateNumber: row.certificateNumber,
      holderName: row.holderName,
      courseName: row.courseName,
      issuerName,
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

  app.post('/certificates/:certificateId/resend', requireAuth('STATE_OFFICER'), async (req, res) => {
    const certificateId = certificateIdOf(req);
    res.json(
      await resendCertificate(db, { certificateId, by: req.user!.sub, correlationId: req.correlationId, webUrl: deps.webUrl }),
    );
  });

  app.post('/certificates/:certificateId/cancel', requireAuth('STATE_OFFICER'), async (req, res) => {
    const certificateId = certificateIdOf(req);
    const { reason } = CancelBody.parse(req.body);
    const by = req.user!.sub;
    res.json(await cancelCertificate(db, { certificateId, reason, by, correlationId: req.correlationId, webUrl: deps.webUrl }));
  });

  app.post('/certificates/:certificateId/replace', requireAuth('STATE_OFFICER'), async (req, res) => {
    const certificateId = certificateIdOf(req);
    const body = ReplaceBody.parse(req.body);
    res.json(
      await replaceCertificate(db, deps.issuer, {
        certificateId,
        ...body,
        by: req.user!.sub,
        correlationId: req.correlationId,
        webUrl: deps.webUrl,
      }),
    );
  });

  return app;
}
