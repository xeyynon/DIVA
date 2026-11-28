# DIVA

**Employers check that a skills certificate is genuine and still valid in seconds, by scanning its QR code, instead of trusting an emailed PDF that may have been edited. State officials approve batches through a traceable two-officer workflow instead of WhatsApp.**

DIVA is our entry for the *SkillPass: Certificate Issuance and Verification Platform* brief. It covers a fictional state skills programme: about 12,000 trainees a month, 30 courses and over 400 private training centres. Centres upload result sheets, district officers and the state office approve them, certificates are signed and sent over WhatsApp (with SMS as the fallback), and anyone can verify a certificate without logging in.

---

## 1. Requirements note

Requirement wording summarised from the SkillPass brief.

**Status words:** **Built** = on `main`, with the named test passing Â· **Partial** = some of it works, the gap is named Â· **Written** = a document that exists Â· **Doc-only** = designed on paper, not built Â· **Not built**.

**How far "Built" goes.** The named tests ran against real Postgres and Redis on `main` on 28 November 2026 and passed (runs between 11:15 and 11:30; the delivery tests passed twice in the last one). They run the service code inside a test process (the crash test also starts and kills a separate worker process); they do not stop Docker containers. Separately, the main path was run by hand on the Docker stack the same morning (see [Quick start](#5-quick-start)).

### 1.1 Submission checklist

| # | The brief asks for | Status | Where |
|---|---|---|---|
| 1 | Public GitHub repo with source, Dockerfiles, Docker Compose and automated tests | Built | this repo: `services/`, `docker/`, `docker-compose.yml` |
| 2 | README that starts with a requirements note, then architecture, service boundaries, events and decisions | Written | this file |
| 3 | Local setup from a fresh clone that loads demo data and runs the tests | Partial: a fresh clone from GitHub started with one command and ran the main path by script (28 November, about 11:20, on a team laptop with cached Docker images). A clean machine has not been checked | [docs/SETUP.md](docs/SETUP.md) |
| 4 | `DEPLOYMENT.md`: production plan, scaling, failures, cost | Doc-only (a plan; not deployed or load-tested) | [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) |
| 5 | API docs: partner and public APIs, auth, examples, error codes, rate limits, webhook signatures, event catalogue | Written | [docs/API.md](docs/API.md), [docs/EVENTS.md](docs/EVENTS.md) |
| 6 | Video of at most 2 minutes: architecture, one certificate from approval to verification, a service failing | Not yet recorded ([script](docs/video-script.md)) | link added at submission |

### 1.2 Failure scenarios from the brief

| # | Scenario | Status | Test (in the service's `test/` folder) and limits |
|---|---|---|---|
| 1 | A sheet has invalid rows: exact errors, no partial batch | Built | batch: `scenario-1: a sheet with 3 bad rows returns 3 RowErrors and saves nothing` |
| 2 | The pass mark changes: earlier decisions keep their rule version | Built | batch: `scenario-2: a new rule version changes new decisions only; earlier batches keep theirs` |
| 3 | Two officers approve at the same moment: advances once | Built | workflow: `scenario-3: officers approving at the same instant advance the batch exactly once (20 runs)` |
| 4 | 75 approved: exactly one certificate and one successful delivery each | Built, with limits | issuance: `scenario 4/5: worker killed mid-way and restarted, exactly one certificate and one successful send each`, against a fake provider. By hand: 68 eligible gave 68 certificates and 68 sends. **If both providers stay down, a delivery is marked failed after about 15–65 seconds and is not re-sent.** After a crash, if a provider keeps refusing to confirm, the last attempt also uses the other channel, so a candidate could get two messages |
| 5 | A worker crashes half-way: resumes, nothing missing or duplicated | Built | the same test, which kills the delivery worker process; and `a message accepted before a crash is not sent again on the other channel when the retry is refused` |
| 6 | The approval service is down for 10 minutes: verification works, nothing lost | Built | verification: `scenario 6: answers with every other service down; events sent meanwhile are processed after restart`. The test does not wait 10 minutes or stop containers. By hand on the Docker stack (28 November, 11:17), verify answered with identity, batch, workflow and issuance stopped |
| 7 | Cancellation: verify reflects it, partners are told even after their downtime | Built | verification: `verify shows it at once; the signed webhook arrives once when the partner is back`. Retries last about 24 hours |
| 8 | Correction: replacement valid, old one marked replaced | Partial: state office API only; no correction request from candidates, no screen | issuance: `replacing marks the old one REPLACED and points to one new valid certificate` |
| 9 | Officer on leave: reassign or escalate before deadlines | Not built | |
| 10 | Partner sends 1,000 numbers: per-item results, per-client rate limit | Built | verification: the two `scenario 10: â€¦` tests. The limit counts requests, not numbers ([why that matters](docs/DEPLOYMENT.md#5-verification-and-partners)) |
| 11 | Verification data lost: rebuilt from events, same answers | Built, with a limit | verification: `scenario 11: a lost read model is rebuilt from the stream and gives the same answers`. Rebuilds certificate status only, and needs the complete event stream |

### 1.3 "Must never happen" and what stops it

| Must never happen | Guard | Status and evidence |
|---|---|---|
| Someone acts outside their assigned step, or as someone else | Signed login token with role and district, checked by every service | Built: workflow `keeps outsiders out`; batch `keeps batches from other centres, districts and roles` |
| A handover that has ended is still used | | Not built: there are no handovers in this version |
| Two valid certificates for one candidate and course, or a shared number | Unique constraints in the database; numbers from one sequence | Built: issuance `never gives one candidate two valid certificates for a course` |
| An ineligible candidate is certified without a recorded override | Only candidates marked eligible are issued; there is no override at all | Built: issuance `keeps eligible candidates only, one per candidate id` |
| A cancelled or replaced certificate is shown as genuine | Verification's own status table; late events cannot revive a certificate; unsigned data shows `INVALID` | Built: verification `a cancellation that overtakes the issue stays cancelled; a repeated issue does not revive it`. A change shows once its event arrives, so not while Redis is down |
| Events are lost or processed twice after a restart | Outbox in each producer; inbox in each consumer | Built: platform `loses nothing when the relay dies in the middle of a batch`, `processes a duplicated event once`, `reclaims an event that a crashed consumer read and never acked` |
| A stranger reads another candidate's data | Masked names to the public; partner keys; lists scoped by role; PDF needs a secret token | Partial: issuance `lists a batch for its own centre and district only`, `the PDF opens only with that certificate's own token, signed in or not`. Gap: public lookups are not rate limited, so masked names and courses can be collected by trying numbers in order |
| A decision cannot be traced to who, when and which rule version | Append-only history | Built: workflow `gives the final approval once, and records who decided what under which rule version`, `refuses to change or delete votes and history` |

---

## 2. Architecture

```mermaid
flowchart LR
  subgraph People
    C["Centre staff"]
    O["District and state officers"]
    P["Public and employers"]
    PT["Partner portals"]
  end

  W["Web app :5173<br/>React + Vite"]

  subgraph Services
    ID["identity :4000"]
    B["batch :4001"]
    WF["workflow :4002"]
    IS["issuance :4003"]
    V["verification :4004"]
  end

  subgraph Redis
    SB[("stream<br/>diva.events.batch")]
    SW[("stream<br/>diva.events.workflow")]
    SI[("stream<br/>diva.events.issuance")]
    QD[["BullMQ<br/>diva.delivery"]]
    QP[["BullMQ<br/>diva.partner-webhooks"]]
  end

  PG[("PostgreSQL<br/>one schema per service")]
  SIM["simulators :4090<br/>WhatsApp, SMS, partner receiver"]

  C --> W
  O --> W
  P --> W
  W --> ID & B & WF & IS & V
  PT -- "x-api-key" --> V

  B -- outbox --> SB
  WF -- outbox --> SW
  IS -- outbox --> SI
  SB --> WF
  SB --> IS
  SW --> B
  SW --> IS
  SI --> V

  IS --> QD --> SIM
  V --> QP --> SIM

  ID & B & WF & IS & V -.-> PG
```

- **Events** go through Redis Streams. Each producer writes events into an outbox table in the same database transaction as its own change; a relay then copies them to the producer's stream. Each consumer reads with its own consumer group, so every consumer gets its own copy and unacknowledged events are picked up again after a crash.
- **Retry work** (WhatsApp then SMS delivery; signed webhooks to partners) runs on BullMQ queues with backoff.
- **Verification keeps its own copy** of every certificate's status, built from issuance events. It never calls another service to answer a lookup, so it keeps working when the other services are stopped.
- The **web app** also forwards `/api/...` requests to the services, so a browser needs one address.
- **Simulators** stand in for WhatsApp, SMS and partner systems, which the brief does not provide. They can be told to fail, time out, slow down or go offline.

---

## 3. Service boundaries

Every service owns one Postgres schema with its own database user. No service reads another service's tables; they share facts only through events.

| Service | Port | Owns (schema) | Publishes | Reads stream |
|---|---|---|---|---|
| identity | 4000 | `identity`: users, roles | none | none |
| batch | 4001 | `batch`: courses, versioned rules, batches, candidates and their eligibility | `RuleVersionPublished`, `BatchSubmitted` | `diva.events.workflow` |
| workflow | 4002 | `workflow`: approval stages, officer votes, audit trail | `BatchReturned`, `BatchRejected`, `BatchDistrictApproved`, `BatchApproved` | `diva.events.batch` |
| issuance | 4003 | `issuance`: certificates, signing, delivery attempts | `CertificateIssued`, `CertificateDelivered`, `CertificateDeliveryFailed`, `CertificateCancelled`, `CertificateReplaced` | `diva.events.batch`, `diva.events.workflow` |
| verification | 4004 | `verification`: certificate status read model, partner keys, partner checks, webhook deliveries | none (sends partner webhooks) | `diva.events.issuance` |
| simulators | 4090 | nothing | none | none |

The full list of events, their fields and the delivery guarantees is in [docs/EVENTS.md](docs/EVENTS.md). The HTTP APIs are in [docs/API.md](docs/API.md).

---

## 4. Key decisions and why

| Decision | Why | What we gave up |
|---|---|---|
| **Four business services on one Postgres server, one schema and one database user per service** (plus identity) | The brief asks for independently deployable services that own their data. Separate database servers would have cost time we did not have. | This is logical isolation, not physical: one Postgres outage affects every service. Production would split them (see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)). |
| **Transactional outbox and inbox in every service** | Delivery is at least once. Writing the event in the same transaction as the change means no event is lost on a crash; recording each processed event id means a repeat is ignored. Together they give each event exactly one effect. | An extra table and a relay process per service. |
| **Events carry a per-aggregate version** | Events on different streams can arrive in any order. A consumer applies an event only if its version is newer than the one it has stored, and retries later if a prerequisite has not arrived yet. | Consumers must store a version per batch or certificate. |
| **A signed JSON credential (Ed25519 JWS), no blockchain** | What the brief scores is auditability, no duplicates and verification that survives outages. A signature plus a status table answers "genuine and still valid". The PDF is a plain template with a QR code. | No wallet or W3C credential support in this version. |
| **Redis Streams for events, BullMQ only for retries** | Redis is already required by the brief. Streams give each consumer its own copy, acknowledgements and crash recovery, with no extra infrastructure. | Redis is a single point to protect in production. |
| **403 for "never allowed", 409 for "too late"** | An officer can tell a permission problem from a batch that another officer has already decided. One return or rejection closes a stage at once; only returned batches can be resubmitted. | An approval cannot be taken back on the same submission. |
| **Strict CSV rules** (UTF-8, at most 2 decimals, no `%`, inclusive minimums) | No borderline value can round its way to eligible, and row numbers match what the centre sees in its spreadsheet. | Centres must clean up loosely formatted sheets. |
| **Verification shows nothing unsigned as genuine** | Displayed details come from the signed credential. A record whose signature fails answers `INVALID`, so tampering is visible. | |
| **Partner rate limit counted per request, not per number** | A bulk check of 1,000 numbers stays cheap for the partner, while hammering is still stopped. | One request can be 1,000 times heavier than another. |
| **The PDF needs a secret link; certificate lists are scoped by role** | Certificate numbers run in sequence, so a public PDF by number would have let anyone collect full names. | The link must reach the candidate; there is no PDF by number alone. |
| **Partner webhooks retry for about 24 hours** | A partner that is down for hours must still be told of a cancellation. | A notice that still fails is kept for an operator to re-send. |
| **Drizzle ORM** | Partial unique indexes (one valid certificate per candidate and course) and `SELECT ... FOR UPDATE` (two officers approving at once) are first-class. Prisma would need raw SQL migrations for both. | — |
| **Libraries fixed at the start** | Six build sessions working in parallel would otherwise clash on the lock file at every merge. | Any new library needs the team's approval. |

---

## 5. Quick start

You need Docker (with Compose) running.

```bash
git clone https://github.com/xeyynon/DIVA.git
cd DIVA
docker compose up --build -d
```

This builds and starts everything, creates the signing keys on first start and loads the demo data. With Node.js installed, `npm run up` does the same, waits until everything is healthy, and also opens Postgres and Redis to your machine (needed for the tests). Then open **http://localhost:5173**. Full instructions, tests and troubleshooting: [docs/SETUP.md](docs/SETUP.md).

**Demo sign-ins** (fictional; password `test-demo` for all):

| Username | Role |
|---|---|
| `centre.north` | training centre, North district |
| `officer.north.1`, `officer.north.2`, `officer.north.3` | district officers, North |
| `officer.south.1` | district officer, South |
| `state.1` | state office |

**Demo partners:** API keys `test-partner-a` and `test-partner-b`.

**In the web app:** anyone can check a certificate; a centre uploads a sheet, sees row errors or eligibility with reasons, and submits or resubmits; district officers and the state office approve, return or reject from their queues; the state office sees certificates with their delivery state and can cancel one. Replacing a certificate, publishing new course rules and reading the audit history are done through the [API](docs/API.md).

The screens were clicked through against the running services on 28 November: first in a headless browser on a development server, then (11:30) in a real browser on the Docker stack, from sign-in through upload, both approvals and the certificate list to the public check.

**Demo tip:** a candidate holds only one valid certificate per course, so uploading the same sample sheet again for the same course issues almost nothing. Use the other course, or start from empty data ([docs/SETUP.md](docs/SETUP.md#7-stop-reset-and-troubleshoot)).

**Show that verification survives an outage:**

```bash
docker compose stop identity batch workflow issuance
# check a certificate at http://localhost:5173/verify/<number>: it still answers
docker compose start identity batch workflow issuance
```

**Checked by hand on 28 November** on this Docker stack, through the web app's `/api` addresses: a wrong password was refused; the invalid sample sheet was rejected with row errors and nothing saved; the 75-row sheet gave 68 eligible candidates with reasons; wrong-role, out-of-order and repeat approvals were refused; two district officers and the state office approved; 68 certificates with distinct numbers were delivered to the WhatsApp simulator; the public check showed a masked name and kept answering with identity, batch, workflow and issuance stopped; after restart a cancellation showed within seconds and the signed webhook reached the partner simulator. **Not part of that check:** the SMS fallback, the rate limit, replacement, opening a PDF with its token, and a clean machine.

**Stack:** React + Vite Â· Node + Express + TypeScript Â· PostgreSQL Â· Drizzle ORM Â· Redis (Streams + BullMQ) Â· Vitest + Supertest.

**Ports** (bound to your own machine by default): web 5173 Â· identity 4000 Â· batch 4001 Â· workflow 4002 Â· issuance 4003 Â· verification 4004 Â· simulators 4090. `npm run up` also opens Postgres 5432 and Redis 6379 locally, so they must be free.

---

## 6. How we used AI

> **Draft, wording to be confirmed by the team.**

DIVA was built during the hackathon with Claude Code (Anthropic) as the coding assistant. A lead session and five department sessions, each in its own git worktree, wrote most of the code, tests and documentation from a shared contract. The team chose the architecture and every library, reviewed and merged each branch, and ran the tests and the demo.

**Team:** TBD.

---

## 7. Repository layout

```
apps/web/              React + Vite app: centre, officer and state screens, public certificate check
packages/contracts/    the shared contract: events, HTTP shapes, ports, limits
packages/platform/     shared library: database, outbox/inbox, relay, consumer, auth, logging
services/identity/     login and JWTs
services/batch/        CSV upload, versioned rules, eligibility
services/workflow/     two-officer district approval, state approval, audit
services/issuance/     certificates, signing, WhatsApp/SMS delivery
services/verification/ public verify, partner API, partner webhooks
services/simulators/   fake WhatsApp, SMS and partner receiver
docker/                Dockerfiles and database setup
scripts/, tests/       key generation, test runners, tests against a running stack
docs/                  setup, deployment plan, API, events
```

## License

See [LICENSE](LICENSE).
