// HTTP contract between services, the web app and partners. Only the lead edits this file.
// Every service: GET /health -> { status: 'ok', service, db: 'ok'|'down', redis: 'ok'|'down' }.
// Errors everywhere: { error: { code: ErrorCode, message, details? } }.
import { z } from 'zod';

export const ROLES = ['CENTRE', 'DISTRICT_OFFICER', 'STATE_OFFICER', 'QUALITY_REVIEWER'] as const;
export type Role = (typeof ROLES)[number];

/** JWT (HS256, secret JWT_SECRET) issued by identity, checked by every service. */
export type JwtClaims = {
  sub: string; // user id
  name: string;
  role: Role;
  district?: string; // officers and centres
  centreId?: string; // centres only
};

export type ErrorCode =
  | 'VALIDATION_FAILED' // 422, details: RowError[] for uploads
  | 'UNAUTHENTICATED' // 401
  | 'FORBIDDEN' // 403: wrong role, wrong district, not your workflow step, ended delegation
  | 'NOT_FOUND' // 404
  | 'CONFLICT' // 409: already decided, already voted, wrong state
  | 'RATE_LIMITED' // 429, with Retry-After header
  | 'TOO_MANY_ITEMS' // 413: more than LIMITS.partnerBulkMax numbers
  | 'UNAVAILABLE'; // 503

export type RowError = { row: number; field: string; message: string }; // row = 1-based sheet row, header = row 1

// ---------- identity :4000 ----------
// POST /auth/login  { username, password } -> { token, user: JwtClaims }
export const LoginBody = z.object({ username: z.string(), password: z.string() });

// ---------- batch :4001 ----------
// GET  /courses                                  -> Course[]
// POST /courses/:courseId/rules   STATE_OFFICER   RuleSet -> RuleVersion (new version; old decisions keep theirs)
// POST /batches                   CENTRE          multipart: file (CSV), courseId
//        -> 201 BatchView  | 422 { error: { code: 'VALIDATION_FAILED', details: RowError[] } } (nothing saved)
// GET  /batches | /batches/:batchId               -> BatchView[] | BatchView; any signed-in role, always limited to what
//        the caller may see: a centre its own batches (drafts included); a district officer its own district's submitted
//        batches; the state office every submitted batch, whatever its status now (so approved ones stay findable)
// POST /batches/:batchId/submit   CENTRE          -> BatchView (status SUBMITTED; emits BatchSubmitted)
// CSV columns (header row, exact names): candidate_id,full_name,phone,attendance_pct,marks
export type Course = { courseId: string; name: string; currentRuleVersion: RuleVersion };
export type RuleVersion = { ruleVersionId: string; version: number; minAttendancePct: number; minMarks: number; createdAt: string };
export type BatchStatus = 'DRAFT' | 'SUBMITTED' | 'RETURNED' | 'REJECTED' | 'DISTRICT_APPROVED' | 'STATE_APPROVED';
export type BatchView = {
  batchId: string;
  centreId: string;
  district: string;
  courseId: string;
  ruleVersion: number;
  status: BatchStatus;
  candidates: { candidateId: string; fullName: string; eligible: boolean; reasons: string[] }[];
  lastReason?: string; // reason of the latest return/reject
  updatedAt: string;
  /** IV-B3: the aggregate_version of the latest BatchSubmitted (absent while DRAFT). The web app sends it with a decision. */
  submissionVersion?: number;
};

// ---------- workflow :4002 ----------
// GET  /queue                     DISTRICT_OFFICER | STATE_OFFICER -> QueueItem[] (own district / own stage only)
// POST /batches/:batchId/decision DISTRICT_OFFICER | STATE_OFFICER  DecisionBody -> WorkflowView
//        409 if the officer already voted or the batch is no longer at that stage
//        409 (IV-B3) if submissionVersion is sent and is not the batch's current submission: the officer saw an older one
// GET  /batches/:batchId/history                                    -> AuditEntry[]
// POST /delegations               DISTRICT_OFFICER { toOfficerId, validTo }  (P1)
export const DecisionBody = z.object({
  action: z.enum(['approve', 'reject', 'return']),
  reason: z.string().min(3).optional(), // required for reject and return
  submissionVersion: z.number().int().positive().optional(), // IV-B3: the submission the officer was looking at
});
export type QueueItem = { batchId: string; district: string; courseName: string; candidates: number; eligible: number; stage: 'DISTRICT' | 'QUALITY' | 'STATE'; votes: number; submittedAt: string; submissionVersion?: number };
export type WorkflowView = { batchId: string; status: BatchStatus; votes: { officerId: string; at: string }[] };
export type AuditEntry = { at: string; actorId: string; action: string; stage: string; reason?: string; ruleVersion?: number };

