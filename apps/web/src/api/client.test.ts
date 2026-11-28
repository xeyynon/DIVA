import { describe, expect, it, vi } from 'vitest';
import { createHttpApi } from './client';

function setup(respond: () => Response | Promise<Response>, token: string | undefined = 'test-token') {
  const fetchFn = vi.fn<typeof fetch>(async () => respond());
  const onSessionExpired = vi.fn();
  const api = createHttpApi({ getToken: () => token, onSessionExpired, fetchFn });
  const sent = () => {
    const [url, init] = fetchFn.mock.calls[0]!;
    return { url: String(url), method: init!.method, headers: init!.headers as Record<string, string>, body: init!.body };
  };
  return { api, sent, onSessionExpired };
}

const json = (body: unknown, status = 200) => () => Response.json(body, { status });

describe('requests', () => {
  it('goes through /api/<service> with a bearer token', async () => {
    const { api, sent } = setup(json([]));
    await api.queue();
    expect(sent()).toMatchObject({ url: '/api/workflow/queue', method: 'GET', headers: { authorization: 'Bearer test-token' } });
  });

  it('verifies without sending the token', async () => {
    const { api, sent } = setup(json({ status: 'NOT_FOUND' }));
    await api.verify('DIVA-2026-000001');
    expect(sent().url).toBe('/api/verify/verify/DIVA-2026-000001');
    expect(sent().headers.authorization).toBeUndefined();
  });

  it("opens the holder's page with the link token and no sign-in", async () => {
    const { api, sent } = setup(json({}));
    await api.certificatePage('DIVA-2026-000001', 'a/b&c');
    expect(sent().url).toBe('/api/issuance/certificates/DIVA-2026-000001/view?t=a%2Fb%26c');
    expect(sent().headers.authorization).toBeUndefined();
  });

  it('escapes ids placed in the path', async () => {
    const { api, sent } = setup(json({}));
    await api.verify('../x?y');
    expect(sent().url).toBe('/api/verify/verify/..%2Fx%3Fy');
  });

  it('posts a submit with no body', async () => {
    const { api, sent } = setup(json({}));
    await api.submitBatch('b1');
    expect(sent()).toMatchObject({ url: '/api/batch/batches/b1/submit', method: 'POST', body: undefined });
  });

  it('BW-B4: asks for the candidates who got no certificate', async () => {
    const rows = [{ candidateId: 'C-1' }];
    const { api, sent } = setup(json(rows));
    await expect(api.withheld('b/1')).resolves.toEqual(rows);
    expect(sent()).toMatchObject({ url: '/api/issuance/certificates/withheld?batchId=b%2F1', method: 'GET' });
  });

  it('BW-B4: reads a service without that route as "none", but not other failures', async () => {
    const missing = setup(json({ error: { code: 'NOT_FOUND', message: 'no route' } }, 404));
    await expect(missing.api.withheld('b1')).resolves.toEqual([]);
    const down = setup(() => new Response('bad gateway', { status: 502 }));
    await expect(down.api.withheld('b1')).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });

  it('RV-B1: reads "not allowed" as nothing to show', async () => {
    const { api } = setup(json({ error: { code: 'FORBIDDEN', message: 'state office only' } }, 403));
    await expect(api.withheld('b1')).resolves.toEqual([]);
  });

  it('re-sends with a signed-in POST and no body', async () => {
    const { api, sent } = setup(json({}));
    await api.resendCertificate('c/1');
    expect(sent()).toMatchObject({ url: '/api/issuance/certificates/c%2F1/resend', method: 'POST', body: undefined, headers: { authorization: 'Bearer test-token' } });
  });

  it('uploads the course id before the file', async () => {
    const { api, sent } = setup(json({}));
    await api.uploadBatch('course-1', new File(['a,b'], 'batch.csv'));
    expect([...(sent().body as FormData).keys()]).toEqual(['courseId', 'file']);
  });
});

describe('failures', () => {
  it('keeps the contract code, message and row errors', async () => {
    const details = [{ row: 3, field: 'marks', message: 'must be a number' }];
    const { api } = setup(json({ error: { code: 'VALIDATION_FAILED', message: 'Nothing was saved.', details } }, 422));
    await expect(api.batches()).rejects.toMatchObject({ status: 422, code: 'VALIDATION_FAILED', message: 'Nothing was saved.', details });
  });

  it('calls a proxy error page "unavailable"', async () => {
    const { api } = setup(() => new Response('<html>Bad gateway</html>', { status: 502 }));
    await expect(api.queue()).rejects.toMatchObject({ status: 502, code: 'UNAVAILABLE' });
  });

  it('calls no answer at all "unavailable"', async () => {
    const { api } = setup(() => Promise.reject(new TypeError('fetch failed')));
    await expect(api.queue()).rejects.toMatchObject({ status: 0, code: 'UNAVAILABLE' });
  });

  it('does not accept a web page as a successful answer', async () => {
    const { api } = setup(() => new Response('<html></html>'));
    await expect(api.queue()).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });

  it('ends the session on a 401 for a signed-in call', async () => {
    const { api, onSessionExpired } = setup(json({ error: { code: 'UNAUTHENTICATED', message: 'expired' } }, 401));
    await expect(api.queue()).rejects.toMatchObject({ status: 401 });
    expect(onSessionExpired).toHaveBeenCalledOnce();
  });

  it('does not end a session on a wrong password', async () => {
    const { api, onSessionExpired } = setup(json({ error: { code: 'UNAUTHENTICATED', message: 'no' } }, 401));
    await expect(api.login('x', 'y')).rejects.toMatchObject({ status: 401 });
    expect(onSessionExpired).not.toHaveBeenCalled();
  });
});
