// Event catalogue. Every event travels in the same envelope. Only the lead edits this file.
//
// Delivery is at-least-once. Every consumer MUST:
//  1. record (consumer, event_id) in its own inbox table in the SAME transaction as its state change
//     (UNIQUE(consumer, event_id) makes a duplicate a no-op);
//  2. tolerate out-of-order events: apply an event to a row only if event.aggregate_version is greater
//     than the version already stored for that aggregate (store it);
//  3. never publish directly: write to its own outbox table in the same transaction, a relay publishes.
//  4. if a handler throws (or a prerequisite event has not arrived yet), the transaction rolls back and the
//     event stays unacked; consume() reclaims and retries it later. Events on DIFFERENT streams have no
//     ordering guarantee between them (e.g. BatchApproved can arrive before the BatchSubmitted it approves).
import { z } from 'zod';
import { SERVICES } from './config';

export const Envelope = z.object({
  event_id: z.string().uuid(),
  type: z.string(),
  aggregate_id: z.string(), // batchId or certificateId
  aggregate_version: z.number().int().positive(), // per-aggregate sequence, set by the producer
  occurred_at: z.string().datetime(),
  correlation_id: z.string().min(1), // carried from the HTTP request that started the chain
  producer: z.enum(SERVICES),
  payload: z.unknown(),
});
export type Envelope = z.infer<typeof Envelope>;

// ---------- batch service (stream diva.events.batch) ----------

export const RuleSet = z.object({
  minAttendancePct: z.number().min(0).max(100),
  minMarks: z.number().min(0),
});
export type RuleSet = z.infer<typeof RuleSet>;

export const RuleVersionPublished = z.object({
  courseId: z.string(),
  ruleVersionId: z.string(),
  version: z.number().int().positive(),
  rules: RuleSet,
  publishedBy: z.string(),
});

export const CandidateDecision = z.object({
  candidateId: z.string(), // stable id from the centre's sheet (e.g. enrolment number)
  fullName: z.string(),
  phone: z.string(), // E.164, e.g. +919800000001 (sample data only)
  attendancePct: z.number(),
  marks: z.number(),
  eligible: z.boolean(),
  reasons: z.array(z.string()), // empty when eligible; e.g. "attendance 62% < 75% (rule v2)"
});
export type CandidateDecision = z.infer<typeof CandidateDecision>;

/** Sent on first submit and on every resubmit (aggregate_version increases). Replaces the candidate list. */
export const BatchSubmitted = z.object({
  batchId: z.string(),
  centreId: z.string(),
  district: z.string(),
  courseId: z.string(),
  courseName: z.string(),
  ruleVersionId: z.string(),
  ruleVersion: z.number().int().positive(),
  candidates: z.array(CandidateDecision),
  submittedBy: z.string(),
});

// ---------- workflow service (stream diva.events.workflow) ----------

export const Stage = z.enum(['DISTRICT', 'QUALITY', 'STATE']);

export const BatchReturned = z.object({ batchId: z.string(), stage: Stage, reason: z.string(), by: z.string() });
export const BatchRejected = z.object({ batchId: z.string(), stage: Stage, reason: z.string(), by: z.string() });
export const BatchDistrictApproved = z.object({ batchId: z.string(), approverIds: z.array(z.string()) });
/** Final approval by the state office. Issuance acts on this one only. */
export const BatchApproved = z.object({
  batchId: z.string(),
  // aggregate_version of the BatchSubmitted that was approved. Issuance issues only once it holds that
  // exact candidate list; until then it throws so the event is retried (rule 4 above).
  submissionVersion: z.number().int().positive(),
  districtApproverIds: z.array(z.string()),
  stateApproverId: z.string(),
});

// ---------- issuance service (stream diva.events.issuance) ----------

export const CertificateIssued = z.object({
  certificateId: z.string(),
  certificateNumber: z.string(),
  candidateId: z.string(),
  holderName: z.string(),
  courseId: z.string(),
  courseName: z.string(),
  batchId: z.string(),
  ruleVersionId: z.string(),
  issuedAt: z.string().datetime(),
  credentialJws: z.string(), // compact JWS, EdDSA (Ed25519); payload = the fields above minus credentialJws
  replaces: z.string().optional(), // certificateNumber this one replaces (corrections)
});

export const CertificateDelivered = z.object({
  certificateId: z.string(),
  channel: z.enum(['whatsapp', 'sms']),
  attempts: z.number().int().positive(),
});
export const CertificateDeliveryFailed = z.object({
  certificateId: z.string(),
  attempts: z.number().int().positive(),
  lastError: z.string(),
});
export const CertificateCancelled = z.object({
  certificateId: z.string(),
  certificateNumber: z.string(),
  reason: z.string(),
  cancelledBy: z.string(),
});
export const CertificateReplaced = z.object({
  certificateId: z.string(),
  certificateNumber: z.string(),
  replacedByCertificateId: z.string(),
  replacedByNumber: z.string(),
  reason: z.string(),
});

/** type string -> payload schema. Producers validate before writing to the outbox; consumers validate on read. */
export const EVENT_SCHEMAS = {
  RuleVersionPublished,
  BatchSubmitted,
  BatchReturned,
  BatchRejected,
  BatchDistrictApproved,
  BatchApproved,
  CertificateIssued,
  CertificateDelivered,
  CertificateDeliveryFailed,
  CertificateCancelled,
  CertificateReplaced,
} as const;
export type EventType = keyof typeof EVENT_SCHEMAS;
export type EventPayload<T extends EventType> = z.infer<(typeof EVENT_SCHEMAS)[T]>;
