// Walks the whole certificate path against a running stack, through the web app's /api proxy.
//   npm run smoke                              (stack on http://localhost:5173)
//   SMOKE_URL=http://host:port npm run smoke
// One line per step: PASS, FAIL or SKIPPED. Exits 1 if any step fails.
// It stops, restarts and resets nothing, but it adds data: one batch under new candidate ids in course
// RETAIL-101, its certificates and messages, and it cancels one of those certificates.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const BASE = (process.env.SMOKE_URL || 'http://localhost:5173').replace(/\/$/, '');
const API = `${BASE}/api`;
const COURSE = 'RETAIL-101';
const seed = (name) => readFileSync(new URL(`../services/batch/seed/${name}`, import.meta.url), 'utf8');

let failed = 0;
let passed = 0;
let skipped = 0;
const STOP = Symbol('stop');
const SKIP = Symbol('skip');

function line(mark, name, note) {
  console.log(`${mark.padEnd(7)} ${name}${note ? `: ${note}` : ''}`);
}

/** Runs one step. fn returns a note for the line, or [note, value]. `required` ends the run if it fails. */
async function step(name, fn, { required = false } = {}) {
  try {
    const result = await fn();
    if (result?.[0] === SKIP) {
      skipped++;
      line('SKIPPED', name, result[1]);
      return undefined;
    }
    const [note, value] = Array.isArray(result) ? result : [result];
    passed++;
    line('PASS', name, note);
    return value;
  } catch (err) {
    failed++;
    const cause = err.cause?.code ?? err.cause?.message;
    line('FAIL', name, cause ? `${err.message} (${cause})` : err.message);
    if (required) throw STOP;
    return undefined;
  }
}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function call(path, { token, body, form, method } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';
  const res = await fetch(`${API}${path}`, {
    method: method ?? (body || form ? 'POST' : 'GET'),
    headers,
    body: form ?? (body ? JSON.stringify(body) : undefined),
    signal: AbortSignal.timeout(15_000),
  });
  const type = res.headers.get('content-type') ?? '';
  const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, type, data };
}

/** The call must answer with this status; returns the body. */
async function expect(status, path, options) {
  const res = await call(path, options);
  const detail = res.data?.error ? ` ${res.data.error.code}: ${res.data.error.message}` : '';
  check(res.status === status, `expected ${status}, got ${res.status}${detail}`);
  return res.data;
}

