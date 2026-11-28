// Stand-ins for WhatsApp, SMS and a partner's webhook receiver that fail on demand.
// Everything is kept in memory: restarting the simulators forgets what was received.
import { randomUUID } from 'node:crypto';
import { HEADERS, type SimMode } from '@diva/contracts';
import { createApp, HttpError, log } from '@diva/platform';
import type { Request, Response } from 'express';
import { z } from 'zod';

const PROVIDERS = ['whatsapp', 'sms', 'partner'] as const;
type Provider = (typeof PROVIDERS)[number];
type Channel = Exclude<Provider, 'partner'>;

const Control = z.object({
  mode: z.enum(['ok', 'fail', 'timeout', 'delay', 'offline']),
  /** Share of requests that get a 500. Defaults: 0 in mode ok, 1 in mode fail. */
  failRate: z.number().min(0).max(1).optional(),
  /** How long mode delay waits before succeeding. */
  delayMs: z.number().int().min(0).max(60_000).optional(),
});

const SendBody = z.object({
  to: z.string().min(1),
  certificateNumber: z.string().min(1),
  link: z.string().min(1),
  idempotencyKey: z.string().min(1),
});

export type SentMessage = z.infer<typeof SendBody> & {
  channel: Channel;
  messageId: string;
  receivedAt: string;
  /** Times the same idempotencyKey was accepted again on this channel (not delivered twice). */
  repeats: number;
};

export type PartnerDelivery = {
  receivedAt: string;
  headers: Record<string, string | undefined>;
  rawBody: string;
  body: unknown;
};

export function createSimulatorApp({
  random = Math.random,
  hangMs = 60_000,
}: { random?: () => number; hangMs?: number } = {}) {
  const app = createApp('simulators');
  const modes = new Map<Provider, z.infer<typeof Control>>(PROVIDERS.map((p) => [p, { mode: 'ok' as SimMode }]));
  const sent = new Map<string, SentMessage>(); // key: channel + idempotencyKey
  const hooks = new Map<string, PartnerDelivery[]>();

  /** Applies the provider's mode, then calls accept() only if this request should succeed. */
  function behave(provider: Provider, res: Response, accept: () => void) {
    const { mode, failRate = mode === 'fail' ? 1 : 0, delayMs = 2000 } = modes.get(provider)!;
    if (mode === 'offline') {
      res.socket?.destroy(); // the caller sees a network error, as if nothing was listening
      return;
    }
    if (mode === 'timeout') {
      const timer = setTimeout(() => res.socket?.destroy(), hangMs);
      res.on('close', () => clearTimeout(timer));
      return;
    }
    if (random() < failRate) {
      throw new HttpError(503, 'UNAVAILABLE', `Simulated ${provider} failure`);
    }
    if (mode === 'delay') {
      const timer = setTimeout(accept, delayMs);
      // A caller that gives up first gets nothing delivered.
      res.on('close', () => clearTimeout(timer));
      return;
    }
    accept();
  }

  const send = (channel: Channel) => (req: Request, res: Response) => {
    const message = SendBody.parse(req.body);
    behave(channel, res, () => {
      const key = `${channel}:${message.idempotencyKey}`;
      let record = sent.get(key);
      if (record) {
        record.repeats += 1;
      } else {
        record = { ...message, channel, messageId: randomUUID(), receivedAt: new Date().toISOString(), repeats: 0 };
        sent.set(key, record);
        log('simulators').info('message delivered', { channel, certificateNumber: message.certificateNumber });
      }
      res.json({ messageId: record.messageId });
    });
  };

  app.post('/whatsapp/send', send('whatsapp'));
  app.post('/sms/send', send('sms'));

  app.post('/control/:provider', (req, res) => {
    const provider = req.params.provider as Provider;
    if (!PROVIDERS.includes(provider)) throw new HttpError(404, 'NOT_FOUND', 'Unknown provider');
    const next = Control.parse(req.body);
    modes.set(provider, next);
    log('simulators').info('mode changed', { provider, ...next });
    res.json({ provider, ...next });
  });

  app.get('/sent', (_req, res) => {
    res.json([...sent.values()]);
  });

  app.post('/partner-hooks/:partnerId', (req, res) => {
    const { partnerId } = req.params;
    behave('partner', res, () => {
      const list = hooks.get(partnerId) ?? [];
      list.push({
        receivedAt: new Date().toISOString(),
        headers: {
          [HEADERS.signature]: req.get(HEADERS.signature),
          [HEADERS.timestamp]: req.get(HEADERS.timestamp),
        },
        rawBody: req.rawBody?.toString('utf8') ?? '',
        body: req.body,
      });
      hooks.set(partnerId, list);
      res.json({ received: true });
    });
  });

  app.get('/partner-hooks/:partnerId', (req, res) => {
    res.json(hooks.get(req.params.partnerId) ?? []);
  });

  return app;
}
