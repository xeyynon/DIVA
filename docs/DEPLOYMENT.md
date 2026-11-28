# Production deployment and scaling plan

This is a **plan**. DIVA has not been deployed to production or load-tested. Every figure below is one of three things, and says which:

- **Given**: stated in the brief.
- **Measured**: a small single-process timing run on one laptop (method in [section 3](#3-what-was-measured)).
- **Assumed**: an estimate. Check it with a load test or a supplier quote before relying on it.

Statements about the current code are marked **Today**; they come from reading the code on `main`, not from running it under load. The [requirements note](../README.md#1-requirements-note) says what has been tested.

## Contents
1. [Load to carry](#1-load-to-carry) · 2. [Architecture and hosting](#2-architecture-and-hosting) · 3. [What was measured](#3-what-was-measured) · 4. [Peak hour: approvals, certificates, messages](#4-peak-hour-approvals-certificates-messages) · 5. [Verification and partners](#5-verification-and-partners) · 6. [Scaling and bottlenecks](#6-scaling-and-bottlenecks) · 7. [Backlog recovery](#7-backlog-recovery) · 8. [Failures](#8-failures) · 9. [Protecting the partner and public APIs](#9-protecting-the-partner-and-public-apis) · 10. [Certificate storage and access](#10-certificate-storage-and-access) · 11. [Monitoring and alerting](#11-monitoring-and-alerting) · 12. [Monthly cost](#12-monthly-cost) · 13. [Work needed before production](#13-work-needed-before-production)

---

## 1. Load to carry

| Load (**given**) | Rate it means (arithmetic) |
|---|---|
| 200,000 registered users, about 20,000 active a day | see below |
| 800 batches approved in a peak hour | 800 / 3,600 = **0.22 batches/s** |
| 60,000 PDFs and 60,000 messages in that hour | 60,000 / 3,600 = **16.7 per second**; 60,000 / 800 = 75 per batch |
| About 50 partner portals | |
| Up to 2,000,000 verification lookups a day, in bursts | 2,000,000 / 86,400 = **23/s** on average |

The programme trains about 12,000 people a month (**given**), so the peak hour is five months of certificates at once. The plan sizes for the peak and costs the ordinary month.

**Signed-in traffic (assumed):** 20 API requests per active user per day, spread over 10 hours, with peaks 5 times the average. 20,000 × 20 = 400,000 requests; / 36,000 s = 11/s; × 5 = **about 56/s**. This is small beside verification. **Logins:** if all 20,000 sign in within one hour, that is 5.6/s; at an assumed 50 ms of password hashing each, 0.28 of a CPU core.

---

## 2. Architecture and hosting

```mermaid
flowchart TB
  U["Staff, public, employers"] --> E["CDN, web firewall, load balancer"]
  P["Partner portals"] --> E
  E --> WEB["Static web app"]
  E --> API["identity, batch, workflow, issuance<br/>2-3 containers each"]
  E --> VER["verification<br/>5 containers"]
  API --> PG1[("Core Postgres<br/>primary + standby")]
  VER --> PG2[("Verification Postgres<br/>primary + read replica")]
  API --> R[("Redis with replica<br/>streams, queues")]
  VER --> R
  R --> W["Delivery workers"]
  W --> M["WhatsApp and SMS providers"]
  VER --> P
```

| Part | Production choice |
|---|---|
| Services | One container image per service on a managed container platform, in one region near the users, spread over at least two availability zones |
| Web app | Static files on a CDN. A reverse proxy maps `/api/...` to each service (in development the web dev server does this) |
| Databases | Managed Postgres with automatic failover and point-in-time recovery. **Verification gets its own database server**, so an outage of the core database does not stop lookups |
| Broker | Managed Redis with a replica and append-only persistence |
| Secrets | A secrets manager for database passwords, the token secret and the signing key |
| Releases | Database migrations run before new containers take traffic; rolling updates |

**Today:** `docker compose` runs one Postgres server with a schema and database user per service, and one Redis with `appendfsync always`. That separates data ownership but **not** failure: if that Postgres stops, every service stops, verification included.

---

## 3. What was measured

Node 20.20.2, AMD Ryzen 9 5900HS, one process, other programs running, 3 runs of 3,000 signatures and checks and 200 PDFs each. The PDF timing uses the repository's own renderer (`services/issuance/src/pdf.ts`). No database or network was involved. These show CPU cost only; they are **not** service throughput.

| Operation | Measured |
|---|---|
| Sign one credential (Ed25519, `jose`) | 0.10 – 0.12 ms |
| Check one signature | 0.15 – 0.19 ms |
| Render one certificate PDF with its QR code (the designed landscape page) | 24 – 27 ms, 9.8 KB; 36 – 50 ms while tests were running on the same machine |
| Signed credential (JWS) size | 653 bytes |
| `CertificateIssued` event | 1,320 bytes |
| `CertificateDelivered` event | 377 bytes |
| `BatchSubmitted` event with 75 candidates | 11,351 bytes |

Sample names were short; real events will be somewhat larger.

---

## 4. Peak hour: approvals, certificates, messages

### CPU
- Signing: 60,000 × 0.12 ms = **7 seconds** of one core. Not a constraint.
- PDFs: 60,000 × 30 ms (**assumed**, a little above the quiet measurement) = **30 core-minutes** for the whole peak hour; 50 core-minutes at the busy-machine figure.

**Today** a PDF is not generated in advance: issuance renders it when the holder presses **Download PDF** on their page, and stores nothing. Each opening of that page also builds a QR code (not timed separately). The work therefore spreads over however long candidates take to open their messages; even if all downloaded within the hour, 16.7/s × 30 ms is half of one core. Rendering shares a process with the issuance API, so at higher load it belongs in its own containers. If the programme needs all 60,000 files produced within the hour, 2 render workers finish in 15 minutes.

### Messages
Calls in flight = rate × provider response time. At 16.7/s:

| Provider response time (**assumed**) | Calls in flight needed | Workers at 10 concurrent calls each |
|---|---|---|
| 0.5 s | 8.4 | 1 |
| 2 s | 33 | 4 |

**Plan: 4 delivery workers** (40 calls in flight), which keeps up even at 2 s. The provider contract must allow well over 17 messages a second; the plan **assumes** a limit of 50/s. **Today:** one attempt tries WhatsApp, then SMS, with a 5 s timeout each; a worker runs 10 at once.

### Event pipeline
| Stage | Assumed cost | Capacity per instance | Needed at peak |
|---|---|---|---|
| Relay (outbox to stream), publishes one row at a time | 5 ms per event | 200 events/s | about 33/s from issuance (issued + delivered) |
| Issuance consumer, one batch per event | 75 × (0.12 ms signing + 5 ms writes) ≈ 0.4 s | 2.5 batches/s | 0.22 batches/s |
| Verification consumer | 10 ms per event | 100 events/s | about 33/s |

Each consumer process handles one event at a time (**Today**, `packages/platform`), so capacity grows by adding instances to the same consumer group.

### Database
Roughly 10–12 row writes per certificate across issuance and verification (**assumed**) × 16.7/s ≈ **200 writes/s**.

**Connections:** each process may open up to 10 (the Postgres client's default). The planned 18 processes could open 180, above Postgres's usual default limit of 100. Raise the limit or add a connection pooler. A pooler must be tested first: each service sends its schema as a connection start-up option, which a transaction-mode pooler may refuse. The database role already has the same setting, so the option could be dropped.

---

## 5. Verification and partners

### Burst sizing (**assumed**)
A quarter of the day's lookups in the busiest hour: 500,000 / 3,600 = 139/s. Short spikes 5 times that: 695/s. **Design for 1,000 lookups a second.**

| Resource | At 1,000 lookups/s |
|---|---|
| Containers | 5: four at an **assumed** 250 lookups/s each (must be load-tested) plus one spare |
| CPU for signature checks | 1,000 × 0.19 ms = 0.19 of a core |
| Database reads | one primary-key read per single lookup; a bulk call reads all its numbers in one query |
| Network | 2,000,000 × 0.5 KB (**assumed** response with headers) = 1 GB a day, about 30 GB a month |

**A 1,000-number bulk call** checks signatures one after another: 1,000 × 0.19 ms ≈ **0.2 s of CPU**, plus one read and one write of up to 1,000 rows recording what the partner checked. That record grows to at most 50 partners × 144,000 certificates a year = **7.2 million rows a year**.

Cancellations must show at once, so lookup responses are not cached (`cache-control: no-store`) (**Today**). Read replicas can serve public lookups; replica delay then adds to how long a cancellation takes to show. Partner calls also write, so they use the primary.

### The current partner rate limit is too generous
The limit counts **requests**: a burst of 20, then 10 a second, whatever each holds (**Today**). So 50 partners × 10 requests/s × 1,000 numbers = **500,000 numbers a second** is allowed, 500 times the design load, and about 95 cores of signature checks.

**Before production, count numbers instead.** Proposed per partner: capacity 5,000 numbers, refill 20 a second. Together the 50 partners then cannot exceed 1,000/s for long, and each can still use 20 × 86,400 = 1.7 million a day, over 40 times an even share (40,000). This needs a code change: today the cost per request is fixed at 1.

---

## 6. Scaling and bottlenecks

| Component | Scales by | Safe to run several? | Limit reached first |
|---|---|---|---|
| identity | more containers | yes, holds no session | password hashing CPU |
| batch, workflow | more containers | yes: row locks and unique constraints decide races; batch migrations take a database lock | core database |
| Outbox relay | runs inside each producer | yes: rows are claimed with `FOR UPDATE SKIP LOCKED`; order across instances is not guaranteed, which is why events carry versions | one-at-a-time publishing |
| Consumers | more instances in the group | duplicates are dropped by the inbox; handlers must tolerate out-of-order events | one event at a time per process |
| Delivery workers | more workers | yes (**Today**): one job per certificate and the database row is the source of truth | provider rate limit |
| Verification | more containers, read replica | yes: the rate-limit bucket lives in Redis (**Today**) | database, partner writes |
| Redis | larger node; later, split streams and queues across instances | one primary writes | memory, then single-thread throughput |
| Postgres | larger node, replicas, then a server per service | one primary writes | connections, then write volume |

### Storage that grows
**Today** no stream, outbox or inbox is ever trimmed.

- **Redis streams:** about 1,320 + 377 + 11,351 / 75 ≈ **1.85 KB of events per certificate**. Doubled for Redis overhead (**assumed**): about 220 MB for a peak hour, 530 MB for an ordinary year (144,000 certificates). Redis runs with `noeviction`, so a full instance refuses writes.
- **What must be kept:** state is rebuilt from events. **Today** the rebuild tool replays the issuance **stream** from its first entry, and replaces verification's answers with what it finds. It refuses to run on an empty stream, but **it cannot tell that a stream is incomplete**: rebuilding from a trimmed or partly lost stream would drop certificates.
- **Plan:** outbox rows are the permanent record and are never deleted (about 1.85 KB per certificate, 270 MB a year; move old rows to cheaper storage). The batch and workflow streams may be trimmed after 7 days, never beyond the slowest consumer group. **Do not trim the issuance stream** until rebuild reads from the issuance outbox instead; until then size Redis for it (1,320 + 377 bytes, doubled: about 0.5 GB for each ordinary year). Inbox rows may be removed after 90 days, and then nothing older than that is replayed.

---

## 7. Backlog recovery

Example: **issuance is down for the whole peak hour.** Approvals continue, and 800 `BatchApproved` events wait in the stream. Nothing needs to be re-sent by hand. After restart (all rates from [section 4](#4-peak-hour-approvals-certificates-messages), **assumed**):

| Step | Work | Time |
|---|---|---|
| Issue certificates | 800 batches × 0.4 s | about 5 minutes on one instance, 3 on two |
| Publish 60,000 `CertificateIssued` | at 200/s per relay | about 5 minutes on one relay |
| Update verification | 60,000 at 100/s per instance | 10 minutes on one instance; with five, the relay sets the pace |
| Send messages, 4 workers | 20/s at 2 s response | **50 minutes** |
| | 80/s at 0.5 s, held to the provider's 50/s | 20 minutes |

Messages are the slowest step, set by the provider. To drain faster: add workers up to the provider's limit.

**New work arriving during recovery** reduces the spare capacity: at another full peak (16.7/s), 20/s of sending leaves only 3.3/s to clear the backlog. Run 8 workers during recovery.

---

## 8. Failures

| What fails | What happens | Recovery |
|---|---|---|
| **Redis unavailable** | Approvals and uploads still succeed: events wait in the outbox. Consumers, delivery and webhooks pause. Public lookups keep answering from the database, but **a cancellation made now shows only after Redis returns**. The partner API answers `503` quickly, because it cannot check the rate limit (**Today**) | Automatic: relays retry, consumers reconnect |
| **Redis data lost** | Streams and queued jobs are gone. Delivery and webhook jobs are re-created from database rows (**Today**). Events already marked as published but not yet consumed are missing | Replay from each producer's outbox: set `published_at` to `NULL` for rows since before the loss (**all** issuance rows, so that the stream is complete again before any rebuild). Consumers drop repeats through the inbox and consumer groups are re-created. **This procedure has not been tested** |
| **Redis memory full** | Publishing is refused; events stay in the outbox | Trim streams or enlarge the node |
| **Cache** | There is no separate cache. Redis holds streams, job queues and rate-limit buckets | as above |
| **A service crashes while handling an event** | Its transaction rolls back; the event stays pending and another instance takes it after 30 s | Automatic |
| **An event that can never be valid** | Moved to the dead-letter stream `diva.events.dead` | A person inspects it |
| **Approval services down** | Verification is unaffected: it holds its own data. Events wait | Automatic |
| **Core database down** | Core services answer `503`. In production verification keeps working on its own database | Fail over to the standby |
| **Verification database down** | Lookups fail. Certificates are still issued; events wait | Fail over. If the certificate answers are lost, `npm run rebuild -w @diva/verification` replays the issuance stream (**Today**; integration test "scenario 11" in `services/verification/test`). Partner keys, partner check records and webhook history are **not** rebuilt this way: restore them from backup |
| **WhatsApp down** | SMS is used (**Today**) | Automatic |
| **Both message providers down** | **Weak today:** a certificate is marked `FAILED` after 5 attempts, with waits of 1, 2, 4 and 8 s. That is about 15 s if calls fail at once, or about 65 s if they time out. The state office can re-send one certificate at a time; there is no bulk or automatic re-send | Before production: pause the queue while a provider is failing, retry over hours, and add a bulk re-send |
| **A partner's endpoint down** | Webhooks retry for about 24 hours: 300 attempts, delays doubling from 2 s to at most 5 minutes (**Today**) | A `FAILED` notice is kept; `services/verification/scripts/requeue-webhooks.ts` queues it again (**Today**) |

**Health checks:** `/health` always answers `status: "ok"` while the process runs, and reports `db` and `redis` separately. A load balancer or alert must read those two fields. Do not restart containers merely because Redis is down.

---

## 9. Protecting the partner and public APIs

| Control | State |
|---|---|
| API keys stored only as SHA-256 hashes | **Today** |
| Rate limit per partner, shared by all instances, `429` with `Retry-After` | **Today** (see the sizing gap in [section 5](#5-verification-and-partners)) |
| At most 1,000 numbers per call; JSON bodies at most 1 MB | **Today** |
| Webhooks signed with HMAC-SHA256 and a timestamp; redirects not followed | **Today** |
| PDF only with that certificate's random download token; certificate lists limited to what the caller may see | **Today** |
| **Per-address limit on the public `GET /verify`** | **Not built.** Needed: certificate numbers are sequential, so anyone can walk them and collect masked names and courses. Start at 10/s per address at the firewall (**assumed**) |
| TLS, web firewall, request logging at the edge | plan |
| Key issue, rotation and revocation for partners | not built |
| Webhook addresses: HTTPS only, private network addresses refused | not built |

---

## 10. Certificate storage and access

- **The credential** is a signed JSON document (about 650 bytes), stored by issuance and copied into verification's table. Verification shows nothing as valid unless the signature checks out (**Today**).
- **Signing key:** today an environment variable. In production, a secrets manager or a key service, with access limited to issuance. Verification needs only the public key.
- **Key rotation:** every signature carries a key id. Before rotating, verification must accept several public keys at once; today it is configured with one.
- **PDFs (Today):** rendered on request from the issuance database and not stored, so a cancelled or replaced certificate prints as not valid. Keep this in production: nothing to store, nothing stale. Two limits: no PDF while issuance is down (verification is unaffected), and the built-in fonts cover Western European characters only; other names are replaced by a note to see the online certificate, until a font covering them is embedded. If files must be archived: private object storage with short-lived links; 9.8 KB each is about 1.4 GB a year, 0.6 GB for a peak hour.
- **Download access (Today):** the message links to the holder's own page, and that page and the PDF need a random token; the number alone opens nothing. The state office also receives the link, to show or re-send it. The holder's page and the PDF need issuance to be up; public verification does not.
- **Personal data:** names and phone numbers are in the databases and inside events. Encrypt at rest, restrict database access per service, trim events as in [section 6](#6-scaling-and-bottlenecks), and set the retention period with the programme.
- **Backups:** point-in-time recovery for both databases, with a restore rehearsed every quarter (**proposed**).

---

## 11. Monitoring and alerting

**Today:** one JSON log line per event of interest, with a correlation id that follows a request across services; `/health` on each service. Metrics, dashboards and alerts are **not built**.

Starting thresholds (**assumed**; tune on real traffic):

| Watch | How | Page someone when |
|---|---|---|
| Outbox delay | age of the oldest row where `published_at IS NULL`, per producer | over 60 s |
| Consumer backlog | pending and unread entries per consumer group (`XPENDING`, `XINFO GROUPS`) | oldest over 5 minutes |
| Dead-letter stream | `XLEN diva.events.dead` | any new entry |
| Delivery | queue depth; share of certificates `FAILED`; share falling back to SMS | failures over 1% in 10 minutes |
| Webhooks | `FAILED` notices; oldest `PENDING` | any `FAILED` |
| Lookups | requests per second, 95th percentile time, error rate | p95 over 500 ms or errors over 1% for 5 minutes |
| Rate limiting | `429` share per partner | tell the partner, do not page |
| Dependencies | `db` and `redis` in `/health` | `down` for 1 minute |
| Redis | memory used, persistence errors | memory over 70% |
| Postgres | connections, replica delay, disk | connections over 80%; replica delay over 30 s |
| Synthetic check | look up one known certificate every minute | two failures in a row |

---

## 12. Monthly cost

**All prices are assumed round figures, not quotes; no supplier's price list was checked.** They are meant to show where the money goes.

| Item | Basis | US$ / month |
|---|---|---|
| Containers | 18 × (0.5 vCPU, 1 GB) at 18 each: identity 2, batch 3, workflow 2, issuance 2, delivery workers 4, verification 5 | 324 |
| Core Postgres | 4 vCPU, 16 GB, with standby | 350 |
| Verification Postgres | primary and read replica | 250 |
| Redis | 2 GB with replica | 120 |
| Load balancer, CDN, web firewall | | 100 |
| Storage, backups, network | | 50 |
| Logs and monitoring | | 120 |
| **Infrastructure** | | **1,314** |
| WhatsApp | 12,000 certificates × 0.01 | 120 |
| SMS fallback | 20% of 12,000 = 2,400 × 0.02 | 48 |
| **Total** | | **about 1,480** |

- One extra peak hour of 60,000 messages costs about 60,000 × 0.01 + 12,000 × 0.02 = **US$ 840** at the same assumed prices.
- Message prices vary widely by country and provider. At 5 times these prices, the ordinary month adds about US$ 670.
- Savings: run delivery workers and spare containers only when queues or traffic need them.

---

## 13. Work needed before production

In priority order:

1. Count the partner rate limit in numbers, and limit public lookups per address.
2. Make delivery survive a provider outage: pause, retry for hours, re-send in bulk.
3. Give verification its own database server.
4. Make rebuild read from the issuance outbox, then archive and trim; write and rehearse the replay procedure.
5. Metrics and the alerts in section 11.
6. Load tests to replace every **assumed** capacity figure, starting with lookups per container and the relay.
7. Connection pooling, secrets manager, key rotation, partner key management.
8. Embed a font that covers local scripts in the certificate PDF.