/** Polls until fn() returns something truthy; on timeout the error carries describe(). */
async function until(seconds, fn, describe) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const value = await fn();
    if (value) return value;
    check(Date.now() < end, `not within ${seconds} s: ${describe()}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

function sheetForm(text, name) {
  const form = new FormData();
  form.set('courseId', COURSE);
  form.set('file', new Blob([text], { type: 'text/csv' }), name);
  return form;
}

/** The valid sheet with candidate ids no earlier run has used, so certificates are issued every time. */
function freshSheet() {
  const prefix = `SMK-${Date.now().toString(36)}-${randomBytes(2).toString('hex')}`;
  const [header, ...rows] = seed('batch-75-valid.csv').split(/\r?\n/);
  let n = 0;
  const renamed = rows.map((row) => (row.trim() ? row.replace(/^[^,]*/, `${prefix}-${++n}`) : row));
  return { text: [header, ...renamed].join('\n'), rows: n };
}

async function main() {
  console.log(`smoke test against ${BASE}`);
  const login = (username, password = 'test-demo') => call('/identity/auth/login', { body: { username, password } });

  await step('wrong password is refused', async () => {
    const res = await login('centre.north', 'test-wrong-password');
    check(res.status === 401, `expected 401, got ${res.status}`);
    return '401';
  });

  const tokens = await step(
    'centre, two officers and the state office sign in',
    async () => {
      const names = ['centre.north', 'officer.north.1', 'officer.north.2', 'state.1'];
      const all = await Promise.all(
        names.map(async (name) => {
          const res = await login(name);
          check(res.status === 200 && res.data.token, `${name}: ${res.status}`);
          return res.data.token;
        }),
      );
      const [centre, officer1, officer2, state] = all;
      return ['4 accounts', { centre, officer1, officer2, state }];
    },
    { required: true },
  );
  const { centre, officer1, officer2, state } = tokens;

  await step('invalid sheet is refused with row errors', async () => {
    const data = await expect(422, '/batch/batches', { token: centre, form: sheetForm(seed('batch-invalid-rows.csv'), 'invalid.csv') });
    const errors = data.error?.details;
    check(Array.isArray(errors) && errors.length > 0, 'no row errors in the answer');
    check(errors.every((e) => Number.isInteger(e.row) && e.field && e.message), 'a row error lacks row, field or message');
    return `422, ${errors.length} row errors (rows ${errors.map((e) => e.row).join(', ')})`;
  });

  const batch = await step(
    `sheet with new candidate ids is uploaded to ${COURSE}`,
    async () => {
      const sheet = freshSheet();
      const data = await expect(201, '/batch/batches', { token: centre, form: sheetForm(sheet.text, 'smoke.csv') });
      check(data.candidates.length === sheet.rows, `${data.candidates.length} candidates for ${sheet.rows} rows`);
      const eligible = data.candidates.filter((c) => c.eligible);
      check(eligible.length > 0, 'nobody is eligible');
      check(data.candidates.every((c) => c.eligible || c.reasons.length > 0), 'an ineligible candidate has no reason');
      return [`${data.candidates.length} candidates, ${eligible.length} eligible`, { id: data.batchId, eligible }];
    },
    { required: true },
  );

  await step(
    'batch is submitted',
    async () => {
      const data = await expect(200, `/batch/batches/${batch.id}/submit`, { token: centre, method: 'POST' });
      check(data.status === 'SUBMITTED', `status ${data.status}`);
      return data.status;
    },
    { required: true },
  );

  await step(
    'batch reaches the district queue',
    async () => {
      let seen = 'nothing';
      await until(
        15,
        async () => {
          const res = await call('/workflow/queue', { token: officer1 });
          seen = `${res.status}`;
          return res.status === 200 && res.data.some((item) => item.batchId === batch.id);
        },
        () => `queue answered ${seen} without the batch`,
      );
    },
    { required: true },
  );

  const decide = (token) => call(`/workflow/batches/${batch.id}/decision`, { token, body: { action: 'approve' } });

  await step('centre cannot approve', async () => {
    const res = await decide(centre);
    check(res.status === 403, `expected 403, got ${res.status}`);
    return '403';
  });

  const approve = (name, token, status) =>
    step(
      name,
      async () => {
        const res = await decide(token);
        check(res.status === 200, `expected 200, got ${res.status} ${res.data?.error?.message ?? ''}`);
        check(res.data.status === status, `status ${res.data.status}, expected ${status}`);
        return res.data.status;
      },
      { required: true },
    );

  await approve('district officer 1 approves', officer1, 'SUBMITTED');
  await step('the same officer cannot vote twice', async () => {
    const res = await decide(officer1);
    check(res.status === 409, `expected 409, got ${res.status}`);
    return '409';
  });
  await approve('district officer 2 approves', officer2, 'DISTRICT_APPROVED');
  await approve('state office approves', state, 'STATE_APPROVED');

  const certificates = await step(
    'certificates are issued and delivered',
    async () => {
      let list = [];
      let seen = 'no answer';
      await until(
        20,
        async () => {
          const res = await call(`/issuance/certificates?batchId=${batch.id}`, { token: state });
          list = res.status === 200 ? res.data : [];
          seen = `${res.status}, ${list.length}/${batch.eligible.length} certificates, ${list.filter((c) => c.delivery === 'PENDING').length} still PENDING`;
          return list.length >= batch.eligible.length && list.every((c) => c.delivery !== 'PENDING');
        },
        () => seen,
      );
      check(list.length === batch.eligible.length, `${list.length} certificates for ${batch.eligible.length} eligible candidates`);
      check(new Set(list.map((c) => c.certificateNumber)).size === list.length, 'a certificate number repeats');
      const expected = new Set(batch.eligible.map((c) => c.candidateId));
      check(list.every((c) => expected.delete(c.candidateId)), 'certificates do not match the eligible candidates one to one');
      const by = (state) => list.filter((c) => c.delivery === state).length;
      check(by('FAILED') < list.length, `every delivery FAILED (${list.length}): check the message providers`);
      return [
        `${list.length}, all numbers distinct; WhatsApp ${by('DELIVERED_WHATSAPP')}, SMS ${by('DELIVERED_SMS')}, failed ${by('FAILED')}`,
        list,
      ];
    },
    { required: true },
  );

  const target = certificates[0];
  const number = target.certificateNumber;
  const verify = () => call(`/verify/verify/${number}`);

  await step('public check says VALID with a masked name', async () => {
    let seen = 'no answer';
    const result = await until(
      10,
      async () => {
        const res = await verify();
        seen = res.data?.status ?? res.status;
        return res.data?.status === 'VALID' && res.data;
      },
      () => `${number} answered ${seen}`,
    );
    const masked = result.holderNameMasked;
    check(masked?.includes('*') && masked !== target.holderName, 'the holder name is not masked');
    check(!JSON.stringify(result).includes(target.holderName), 'the full name is in the public answer');
    return `${number} VALID, ${masked}`;
  });

  await step('PDF without a token is not found', async () => {
    const res = await call(`/issuance/certificates/${number}/pdf`);
    check(res.status === 404, `expected 404, got ${res.status}`);
    return '404';
  });

  await step("holder's own page: link, full name, wrong token refused", async () => {
    const view = (token) => call(`/issuance/certificates/${number}/view?t=${encodeURIComponent(token)}`);
    const wrong = await view('test-wrong-token');
    // The app answers "No such route" only while the endpoint does not exist at all.
    if (!target.candidateUrl && wrong.data?.error?.message === 'No such route') {
      return [SKIP, 'no candidateUrl and no view endpoint on this stack yet'];
    }
    check(target.candidateUrl, 'the state office got no candidateUrl');
    const link = new URL(target.candidateUrl);
    const token = link.searchParams.get('t');
    check(link.pathname === `/certificate/${number}` && token, 'candidateUrl is not /certificate/<number>?t=<token>');
    check(wrong.status === 404, `wrong token: expected 404, got ${wrong.status}`);
    const res = await view(token);
    check(res.status === 200, `right token: expected 200, got ${res.status}`);
    check(res.data.certificateNumber === number, 'the view shows another certificate');
    check(res.data.holderName === target.holderName, 'the view does not show the full name');
    check(res.data.status === 'VALID', `status ${res.data.status}`);
    check(res.data.qrDataUrl?.startsWith('data:image/png;base64,'), 'no QR image');
    const pdf = await call(`/issuance/certificates/${number}/pdf?t=${encodeURIComponent(token)}`);
    check(pdf.status === 200 && pdf.data.subarray?.(0, 5).toString() === '%PDF-', `PDF with the token: ${pdf.status}`);
    return '200 with the full name and QR, PDF downloads, wrong token 404';
  });

  await step('re-send is only for the state office and only for a failed delivery', async () => {
    const resend = (id, token) => call(`/issuance/certificates/${id}/resend`, { token, method: 'POST' });
    const delivered = certificates.find((c) => c.delivery !== 'FAILED');
    const refused = await resend(delivered.certificateId, centre);
    // As above: this message means the endpoint does not exist yet.
    if (refused.data?.error?.message === 'No such route') return [SKIP, 'no resend endpoint on this stack yet'];
    check(refused.status === 403, `centre: expected 403, got ${refused.status}`);
    const again = await resend(delivered.certificateId, state);
    check(again.status === 409, `delivered certificate: expected 409, got ${again.status}`);
    // Not the one cancelled below. Failures only happen when a provider is failing.
    const lost = certificates.slice(1).find((c) => c.delivery === 'FAILED');
    if (!lost) return 'centre 403, delivered 409 (no failed delivery in this run to re-send)';
    const accepted = await resend(lost.certificateId, state);
    check(accepted.status === 200, `failed delivery: expected 200, got ${accepted.status}`);
    check(accepted.data.delivery === 'PENDING', `delivery ${accepted.data.delivery}, expected PENDING`);
    return 'centre 403, delivered 409, failed one accepted and PENDING';
  });

  await step('cancelled certificate shows CANCELLED', async () => {
    await expect(200, `/issuance/certificates/${target.certificateId}/cancel`, {
      token: state,
      body: { reason: 'Cancelled by the smoke test' },
    });
    let seen = 'no answer';
    await until(
      10,
      async () => {
        const res = await verify();
        seen = res.data?.status ?? res.status;
        return seen === 'CANCELLED';
      },
      () => `${number} still answers ${seen}`,
    );
    return `${number} CANCELLED`;
  });
}

try {
  await main();
} catch (err) {
  if (err !== STOP) {
    failed++;
    line('FAIL', 'smoke test', err.message);
  } else {
    console.log('stopped: the later steps depend on the one that failed');
  }
}
console.log(`${passed} passed, ${failed} failed, ${skipped} skipped`);
process.exitCode = failed > 0 ? 1 : 0;
