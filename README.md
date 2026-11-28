# DIVA

**Employers check that a skills certificate is genuine and still valid in seconds, by scanning its QR code, instead of trusting an emailed PDF that may have been edited. State officials approve batches through a traceable two-officer workflow instead of WhatsApp.**

DIVA is our entry for the *SkillPass: Certificate Issuance and Verification Platform* brief. It covers a fictional state skills programme: about 12,000 trainees a month, 30 courses and over 400 private training centres. Centres upload result sheets, district officers and the state office approve them, certificates are signed and sent over WhatsApp (with SMS as the fallback), and anyone can verify a certificate without logging in.

> **Work in progress.** This README is updated as each part is merged. A row in the requirements note says **Built** only when the code is merged into `main` and a named test for it passes.

---

## 1. Requirements note

Requirement wording summarised from the SkillPass brief.

**Status words:** **Built** = merged, with a passing test · **Partial** = some of it works, the gap is named · **Stub** = an endpoint or table exists, no real behaviour · **Doc-only** = written up, not built · **Planned** = not built yet.

### 1.1 Submission checklist

| # | The brief asks for | Status | Where |
|---|---|---|---|
| 1 | Public GitHub repo with source, Dockerfiles, Docker Compose and automated tests | Planned | this repo |
| 2 | README that starts with a requirements note, then architecture, service boundaries, events and decisions | Planned (draft) | this file |
| 3 | Local setup from a fresh clone that loads demo data and runs the tests | Planned | [docs/SETUP.md](docs/SETUP.md) |
| 4 | `DEPLOYMENT.md`: production plan, scaling, failures, cost | Doc-only (a plan; not deployed or load-tested) | [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) |
| 5 | API docs: partner and public APIs, auth, examples, error codes, rate limits, webhook signatures, event catalogue | Planned (draft) | [docs/API.md](docs/API.md), [docs/EVENTS.md](docs/EVENTS.md) |
| 6 | Video of at most 2 minutes: architecture, one certificate from approval to verification, a service failing | Planned | link added at submission |

### 1.2 Failure scenarios from the brief

| # | Scenario | What must happen | Status | Where |
|---|---|---|---|---|
| 1 | A sheet has invalid rows | Exact row and field errors; no partial batch is saved | Planned | `services/batch` |
| 2 | The pass mark changes | Decisions already made keep the rule version they were made under | Planned | `services/batch` |
| 3 | Two officers approve at the same moment | The batch advances exactly once | Planned | `services/workflow` |
| 4 | 75 candidates approved | Exactly one certificate and one successful delivery each | Planned | `services/issuance` |
| 5 | A worker crashes half-way | It resumes; no certificate is missing or duplicated | Planned | `services/issuance` |
| 6 | The approval service is down for 10 minutes | Verification keeps answering; no event is lost | Planned | `services/verification` |
| 7 | A certificate is cancelled | Verify shows it as cancelled; partners are notified, even after their own downtime | Planned | `services/issuance`, `services/verification` |
| 8 | A certificate is corrected | The replacement is valid; the old one shows "replaced by" the new number | Planned (API only) | `services/issuance` |
| 9 | An officer goes on leave | Their queue is handed over or escalated before deadlines | Planned (stub) | `services/workflow` |
| 10 | A partner checks 1,000 numbers at once | One result per number; a per-client rate limit | Planned | `services/verification` |
| 11 | Verification data is lost | Rebuilt from events with the same answers | Planned (partial) | `services/verification` |

### 1.3 "Must never happen" and what is meant to stop it

