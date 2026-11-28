// A stand-in WhatsApp + SMS provider inside the test process. Like a real provider with idempotency keys, a
// repeat of an accepted (channel, key) is answered 200 without sending again.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Channel, Message } from '../src/delivery/policy';

export async function startFakeProvider(options: { whatsappFailRate?: number; latencyMs?: number; down?: Channel[] } = {}) {
  const sent: { channel: Channel; message: Message }[] = [];
  const seen = new Set<string>();
  let repeats = 0;
  let calls = 0;
  const down = new Set<Channel>(options.down);
  const server = createServer((req, res) => {
    const channel: Channel = req.url?.startsWith('/sms') ? 'sms' : 'whatsapp';
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const message = JSON.parse(body) as Message;
      calls += 1;
      const key = `${channel}:${message.idempotencyKey}`;
      const answer = (status: number) => res.writeHead(status).end('{}');
      if (seen.has(key)) {
        repeats += 1;
        return answer(200);
      }
      // Deterministic failures: every n-th call fails, n = 1 / failRate.
      const rate = options.whatsappFailRate ?? 0;
      const fail = down.has(channel) || (channel === 'whatsapp' && Math.floor(calls * rate) > Math.floor((calls - 1) * rate));
      if (fail) return answer(503);
      seen.add(key);
      sent.push({ channel, message });
      // Accepted before answering: a worker killed during the wait has sent without knowing it.
      setTimeout(() => answer(200), options.latencyMs ?? 0);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    sent,
    repeats: () => repeats,
    close: () => new Promise<void>((resolve) => (server.closeAllConnections(), server.close(() => resolve()))),
  };
}
