// Delivery policy: WhatsApp first, SMS on failure or timeout, then retry the pair with backoff.
// docs/API.md quotes these values (role file "Values for DOCS").
export type Channel = 'whatsapp' | 'sms';

export const DELIVERY_POLICY = {
  attempts: 5, // one attempt = WhatsApp, then SMS if WhatsApp did not succeed
  baseDelayMs: 1_000, // exponential: 1 s, 2 s, 4 s, 8 s
  timeoutMs: 5_000, // per provider call
  concurrency: 10,
} as const;

export type Message = { to: string; certificateNumber: string; link: string; idempotencyKey: string };
/** Resolves when the provider accepted the message; throws on an error status, a timeout or no connection. */
export type Send = (channel: Channel, message: Message) => Promise<void>;

export type AttemptResult =
  | { ok: true; channel: Channel }
  /** `unresolved`: this channel may already have delivered, so the next attempt must start by asking it again. */
  | { ok: false; error: string; unresolved?: Channel };

/**
 * One delivery attempt. `resume` is the channel that was in flight when an earlier worker died: that provider may
 * have accepted the message already, and a refusal now does not say it did not. So only that channel is asked
 * again, with the same idempotency key, until it answers success. On the last attempt the other channel is used
 * as well: by then a possible second message is better than a candidate who never gets one.
 */
export async function attemptDelivery(
  send: Send,
  message: Message,
  beforeSend: (channel: Channel) => Promise<void>,
  resume?: Channel | null,
  lastAttempt = false,
): Promise<AttemptResult> {
  const both: Channel[] = resume === 'sms' ? ['sms', 'whatsapp'] : ['whatsapp', 'sms'];
  const unresolved = resume && !lastAttempt ? resume : undefined;
  const order = unresolved ? [unresolved] : both;
  const errors: string[] = [];
  for (const channel of order) {
    await beforeSend(channel); // a database failure here must stop the attempt, so it is outside the try
    try {
      await send(channel, message);
      return { ok: true, channel };
    } catch (err) {
      errors.push(`${channel}: ${(err as Error).message}`);
    }
  }
  return { ok: false, error: errors.join('; '), ...(unresolved ? { unresolved } : {}) };
}
