// A stand-in WhatsApp + SMS provider inside the test process, for exact failure cases. Like the simulators, a
// request can be refused before its idempotency key is looked at; an accepted (channel, key) is never sent twice.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Channel, Message } from '../src/delivery/policy';

export async function startFakeProvider(options: { down?: Channel[]; refuseRepeats?: number } = {}) {
  const sent: { channel: Channel; message: Message }[] = [];
  const seen = new Set<string>();
  let toRefuse = options.refuseRepeats ?? 0;
  const down = new Set<Channel>(options.down);
  const server = createServer((req, res) => {
    const channel: Channel = req.url?.startsWith('/sms') ? 'sms' : 'whatsapp';
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const message = JSON.parse(body) as Message;
      const key = `${channel}:${message.idempotencyKey}`;
      const answer = (status: number) => res.writeHead(status).end('{}');
      if (down.has(channel)) return answer(503);
      if (seen.has(key)) {
        if (toRefuse > 0) {
          toRefuse -= 1;
          return answer(503);
        }
        return answer(200);
      }
      seen.add(key);
      sent.push({ channel, message });
      answer(200);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    sent,
    close: () => new Promise<void>((resolve) => (server.closeAllConnections(), server.close(() => resolve()))),
  };
}
