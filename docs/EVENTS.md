# Event catalogue

Every event DIVA services exchange is listed here. The source of truth is [`packages/contracts/src/events.ts`](../packages/contracts/src/events.ts) (payload schemas) and [`packages/contracts/src/config.ts`](../packages/contracts/src/config.ts) (streams and subscriptions). If this page and the code disagree, the code is right; please open an issue.

## 1. How events travel

```mermaid
flowchart LR
  B["batch"] -- outbox + relay --> SB[("diva.events.batch")]
  WF["workflow"] -- outbox + relay --> SW[("diva.events.workflow")]
  IS["issuance"] -- outbox + relay --> SI[("diva.events.issuance")]
  SB --> WF
  SB --> IS
  SW --> B
  SW --> IS
  SI --> V["verification"]
```

| Stream | Producer | Consumer groups (one per consuming service) |
|---|---|---|
| `diva.events.batch` | batch | workflow, issuance |
| `diva.events.workflow` | workflow | batch, issuance |
| `diva.events.issuance` | issuance | verification |

identity, verification and the simulators publish no events. Every consumer group receives **every** event on its stream. Each service registers handlers only for the types it needs; any other type is acknowledged and ignored. A consumer group starts from the beginning of its stream, so events published before a service first started are processed too.

## 2. Delivery guarantees

Delivery is **at least once**: after a crash or a restart, an event can arrive again. Every service follows four rules (from the top of `events.ts`) so that each event still has exactly one effect. The shared library [`packages/platform`](../packages/platform/src) provides the outbox, the relay, the inbox and the retries (rules 1, 2 and 4); the version guard (rule 3) is up to each service's handlers.

1. **Outbox, never direct publish.** A producer writes the event into its own `outbox` table in the same database transaction as the state change. A relay, a loop inside the producing service, copies outbox rows to the Redis Stream. If the service crashes before commit, neither the change nor the event exists; if it crashes after commit, the relay publishes the event when it comes back.
2. **Inbox dedupe.** A consumer inserts `(consumer, event_id)` into its own `inbox` table in the same transaction as its state change. `UNIQUE(consumer, event_id)` turns a repeat delivery into a no-op.
3. **Version guard.** Each event carries `aggregate_version`, a sequence number per batch or per certificate set by the producer. A consumer applies an event to a row only if its version is greater than the version already stored for that aggregate, then stores the new version. An old event arriving late changes nothing.
4. **Retry until ready.** If a handler throws, or an event it depends on has not arrived yet, the transaction rolls back and the event stays unacknowledged. The consumer tries it again about every 2 seconds, with no attempt limit. Events left unacknowledged by a crashed consumer are taken over by another once they have been idle for 30 seconds. Events on **different** streams have no ordering between them: `BatchApproved` (workflow stream) can arrive before the `BatchSubmitted` (batch stream) it approves.

**Events that can never be valid** (not JSON, a broken envelope, or a payload that fails its schema for a type the service handles) are not retried and not dropped: the consumer copies them to the dead-letter stream `diva.events.dead` with the reason, logs an error and acknowledges the original.

Retry *work* that talks to the outside world (WhatsApp/SMS delivery, partner webhooks) runs on BullMQ queues, not on the streams: `diva.delivery` (issuance) and `diva.partner-webhooks` (verification).

## 3. The envelope

Every event has the same envelope. The `payload` is one of the schemas below, picked by `type`.

| Field | Type | Meaning |
|---|---|---|
| `event_id` | UUID | Unique per event. Consumers dedupe on it. |
| `type` | string | One of the event names below. |
| `aggregate_id` | string | The `batchId` or `certificateId` the event is about; the `courseId` for `RuleVersionPublished`. |
| `aggregate_version` | positive integer | Sequence number per aggregate, set by the producer (for `RuleVersionPublished`, the rule version). |
| `occurred_at` | ISO 8601 date-time | When the producer wrote the event to its outbox (database time). |
| `correlation_id` | string | Carried from the HTTP request that started the chain (`x-correlation-id`), so one request can be followed through every service's logs. |
| `producer` | `identity` · `batch` · `workflow` · `issuance` · `verification` · `simulators` | The service that wrote it. |
| `payload` | object | The event's fields. Producers validate it before writing to the outbox; consumers validate it on read, for the types they handle. |

## 4. Events

### batch → `diva.events.batch`

#### `RuleVersionPublished`
A new rule version for a course: published by a state officer, or version 1 when a course is first seeded. Old decisions keep the version they were made under.

| Field | Type | Notes |
|---|---|---|
| `courseId` | string | |
| `ruleVersionId` | string | |
| `version` | positive integer | 1, 2, 3 … per course |
| `rules.minAttendancePct` | number 0–100 | |
| `rules.minMarks` | number ≥ 0 | |
| `publishedBy` | string | user id, or `"seed"` for a seeded course |

