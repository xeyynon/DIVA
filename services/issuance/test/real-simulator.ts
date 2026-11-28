// PLATFORM's real WhatsApp/SMS simulator behind a front that delays every answer, so a worker can be killed
// after the simulator accepted a message and before the worker heard about it.
import { createServer } from 'node:http';
import type { AddressInfo, Server } from 'node:net';
import { createSimulatorApp, type SentMessage } from '../../simulators/src/app';

/** Small seeded generator, so a failing run can be repeated. */
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const listen = (server: Server) =>
  new Promise<string>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)),
  );

export async function startSimulator(options: { whatsappFailRate: number; answerDelayMs: number; seed: number }) {
  const sim = createServer(createSimulatorApp({ random: seeded(options.seed) }));
  const simUrl = await listen(sim);
  const post = (path: string, body: string) =>
    fetch(simUrl + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  await post('/control/whatsapp', JSON.stringify({ mode: 'ok', failRate: options.whatsappFailRate }));
  const front = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      const answer = await post(req.url!, body);
      const text = await answer.text();
      setTimeout(() => res.writeHead(answer.status).end(text), options.answerDelayMs);
    });
  });
  const url = await listen(front);
  const close = (server: ReturnType<typeof createServer>) =>
    new Promise((resolve) => (server.closeAllConnections(), server.close(resolve)));
  return {
    url,
    /** The simulator's own switch: POST /control/:provider. */
    control: async (provider: 'whatsapp' | 'sms', mode: 'ok' | 'fail') => {
      const res = await post(`/control/${provider}`, JSON.stringify({ mode }));
      if (!res.ok) throw new Error(`control ${provider} ${mode}: ${res.status}`);
    },
    sent: async () => (await (await fetch(`${simUrl}/sent`)).json()) as SentMessage[],
    close: async () => void (await Promise.all([close(front), close(sim)])),
  };
}
