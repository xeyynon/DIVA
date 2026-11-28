import { createHmac } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createSimulatorApp } from '../src/app';

const message = {
  to: '+919800000001',
  certificateNumber: 'DIVA-2026-000001',
  link: 'http://localhost:5173/verify/DIVA-2026-000001',
  idempotencyKey: 'cert-1',
};

const control = (app: ReturnType<typeof createSimulatorApp>, provider: string, body: object) =>
  request(app).post(`/control/${provider}`).send(body).expect(200);

describe('message providers', () => {
  it('delivers once per idempotency key and counts the repeats', async () => {
    const app = createSimulatorApp();
    const first = await request(app).post('/whatsapp/send').send(message);
    const second = await request(app).post('/whatsapp/send').send(message);
    expect(second.body.messageId).toBe(first.body.messageId);
    const sent = (await request(app).get('/sent')).body;
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ channel: 'whatsapp', certificateNumber: message.certificateNumber, repeats: 1 });
  });

  it('fails with a 5xx and delivers nothing, per provider', async () => {
    const app = createSimulatorApp();
    await control(app, 'whatsapp', { mode: 'fail' });
    expect((await request(app).post('/whatsapp/send').send(message)).status).toBe(503);
    expect((await request(app).post('/sms/send').send(message)).status).toBe(200);
    expect((await request(app).get('/sent')).body.map((m: { channel: string }) => m.channel)).toEqual(['sms']);
  });

  it.each(['ok', 'fail'])('applies failRate in mode %s', async (mode) => {
    const draws = [0.1, 0.9, 0.29, 0.3];
    const app = createSimulatorApp({ random: () => draws.shift()! });
    await control(app, 'sms', { mode, failRate: 0.3 });
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      statuses.push((await request(app).post('/sms/send').send({ ...message, idempotencyKey: `k${i}` })).status);
    }
    expect(statuses).toEqual([503, 200, 503, 200]);
  });

  it.each([
    ['timeout', { mode: 'timeout' }],
    ['delay longer than the caller waits', { mode: 'delay', delayMs: 5000 }],
  ])('delivers nothing when the caller gives up (%s)', async (_name, mode) => {
    const app = createSimulatorApp();
    await control(app, 'whatsapp', mode);
    await expect(request(app).post('/whatsapp/send').timeout(200).send(message)).rejects.toThrow(/[Tt]imeout/);
    expect((await request(app).get('/sent')).body).toEqual([]);
  });

  it('succeeds after a short delay', async () => {
    const app = createSimulatorApp();
    await control(app, 'sms', { mode: 'delay', delayMs: 50 });
    expect((await request(app).post('/sms/send').send(message)).status).toBe(200);
  });

  it('drops the connection when offline', async () => {
    const app = createSimulatorApp();
    await control(app, 'sms', { mode: 'offline' });
    await expect(request(app).post('/sms/send').send(message)).rejects.toThrow();
  });

  it('rejects an unknown provider, mode or incomplete message', async () => {
    const app = createSimulatorApp();
    expect((await request(app).post('/control/pigeon').send({ mode: 'ok' })).status).toBe(404);
    expect((await request(app).post('/control/sms').send({ mode: 'broken' })).status).toBe(422);
    expect((await request(app).post('/sms/send').send({ to: 'x' })).status).toBe(422);
  });
});

describe('partner receiver', () => {
  it('keeps the exact bytes and signature headers, so a test can recompute the HMAC', async () => {
    const app = createSimulatorApp();
    const raw = '{"webhookId":"w1",  "type":"CertificateCancelled","certificateNumber":"DIVA-2026-000001"}';
    const timestamp = '1795843000';
    const signature = `sha256=${createHmac('sha256', 'test-webhook-secret-a').update(`${timestamp}.${raw}`).digest('hex')}`;
    await request(app)
      .post('/partner-hooks/test-partner-a')
      .set('content-type', 'application/json')
      .set('x-diva-signature', signature)
      .set('x-diva-timestamp', timestamp)
      .send(raw)
      .expect(200);
    const [hook] = (await request(app).get('/partner-hooks/test-partner-a')).body;
    expect(hook.rawBody).toBe(raw);
    expect(hook.headers).toEqual({ 'x-diva-signature': signature, 'x-diva-timestamp': timestamp });
    expect((await request(app).get('/partner-hooks/test-partner-b')).body).toEqual([]);
  });

  it('records only what it answered with success', async () => {
    const app = createSimulatorApp();
    await control(app, 'partner', { mode: 'fail' });
    await request(app).post('/partner-hooks/test-partner-a').send({ webhookId: 'w1' }).expect(503);
    expect((await request(app).get('/partner-hooks/test-partner-a')).body).toEqual([]);
    await control(app, 'partner', { mode: 'ok' });
    await request(app).post('/partner-hooks/test-partner-a').send({ webhookId: 'w1' }).expect(200);
    expect((await request(app).get('/partner-hooks/test-partner-a')).body).toHaveLength(1);
  });
});