// ---------- issuance :4003 ----------
// GET  /certificates?batchId=     signed in -> CertificateView[]; scoped to the caller: CENTRE only its own centreId's
//        batches, DISTRICT_OFFICER only its own district's, STATE_OFFICER and QUALITY_REVIEWER all; otherwise 403
// GET  /certificates/withheld?batchId=   STATE_OFFICER and QUALITY_REVIEWER only (403 for every other role: rows name
//        another person, RV-B1) -> WithheldView[] (BW-B4, IV-F1): eligible candidates of an approved
//        batch who got NO certificate because their candidateId already holds a VALID one for the course, recorded at
//        issue time in the same transaction, with the existing certificate's number and holder name
export type WithheldView = {
  batchId: string;
  candidateId: string;
  fullName: string; // the name on the sheet of THIS batch
  existingCertificateNumber: string;
  existingHolderName: string; // differs from fullName when two people share an id: the case the state office must see
  recordedAt: string;
};
// GET  /certificates/:number/pdf?t=<downloadToken>   no login, but 404 unless t matches that certificate's token.
//        The token is random (>= 128 bits), created at issue time, compared in constant time, and sent only inside the
//        candidate's WhatsApp/SMS link, so walking certificate numbers yields nothing. The PDF carries a QR to the verify page.
//        QR target:           `${PUBLIC_WEB_URL}/verify/<number>`      (env PUBLIC_WEB_URL, default http://localhost:5173)
// GET  /certificates/:number/view?t=<downloadToken>  no login, same token rule and 404 as the PDF -> CertificatePublicView.
//        This feeds the candidate's own certificate page in the web app (download, add to LinkedIn, share).
//        Link in the WhatsApp/SMS message (changed 11:45): `${PUBLIC_WEB_URL}/certificate/<number>?t=<token>`
//        The web app calls it through the proxy: /api/issuance/certificates/<number>/view?t=<token>
// POST /certificates/:certificateId/resend   STATE_OFFICER  -> CertificateView (delivery back to PENDING and re-queued).
//        Only for a VALID certificate whose delivery is FAILED; anything else -> 409. Recorded with who asked and when.
// POST /certificates/:certificateId/cancel   STATE_OFFICER { reason }            -> CertificateView
// POST /certificates/:certificateId/replace  STATE_OFFICER { fullName?, reason } -> CertificateView (the new one)
// GET  /.well-known/jwks.json     public: the Ed25519 public key (verification also gets it via env, so it never depends on issuance being up)
export type CertificateStatus = 'VALID' | 'CANCELLED' | 'REPLACED';
export type CertificateView = {
  certificateId: string;
  certificateNumber: string;
  candidateId: string;
  holderName: string;
  courseName: string;
  batchId: string;
  status: CertificateStatus;
  delivery: 'PENDING' | 'DELIVERED_WHATSAPP' | 'DELIVERED_SMS' | 'FAILED';
  issuedAt: string;
  replacedBy?: string;
  /** Only in answers to a STATE_OFFICER: the candidate's page link, token included, so the office can re-send or show it. */
  candidateUrl?: string;
};
/** What the holder sees on their own page. Full name is allowed here because the private token proves it is their link. */
export type CertificatePublicView = {
  certificateNumber: string;
  holderName: string;
  courseName: string;
  issuerName: string; // env ISSUER_NAME, default 'DIVA Skills Programme (sample issuer)'
  issuedAt: string;
  status: CertificateStatus;
  replacedBy?: string;
  verifyUrl: string; // `${PUBLIC_WEB_URL}/verify/<number>`
  pdfUrl: string; // `${PUBLIC_WEB_URL}/api/issuance/certificates/<number>/pdf?t=<token>`
  qrDataUrl: string; // PNG data URL of a QR code that encodes verifyUrl
};

// ---------- verification :4004 (must keep working when every other service is down) ----------
// GET  /verify/:number            public, no login              -> VerifyResult
// POST /partner/verify            x-api-key  { numbers: string[] } (<= 1000)  -> { results: VerifyResult[] } (one per number, same order)
//        429 + Retry-After per API key (token bucket in Redis); other keys unaffected
// Partner webhooks (cancel/replace of a number that partner checked): POST <partner url>
//        headers x-diva-signature, x-diva-timestamp; body PartnerWebhook; retried with backoff until 2xx:
//        300 attempts, delays doubling from 2 s and capped at 5 min (about 24 h in all). Every notice is a row in
//        verification's webhook delivery table (PENDING | DELIVERED | FAILED); a FAILED row is kept and can be re-queued.
export type VerifyResult = {
  certificateNumber: string;
  // INVALID = a record exists but its stored signature does not verify: tell the viewer not to trust it.
  status: CertificateStatus | 'NOT_FOUND' | 'INVALID';
  holderNameMasked?: string; // "R*** K***": no full personal data to strangers
  courseName?: string;
  issuedAt?: string;
  replacedBy?: string;
  checkedAt: string;
};
export const PartnerVerifyBody = z.object({ numbers: z.array(z.string()).min(1) });
export type PartnerWebhook = {
  webhookId: string; // receivers dedupe on this
  type: 'CertificateCancelled' | 'CertificateReplaced';
  certificateNumber: string;
  replacedBy?: string;
  occurredAt: string;
};

// ---------- simulators :4090 (stand-ins that fail on demand) ----------
// POST /whatsapp/send  { to, certificateNumber, link, idempotencyKey } -> 200 { messageId } | 5xx | hangs (timeout)
// POST /sms/send       same body
// POST /control/:provider  { mode: 'ok' | 'fail' | 'timeout' | 'delay' | 'offline', failRate?: number }  provider = whatsapp | sms | partner
// GET  /sent           -> messages received (for tests: proves exactly one successful delivery per certificate)
// POST /partner-hooks/:partnerId   fake partner receiver; GET /partner-hooks/:partnerId lists what arrived
export type SimMode = 'ok' | 'fail' | 'timeout' | 'delay' | 'offline';
