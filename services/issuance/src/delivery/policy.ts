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

export type AttemptResult = { ok: true; channel: Channel } | { ok: false; error: string };

/**
 * One delivery attempt. `resume` is the channel that was in flight when an earlier worker died: it is tried
 * first, with the same idempotency key, so a message the provider already accepted is not sent on a second channel.
 */
export async function attemptDelivery(
  send: Send,
  message: Message,
  beforeSend: (channel: Channel) => Promise<void>,
  resume?: Channel | null,
): Promise<AttemptResult> {
  const order: Channel[] = resume === 'sms' ? ['sms', 'whatsapp'] : ['whatsapp', 'sms'];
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
  return { ok: false, error: errors.join('; ') };
}