#### `BatchSubmitted`
A centre submitted (or resubmitted) a batch. Sent on the first submit and on every resubmit, with a higher `aggregate_version` each time. **It replaces the candidate list**; it is not a delta.

| Field | Type | Notes |
|---|---|---|
| `batchId` | string | |
| `centreId` | string | |
| `district` | string | |
| `courseId`, `courseName` | string | |
| `ruleVersionId` | string | the rule version every decision below was made under |
| `ruleVersion` | positive integer | |
| `candidates[]` | array of candidate decisions | see below |
| `submittedBy` | string | user id |

Each candidate decision:

| Field | Type | Notes |
|---|---|---|
| `candidateId` | string | stable id from the centre's sheet, e.g. the enrolment number |
| `fullName` | string | |
| `phone` | string | E.164, e.g. `+919800000001` (sample data only) |
| `attendancePct` | number | |
| `marks` | number | |
| `eligible` | boolean | |
| `reasons[]` | string array | empty when eligible, e.g. `"attendance 62% < 75% (rule v2)"` |

### workflow → `diva.events.workflow`

`stage` is one of `DISTRICT`, `QUALITY`, `STATE`.

#### `BatchReturned`
Sent back to the centre, which can resubmit it; the same rows are then decided again under the current rules. Corrected data goes in as a new upload.

| Field | Type |
|---|---|
| `batchId` | string |
| `stage` | stage |
| `reason` | string |
| `by` | string (user id) |

#### `BatchRejected`
Rejected for good. Same fields as `BatchReturned`.

#### `BatchDistrictApproved`
The district quorum was reached: two distinct district officers approved (`LIMITS.districtQuorum = 2`).

| Field | Type |
|---|---|
| `batchId` | string |
| `approverIds[]` | string array |

#### `BatchApproved`
Final approval by the state office. **It is the only workflow event issuance acts on** (it also keeps the candidate list from `BatchSubmitted`).

| Field | Type | Notes |
|---|---|---|
| `batchId` | string | |
| `submissionVersion` | positive integer | the `aggregate_version` of the `BatchSubmitted` that was approved. Issuance issues only once it holds that exact candidate list; until then it throws, so the event is retried (rule 4). |
| `districtApproverIds[]` | string array | |
| `stateApproverId` | string | |

### issuance → `diva.events.issuance`

#### `CertificateIssued`

| Field | Type | Notes |
|---|---|---|
| `certificateId` | string | |
| `certificateNumber` | string | format `DIVA-<year>-<6 digits>`, e.g. `DIVA-2026-000123` |
| `candidateId` | string | |
| `holderName` | string | |
| `courseId`, `courseName` | string | |
| `batchId` | string | |
| `ruleVersionId` | string | the rule version the candidate was judged eligible under |
| `issuedAt` | ISO 8601 date-time | |
| `credentialJws` | string | compact JWS signed with EdDSA (Ed25519). Its payload is the nine fields above it: not `credentialJws` itself, and not `replaces`. |
| `replaces` | string, optional | the `certificateNumber` this one replaces (corrections) |

#### `CertificateDelivered`

| Field | Type |
|---|---|
| `certificateId` | string |
| `channel` | `whatsapp` or `sms` |
| `attempts` | positive integer |

#### `CertificateDeliveryFailed`
Every channel and retry was used up. The state office can then re-send, after which a new `CertificateDelivered` or `CertificateDeliveryFailed` follows.

| Field | Type |
|---|---|
| `certificateId` | string |
| `attempts` | positive integer |
| `lastError` | string |

#### `CertificateCancelled`

| Field | Type |
|---|---|
| `certificateId` | string |
| `certificateNumber` | string |
| `reason` | string |
| `cancelledBy` | string (user id) |

#### `CertificateReplaced`
A correction: the old certificate now points to the new one.

| Field | Type |
|---|---|
| `certificateId`, `certificateNumber` | string (the old certificate) |
| `replacedByCertificateId`, `replacedByNumber` | string (the new certificate) |
| `reason` | string |

## 5. Event to receiver map

Who **receives** each event follows from the stream subscriptions above. The last column lists the services that register a handler for it in the code on `main`; the others acknowledge and ignore it.

| Event | Stream | Received by | Acted on by |
|---|---|---|---|
| `RuleVersionPublished` | batch | workflow, issuance | none yet |
| `BatchSubmitted` | batch | workflow, issuance | workflow, issuance |
| `BatchReturned` | workflow | batch, issuance | batch |
| `BatchRejected` | workflow | batch, issuance | batch |
| `BatchDistrictApproved` | workflow | batch, issuance | batch |
| `BatchApproved` | workflow | batch, issuance | batch, issuance |
| `CertificateIssued` | issuance | verification | verification |
| `CertificateDelivered` | issuance | verification | none |
| `CertificateDeliveryFailed` | issuance | verification | none |
| `CertificateCancelled` | issuance | verification | verification |
| `CertificateReplaced` | issuance | verification | verification |
