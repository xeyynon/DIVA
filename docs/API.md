# API reference

This page covers the **public** API (anyone, no login), the **partner** API (API key) and the **internal** APIs that the web app uses (signed-in staff). The source of truth is [`packages/contracts/src/http.ts`](../packages/contracts/src/http.ts) and [`packages/contracts/src/config.ts`](../packages/contracts/src/config.ts). If this page and the code disagree, the code is right.

> **Status:** checked against the code on `main` on 28 November 2026. The main path (sign-in, upload, approvals, certificates, public and partner checks, cancel, webhook) was run by hand on the Docker stack that day. The curl lines on this page have not each been run, and the example responses are illustrations. The [requirements note](../README.md#1-requirements-note) says what is tested.

Events between services are documented separately in [EVENTS.md](EVENTS.md).

## Contents
1. [Conventions](#1-conventions)
2. [Authentication](#2-authentication)
3. [Public API: verification](#3-public-api-verification)
4. [Partner API](#4-partner-api)
5. [Partner webhooks and signatures](#5-partner-webhooks-and-signatures)
6. [Internal APIs](#6-internal-apis)
7. [Simulators (test only)](#7-simulators-test-only)
8. [Known limits](#8-known-limits)

---

## 1. Conventions

### Base URLs (local)

`docker compose` publishes every service on these ports, by default on your own machine only (`127.0.0.1`).

| Service | URL | Who calls it |
|---|---|---|
| identity | `http://localhost:4000` | web app |
| batch | `http://localhost:4001` | web app |
| workflow | `http://localhost:4002` | web app |
| issuance | `http://localhost:4003` | web app; certificate PDF links |
| **verification** | `http://localhost:4004` | **public, employers, partners** |
| simulators | `http://localhost:4090` | tests and demos only |
| web app | `http://localhost:5173` | people; also forwards to the services |

The web app forwards these prefixes to a service and removes the prefix, so a browser needs one address:

| Prefix on `http://localhost:5173` | Service |
|---|---|
| `/api/identity` | identity |
| `/api/batch` | batch |
| `/api/workflow` | workflow |
| `/api/issuance` | issuance |
| `/api/verify` | verification |

So `http://localhost:5173/api/verify/verify/DIVA-2026-000123` is the same as `GET /verify/DIVA-2026-000123` on verification.

The curl examples use bash quoting. In Windows PowerShell, call `curl.exe` (not the `curl` alias) and put JSON bodies in a file and pass `-d "@body.json"`.

### Requests and responses
- Bodies are JSON (`content-type: application/json`), except the CSV upload, which is `multipart/form-data`.
- **Correlation id:** send `x-correlation-id` to follow one request through every service's logs and the events it causes. It may be 1–128 characters from letters, digits and `_ . : -`. If it is missing or does not fit, the service creates one. The response carries the id in the same header.
- **Size limit:** a JSON body may be at most 1 MB.
- **Health:** every service answers `GET /health` with
  ```json
  { "status": "ok", "service": "verification", "db": "ok", "redis": "ok" }
  ```
  `db` and `redis` are `"ok"` or `"down"`.

### Errors
Every error, from every service, has the same shape:

```json
{ "error": { "code": "VALIDATION_FAILED", "message": "3 rows have errors", "details": [ ... ] } }
```

| HTTP | `code` | When |
|---|---|---|
| 401 | `UNAUTHENTICATED` | no token or API key, or it is invalid or expired |
| 403 | `FORBIDDEN` | wrong role, wrong district, not your workflow step, or not yours to see |
| 404 | `NOT_FOUND` | the resource does not exist |
| 409 | `CONFLICT` | already decided, already voted, or the batch is not in the right state |
| 413 | `TOO_MANY_ITEMS` | more than 1,000 numbers in one partner request, or a JSON body over 1 MB |
| 422 | `VALIDATION_FAILED` | the body or file is invalid, including JSON that cannot be read and a value that cannot be stored (such as a NUL character). `details` lists the bad fields as `{ field, message }`; for CSV uploads it lists every bad row (see [6.2](#62-batch-4001)) |
| 429 | `RATE_LIMITED` | the partner key has used up its rate limit; wait for `Retry-After` seconds |
| 503 | `UNAVAILABLE` | the service cannot answer right now; try again later |

`message` is for people and may change; code against `code`.

---

## 2. Authentication

| Caller | How | Header |
|---|---|---|
| Public, employers | none | none |
| Partners | API key issued by the programme | `x-api-key: <key>` |
| Staff (centres, officers, state office) | JWT from `POST /auth/login` | `Authorization: Bearer <token>` |

### Staff tokens
Identity issues a JWT signed with HS256. Every service checks it on its own. The claims are:

| Claim | Meaning |
|---|---|
| `sub` | user id |
| `name` | display name |
| `role` | `CENTRE`, `DISTRICT_OFFICER`, `STATE_OFFICER` or `QUALITY_REVIEWER` |
| `district` | officers and centres |
| `centreId` | centres only |

```bash
curl -s -X POST http://localhost:4000/auth/login \
  -H 'content-type: application/json' \
  -d '{"username":"officer.north.1","password":"test-demo"}'
```
```json
{
  "token": "eyJhbGciOiJIUzI1NiJ9...",
  "user": { "sub": "...", "name": "...", "role": "DISTRICT_OFFICER", "district": "North" }
}
```

**Demo users** (sample data only, all with password `test-demo`):

| Username | Role | District |
|---|---|---|
| `centre.north` | CENTRE (centre `C-NORTH-01`) | North |
| `officer.north.1`, `officer.north.2`, `officer.north.3` | DISTRICT_OFFICER | North |
| `officer.south.1` | DISTRICT_OFFICER | South |
| `state.1` | STATE_OFFICER | |

### Partner keys
Demo partner keys in the seed data: `test-partner-a`, `test-partner-b`. Keys are stored only as hashes. A key that is missing or unknown gets `401 UNAUTHENTICATED`.

---

## 3. Public API: verification

Verification answers from its own copy of every certificate's status. It does not call any other service, so it keeps answering while the approval and issuance services are down.

### `GET /verify/:number`
No login. `:number` has the form `DIVA-<year>-<6 digits>`, e.g. `DIVA-2026-000123`.

```bash
curl -s http://localhost:4004/verify/DIVA-2026-000123
```
```json
{
  "certificateNumber": "DIVA-2026-000123",
  "status": "VALID",
  "holderNameMasked": "R*** K***",
  "courseName": "Electrician (sample)",
  "issuedAt": "2026-11-28T10:41:07.000Z",
  "checkedAt": "2026-11-28T11:02:55.000Z"
}
```

| `status` | Meaning |
|---|---|
| `VALID` | genuine and in force |
| `CANCELLED` | was issued, has been cancelled; do not accept it |
| `REPLACED` | superseded by a corrected certificate; `replacedBy` gives the new number |
| `NOT_FOUND` | no certificate has this number |
| `INVALID` | a record exists, but its signature does not check out; **do not trust it** |

This response never contains the holder's full name, phone number or marks, only the masked name.

### `GET /certificates/:number/pdf?t=<token>` (issuance, port 4003)
No login: **the token is the permission**. Each certificate has its own random token, sent inside the holder's WhatsApp or SMS link. That link opens the holder's page in the web app:

```
<PUBLIC_WEB_URL>/certificate/<number>?t=<token>
```

The page gets the PDF from `<PUBLIC_WEB_URL>/api/issuance/certificates/<number>/pdf?t=<token>`.

A missing or wrong token and an unknown number all answer `404 NOT_FOUND`, so walking certificate numbers reveals nothing. The PDF is a designed landscape A4 page, produced at the moment you open it: a cancelled or replaced certificate is printed as **not valid**. Its QR code opens `<PUBLIC_WEB_URL>/verify/<number>`. `PUBLIC_WEB_URL` defaults to `http://localhost:5173`. The built-in PDF fonts can draw Western European (Windows-1252) characters only: a name, course or issuer with other characters is printed as a note to see the online certificate, never as wrong letters.

In the demo, the links "sent" to candidates can be read from the simulator: `GET http://localhost:4090/sent`.

### `GET /certificates/:number/view?t=<token>` (issuance, port 4003)
No login; the same token rule and the same `404` as the PDF. It feeds the holder's page and answers with the full name, because the secret token shows that this is the holder's own link.

```ts
CertificatePublicView = {
  certificateNumber, holderName, courseName,
  issuerName,      // environment ISSUER_NAME, default "DIVA Skills Programme (sample issuer)"
  issuedAt,
  status: 'VALID' | 'CANCELLED' | 'REPLACED',
  replacedBy?,
  verifyUrl,       // <PUBLIC_WEB_URL>/verify/<number>
  pdfUrl,          // <PUBLIC_WEB_URL>/api/issuance/certificates/<number>/pdf?t=<token>
  qrDataUrl        // PNG data URL of a QR code for verifyUrl
}
```

### `GET /.well-known/jwks.json` (issuance, port 4003)
No login. Returns `{ "keys": [ ... ] }` with the Ed25519 public key that signs every credential. Anyone can use it to check a certificate's signed JSON (`credentialJws`, a compact JWS with `alg: EdDSA`) offline. Verification gets the same key from its configuration, so it does not depend on issuance being up.

---

## 4. Partner API

### `POST /partner/verify`
Check up to **1,000** certificate numbers in one call.

```bash
curl -s -X POST http://localhost:4004/partner/verify \
  -H 'content-type: application/json' \
  -H 'x-api-key: test-partner-a' \
  -d '{"numbers":["DIVA-2026-000123","DIVA-2026-000124","DIVA-2026-999999"]}'
```
```json
{
  "results": [
    { "certificateNumber": "DIVA-2026-000123", "status": "VALID", "holderNameMasked": "R*** K***", "courseName": "Electrician (sample)", "issuedAt": "2026-11-28T10:41:07.000Z", "checkedAt": "2026-11-28T11:03:10.000Z" },
    { "certificateNumber": "DIVA-2026-000124", "status": "REPLACED", "replacedBy": "DIVA-2026-000201", "checkedAt": "2026-11-28T11:03:10.000Z" },
    { "certificateNumber": "DIVA-2026-999999", "status": "NOT_FOUND", "checkedAt": "2026-11-28T11:03:10.000Z" }
  ]
}
```

- **One result per number, in the same order** as the request. An unknown number gets its own `NOT_FOUND` result; it does not fail the whole call.
- `numbers` must hold at least one entry. More than 1,000 → `413 TOO_MANY_ITEMS`, and nothing is checked.
- DIVA records which partner checked which number. That record decides who gets a webhook later (section 5).

### Rate limits
Each API key has its own token bucket, kept in Redis. One partner hitting its limit does not slow down any other partner.

| | Default |
|---|---|
| Bucket size (burst) | 20 requests |
| Refill rate | 10 requests per second |
| Cost | 1 per request, however many numbers it holds |

When the bucket is empty, the answer is `429 RATE_LIMITED` with a `Retry-After` header giving the whole seconds to wait:

```
HTTP/1.1 429 Too Many Requests
Retry-After: 1

{ "error": { "code": "RATE_LIMITED", "message": "..." } }
```

Wait at least that long before retrying.

If Redis, which holds the rate limits, cannot be reached, the partner API answers `503 UNAVAILABLE`. The public `GET /verify` does not use it.

---

## 5. Partner webhooks and signatures

When a certificate that **your key has checked** is cancelled or replaced, DIVA sends a webhook to your registered URL. (If your check already showed it as cancelled or replaced, there is nothing new to tell you.) If your endpoint does not answer with a 2xx, DIVA retries with backoff (see [Retries](#retries)).

Your webhook URL and secret are set up together with your API key. In this build they come from the seed data: the demo secrets are `test-webhook-secret-a` and `test-webhook-secret-b`, and the demo URLs point at the simulator (`GET http://localhost:4090/partner-hooks/test-partner-a` shows what arrived).

### Request

```
POST <your webhook URL>
content-type: application/json
x-diva-timestamp: 1795864987
x-diva-signature: sha256=5c8f...e1

{"webhookId":"8b1f...","type":"CertificateCancelled","certificateNumber":"DIVA-2026-000123","occurredAt":"2026-11-28T11:20:00.000Z"}
```

| Body field | Meaning |
|---|---|
| `webhookId` | unique per notice. **Dedupe on it**: a retry after a lost 2xx resends the same `webhookId`. |
| `type` | `CertificateCancelled` or `CertificateReplaced` |
| `certificateNumber` | the certificate that changed |
| `replacedBy` | the new number, for `CertificateReplaced` only |
| `occurredAt` | when the change happened |

### Retries

| | Value |
|---|---|
| Attempts | 300 in total; the first is sent at once |
| Wait between attempts | 2 s, doubling each time, never more than 5 minutes: about 24 hours in all |
| Timeout per attempt | 5 seconds |
| Success | any 2xx. Redirects are not followed |

After the last attempt the notice is kept, marked `FAILED`, and the operator can queue it again (`npm run requeue-webhooks -w @diva/verification`). After a long outage, you can also check your numbers again with `POST /partner/verify`.

### Checking the signature

- `x-diva-timestamp` is in unix seconds.
- `x-diva-signature` is `sha256=` followed by the lowercase hex HMAC-SHA256 of the string `<timestamp>.<raw body>`, keyed with your webhook secret.

To check a webhook:
1. Read the **raw** body bytes before any JSON parsing. Re-serialising parsed JSON changes the bytes and breaks the signature.
2. Reject it if the timestamp is more than **300 seconds** away from your clock. This stops someone replaying an old notice.
3. Compute the HMAC yourself and compare with a constant-time comparison.
4. Dedupe on `webhookId`, then answer `2xx`. Answer `2xx` for a duplicate too, so DIVA stops retrying.

**Node.js (Express):**

```js
import crypto from 'node:crypto';
import express from 'express';

const SECRET = process.env.DIVA_WEBHOOK_SECRET; // e.g. test-webhook-secret-a in the demo
const MAX_AGE_SECONDS = 300;

export function isValidDivaSignature(rawBody, timestampHeader, signatureHeader, secret) {
  if (!/^\d+$/.test(timestampHeader ?? '') || !signatureHeader?.startsWith('sha256=')) return false;
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestampHeader)) > MAX_AGE_SECONDS) return false;
  const expected = 'sha256=' + crypto
    .createHmac('sha256', secret)
    .update(`${timestampHeader}.${rawBody}`)
    .digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(signatureHeader);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const app = express();
const seen = new Set(); // use your database in production

// express.text keeps the body as the exact string DIVA signed.
app.post('/diva-webhook', express.text({ type: 'application/json' }), (req, res) => {
  const ok = isValidDivaSignature(
    req.body,
    req.get('x-diva-timestamp'),
    req.get('x-diva-signature'),
    SECRET,
  );
  if (!ok) return res.status(401).end();

  const notice = JSON.parse(req.body);
  if (!seen.has(notice.webhookId)) {
    seen.add(notice.webhookId);
    // e.g. mark notice.certificateNumber as no longer valid in your system
  }
  res.status(204).end();
});

app.listen(8080);
```

**Python:**

```python
import hashlib, hmac, time

MAX_AGE_SECONDS = 300

def is_valid_diva_signature(raw_body: bytes, timestamp: str, signature: str, secret: str) -> bool:
    if not timestamp or not timestamp.isdigit() or not signature or not signature.startswith("sha256="):
        return False
    if abs(int(time.time()) - int(timestamp)) > MAX_AGE_SECONDS:
        return False
    expected = "sha256=" + hmac.new(
        secret.encode(), timestamp.encode() + b"." + raw_body, hashlib.sha256
    ).hexdigest()
    return hmac.compare_digest(expected, signature)
```

---

## 6. Internal APIs

These serve the web app. Unless the **Role** column says `none`, send `Authorization: Bearer <token>` (`$TOKEN` in the examples). **signed in** means the contract names no particular role for that endpoint. District officers read only their own district's batches and history; the queue and decisions are also limited to the caller's stage. `QUALITY_REVIEWER` has no batch access yet (`403` on batch list, detail and history).

To set the variables the examples use (bash; run identity and batch first):

```bash
# Sign in. Upload and submit need a centre user; decisions need an officer.
TOKEN=$(curl -s -X POST http://localhost:4000/auth/login \
  -H 'content-type: application/json' \
  -d '{"username":"centre.north","password":"test-demo"}' \
  | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).token")

# Pick ids from these two lists and paste them in.
curl -s http://localhost:4001/courses -H "Authorization: Bearer $TOKEN"
COURSE_ID=paste-a-courseId-here
curl -s http://localhost:4001/batches -H "Authorization: Bearer $TOKEN"
BATCH_ID=paste-a-batchId-here
```

### 6.1 identity :4000

| Method | Path | Role | Body | Returns |
|---|---|---|---|---|
| POST | `/auth/login` | none | `{ username, password }` | `{ token, user }` (see [section 2](#2-authentication)) |

### 6.2 batch :4001

| Method | Path | Role | Body | Returns |
|---|---|---|---|---|
| GET | `/courses` | signed in | | `Course[]` |
| POST | `/courses/:courseId/rules` | STATE_OFFICER | `{ minAttendancePct, minMarks }` | `201 RuleVersion` (a new version; decisions already made keep theirs) |
| POST | `/batches` | CENTRE | multipart: `file` (CSV, at most 1 MB), `courseId` | `201 BatchView` with status `DRAFT`, or `422` with every bad row; **nothing is saved** if any row is bad |
| GET | `/batches` | signed in | | `BatchView[]`, limited to what you may see |
| GET | `/batches/:batchId` | signed in | | `BatchView`; `403` if it is not yours to see |
| POST | `/batches/:batchId/submit` | CENTRE | | `BatchView` with status `SUBMITTED` (sends it for approval) |

**Who sees which batch:** a centre sees its own, drafts included; a district officer sees submitted batches of their district; the state office sees every submitted batch, whatever its status now.

**Submitting** works on a `DRAFT` or `RETURNED` batch, otherwise `409`. A draft keeps the decisions made at upload. A returned batch is decided again under the current rules.

**CSV format.** A header row with exactly these column names, then one row per candidate:

```csv
candidate_id,full_name,phone,attendance_pct,marks
ENR-0001,Sample Learner One,+919800000001,82,71
ENR-0002,Sample Learner Two,+919800000002,61,58
```

```bash
curl -s -X POST http://localhost:4001/batches \
  -H "Authorization: Bearer $TOKEN" \
  -F "courseId=$COURSE_ID" \
  -F file=@batch.csv
```

| Rule | Detail |
|---|---|
| Encoding | UTF-8 only; other files are refused |
| Numbers (`attendance_pct`, `marks`) | at most 6 digits before the decimal point and 2 after it, no `%` sign |
| Pass marks | both minimums are inclusive: exactly the minimum passes |
| `attendance_pct` | 0 to 100 |
| `marks` | 0 or more |
| `phone` | `+` followed by 8–15 digits, the first not `0`; no spaces |
| `candidate_id` | required, at most 64 characters, unique in the sheet (compared case-sensitively) |
| `full_name` | required, at most 120 characters |
| Text | no control characters; spaces around every value are trimmed |
| Blank rows | skipped, but still counted in row numbers |
| Empty sheet | a sheet with no candidate rows is refused |
| Broken quoting | only that row is reported, because the rest of the file cannot be read reliably |

Sample sheets: [75 valid rows](../services/batch/seed/batch-75-valid.csv) and [a sheet with invalid rows](../services/batch/seed/batch-invalid-rows.csv).

**`candidate_id` must be the candidate's programme-wide enrolment number: one id is one person.** If an eligible candidate's id already holds a `VALID` certificate for the course, that row gets no certificate; it is listed as withheld, with the existing certificate's number and holder name, on the batch page and by `GET /certificates/withheld?batchId=`, so a second person sent with the same id is seen.

A bad sheet is rejected as a whole, with one entry per problem. `row` is the 1-based row in the sheet; the header is row 1.

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "...",
    "details": [
      { "row": 3, "field": "phone", "message": "..." },
      { "row": 7, "field": "marks", "message": "..." }
    ]
  }
}
```

**Shapes:**

```ts
Course      = { courseId, name, currentRuleVersion: RuleVersion }
RuleVersion = { ruleVersionId, version, minAttendancePct, minMarks, createdAt }
BatchView   = {
  batchId, centreId, district, courseId, ruleVersion,
  status: 'DRAFT' | 'SUBMITTED' | 'RETURNED' | 'REJECTED' | 'DISTRICT_APPROVED' | 'STATE_APPROVED',
  candidates: { candidateId, fullName, eligible, reasons: string[] }[],
  lastReason?,   // reason of the latest return or reject
  submissionVersion?,  // absent while DRAFT
  updatedAt
}
```

### 6.3 workflow :4002

| Method | Path | Role | Body | Returns |
|---|---|---|---|---|
| GET | `/queue` | DISTRICT_OFFICER, STATE_OFFICER | | `QueueItem[]`: own district, own stage only |
| POST | `/batches/:batchId/decision` | DISTRICT_OFFICER, STATE_OFFICER | `{ action, reason?, submissionVersion? }` | `WorkflowView` |
| GET | `/batches/:batchId/history` | signed in | | `AuditEntry[]` |

- Delegation (`POST /delegations`, for an officer on leave) and the quality-review stage are **designed, not built**.
- `action` is `approve`, `reject` or `return`. `reason` is required for `reject` and `return`: at least 3 characters, not counting surrounding spaces. If `reason` is sent with `approve` it must also be at least 3 characters; leave it out otherwise (`""` gives `422`).
- A batch needs **two different district officers** to approve before it moves to the state office.
- Send `submissionVersion` (from the queue item or the batch) with a decision. If it is not the batch's current submission, because the batch was resubmitted after you opened it, the answer is `409 CONFLICT`: reload and look again. The web app always sends it. It is optional, and a decision without it applies to the current submission.
- **One** officer's `return` or `reject` closes the stage at once. An approval cannot be changed on the same submission.
- A `RETURNED` batch can be resubmitted; its rows are decided again under the current rules. No call edits a batch's rows, so corrected data goes in as a new upload. `REJECTED` is final.
- `403 FORBIDDEN` means you may never do this: wrong role, wrong district, or the state office acting before district approval.
- `409 CONFLICT` means the batch moved on: the stage has already passed or closed (a late third officer gets this), or you already voted. Two officers approving at the same moment still move the batch forward exactly once.

```bash
# sign in as an officer first: set TOKEN as above, with officer.north.1
curl -s -X POST "http://localhost:4002/batches/$BATCH_ID/decision" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"action":"return","reason":"Row 4 attendance looks wrong, please recheck"}'
```

**Shapes:**

```ts
QueueItem    = { batchId, district, courseName, candidates, eligible, stage: 'DISTRICT' | 'QUALITY' | 'STATE', votes, submittedAt, submissionVersion? }
WorkflowView = { batchId, status, votes: { officerId, at }[] }
// history is visible to the state office, the district's officers and the centre that owns the batch
AuditEntry   = { at, actorId, action, stage, reason?, ruleVersion? }
```

### 6.4 issuance :4003

| Method | Path | Role | Body | Returns |
|---|---|---|---|---|
| GET | `/certificates?batchId=` | signed in | | `CertificateView[]`, scoped (below) |
| GET | `/certificates/:number/pdf?t=` | none (token) | | PDF ([section 3](#3-public-api-verification)) |
| GET | `/certificates/:number/view?t=` | none (token) | | `CertificatePublicView` |
| GET | `/certificates/withheld?batchId=` | signed in | | `WithheldView[]`, scoped like the certificate list |
| POST | `/certificates/:certificateId/resend` | STATE_OFFICER | | `CertificateView`, delivery back to `PENDING` |
| POST | `/certificates/:certificateId/cancel` | STATE_OFFICER | `{ reason }` | `CertificateView` |
| POST | `/certificates/:certificateId/replace` | STATE_OFFICER | `{ fullName?, reason }` | `CertificateView` of the **new** certificate |
| GET | `/.well-known/jwks.json` | none | | the public signing key |

- A centre may list only its own batches' certificates and a district officer only their district's (otherwise `403`); the state office and quality reviewers may list any. A batch issuance has not heard of gives an empty list.
- `reason` is 3 to 500 characters. A replacement `fullName` is 1 to 200 characters, with no line breaks, tabs or other control characters. Cancelling or replacing a certificate that is not `VALID` gives `409`.
- Replacing issues a new certificate and marks the old one `REPLACED`, pointing to the new number.
- Delivery: WhatsApp first, then SMS; up to 5 attempts with waits of 1, 2, 4 and 8 seconds, then `FAILED`. Nothing re-sends it automatically.
- **Re-send** works only on a `VALID` certificate whose delivery is `FAILED`; otherwise `409` (also when two requests arrive at once, for the second). It gives a fresh set of attempts with the same idempotency key, and records who asked and when. An unknown id gives `404`.

- **Withheld:** the eligible candidates of an approved batch who got no certificate because their id already holds a valid one for the course, recorded in the same transaction as the issuing. An empty list means none, or a batch issuance has not heard of. Everyone who may see the batch sees the existing holder's name, even if that certificate came from another centre.

```ts
WithheldView = {
  batchId, candidateId,
  fullName,                    // the name on this batch's sheet
  existingCertificateNumber,
  existingHolderName,          // differs from fullName when two people share an id
  recordedAt
}

CertificateView = {
  certificateId, certificateNumber, candidateId, holderName, courseName, batchId,
  status: 'VALID' | 'CANCELLED' | 'REPLACED',
  delivery: 'PENDING' | 'DELIVERED_WHATSAPP' | 'DELIVERED_SMS' | 'FAILED',
  issuedAt, replacedBy?,
  candidateUrl?   // only in answers to a STATE_OFFICER: the holder's page link, token included
}
```

---

## 7. Simulators (test only)

WhatsApp, SMS and partner systems are not provided by the brief, so a simulator service on port 4090 stands in for them. Tests use it to make providers fail on demand.

| Method | Path | What it does |
|---|---|---|
| POST | `/whatsapp/send` | `{ to, certificateNumber, link, idempotencyKey }` → `200 { messageId }`, or a 5xx, or hangs, depending on the mode |
| POST | `/sms/send` | same body |
| POST | `/control/:provider` | `provider` = `whatsapp`, `sms` or `partner`; body `{ mode, failRate?, delayMs? }`, where `mode` is `ok`, `fail`, `timeout`, `delay` or `offline` |
| GET | `/sent` | every message delivered. Like a real provider, a repeated `idempotencyKey` on the same channel is not delivered twice; it is counted in `repeats` |
| POST | `/partner-hooks/:partnerId` | fake partner webhook receiver |
| GET | `/partner-hooks/:partnerId` | what that fake partner received: the raw body and the two `x-diva-*` headers. Restarting the simulators forgets everything |

```bash
# take WhatsApp offline, so delivery falls back to SMS
curl -s -X POST http://localhost:4090/control/whatsapp \
  -H 'content-type: application/json' -d '{"mode":"offline"}'
```

---

## 8. Known limits

- **Sign-in** (`POST /auth/login`) is not rate limited: passwords can be tried without limit. Production needs a limit per account and per address.
- **The public check** (`GET /verify/:number`) has no rate limit, and certificate numbers run in sequence, so a script can try them one by one and collect masked names and course names. The partner limit counts requests, not numbers.
- **No paging:** `GET /batches` returns every batch you may see, with all its candidates, in one answer. There is no paging.
- **Rebuilding verification** (`npm run rebuild -w @diva/verification`) needs the whole issuance event stream. It refuses an empty stream but cannot tell that a stream is incomplete, so rebuilding after a partial loss would drop certificates.
- **The certificate PDF** can print Western European (Latin) characters only. Any other name, course or issuer is replaced by a note to see the online certificate.