| Must never happen | Guard (planned) | Status |
|---|---|---|
| Someone acts outside their assigned step, or as someone else | Signed JWT with role and district; workflow checks the step and returns `403 FORBIDDEN` | Planned |
| A handover that has ended is still used | Delegation with an end time, checked on every decision | Planned (stub) |
| Two valid certificates for one candidate and course, or two certificates sharing a number | Database unique constraints on the certificate number and on one `VALID` certificate per candidate and course | Planned |
| An ineligible candidate is certified | Issuance issues only candidates marked eligible under the recorded rule version. The contract has no override path yet. | Planned |
| A cancelled or replaced certificate is shown as genuine | Verification's own status table, updated from cancel and replace events | Planned |
| Events are lost or processed twice after a restart | Transactional outbox in every producer; inbox table with `UNIQUE(consumer, event_id)` in every consumer | Planned |
| A stranger reads another candidate's data | Public verify returns a masked name only; partner API needs a key; centres see only their own batches | Planned |
| A decision cannot be traced to who, when and which rule version | Every decision stored with the actor, the time and the rule version | Planned |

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
- **Simulators** stand in for WhatsApp, SMS and partner systems, which the brief does not provide. They can be told to fail, time out, slow down or go offline.

---

## 3. Service boundaries

Every service owns one Postgres schema with its own database user. No service reads another service's tables; they share facts only through events.

| Service | Port | Owns (schema) | Publishes | Reads stream |
|---|---|---|---|---|
| identity | 4000 | `identity`: users, roles | none | none |
| batch | 4001 | `batch`: courses, versioned rules, batches, candidates and their eligibility | `RuleVersionPublished`, `BatchSubmitted` | `diva.events.workflow` |
| workflow | 4002 | `workflow`: approval stages, officer votes, audit trail, delegations | `BatchReturned`, `BatchRejected`, `BatchDistrictApproved`, `BatchApproved` | `diva.events.batch` |
| issuance | 4003 | `issuance`: certificates, signing, delivery attempts | `CertificateIssued`, `CertificateDelivered`, `CertificateDeliveryFailed`, `CertificateCancelled`, `CertificateReplaced` | `diva.events.batch`, `diva.events.workflow` |
| verification | 4004 | `verification`: certificate status read model, partner keys | none (sends partner webhooks) | `diva.events.issuance` |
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
| **Drizzle ORM** | Partial unique indexes (one valid certificate per candidate and course) and `SELECT ... FOR UPDATE` (two officers approving at once) are first-class. Prisma would need raw SQL migrations for both. | — |
| **Libraries fixed at the start** | Six build sessions working in parallel would otherwise clash on the lock file at every merge. | Any new library needs the team's approval. |

---

## 5. Quick start

> **Not ready yet.** The Docker Compose file and the seed script are being built. This section will list the exact commands once they are merged and checked from a fresh clone. Full steps for Windows, macOS and Linux will be in [docs/SETUP.md](docs/SETUP.md).

**Stack:** React + Vite · Node + Express + TypeScript · PostgreSQL · Drizzle ORM · Redis (Streams + BullMQ) · Vitest + Supertest.

**Service ports:** web 5173 · identity 4000 · batch 4001 · workflow 4002 · issuance 4003 · verification 4004 · simulators 4090 · Postgres 5432 · Redis 6379. The full Docker Compose stack is planned to expose only the web app (5173) and verification (4004) to your machine.

**Demo credentials:** added here when the seed data is merged. All sample people, phone numbers and keys in this repo are fake.

---

## 6. How we used AI

> **Draft, wording to be confirmed by the team.**

DIVA was built during the hackathon with Claude Code (Anthropic) as the coding assistant. A lead session and five department sessions, each in its own git worktree, wrote most of the code, tests and documentation from a shared contract. The team chose the architecture and every library, reviewed and merged each branch, and ran the tests and the demo.

**Team:** TBD.

---

## 7. Repository layout

```
apps/web/              React + Vite app (centre, officers, state office, public verify page)
packages/contracts/    the shared contract: events, HTTP shapes, ports, limits
packages/platform/     shared library: database, outbox/inbox, relay, consumer, auth, logging
services/identity/     login and JWTs
services/batch/        CSV upload, versioned rules, eligibility
services/workflow/     two-officer district approval, state approval, audit
services/issuance/     certificates, signing, WhatsApp/SMS delivery
services/verification/ public verify, partner API, partner webhooks
services/simulators/   fake WhatsApp, SMS and partner receiver
docs/                  setup, deployment plan, API, events
```

## License

See [LICENSE](LICENSE).
