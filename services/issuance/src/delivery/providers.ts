// HTTP calls to the WhatsApp and SMS providers (the simulators in local runs).
import { DELIVERY_POLICY, type Send } from './policy';

export type ProviderUrls = { whatsapp: string; sms: string };

export function providerUrlsFromEnv(env: NodeJS.ProcessEnv = process.env): ProviderUrls {
  const base = env.SIMULATORS_URL || 'http://localhost:4090';
  return { whatsapp: env.WHATSAPP_URL || `${base}/whatsapp/send`, sms: env.SMS_URL || `${base}/sms/send` };
}

export function createHttpSender(urls: ProviderUrls = providerUrlsFromEnv(), timeoutMs: number = DELIVERY_POLICY.timeoutMs): Send {
  return async (channel, message) => {
    let res: Response;
    try {
      res = await fetch(urls[channel], {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(message),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      // Never include the request in the error: it holds the phone number.
      throw new Error((err as Error).name === 'TimeoutError' ? `timed out after ${timeoutMs} ms` : 'provider unreachable');
    }
    await res.arrayBuffer().catch(() => undefined);
    if (!res.ok) throw new Error(`provider answered ${res.status}`);
  };
}
