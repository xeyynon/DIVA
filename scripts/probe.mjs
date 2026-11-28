// Attacks the APIs of a running stack with bad input and wrong credentials (bug cycle, TS-06).
//   node scripts/probe.mjs                    (stack on http://localhost:5173, services on 4000-4004)
//   SMOKE_URL=... PORT_BASE=24000 node scripts/probe.mjs
// OK = answered as it should. FINDING = it did not. Exits 1 if there is a finding.
// Safe for a demo stack: it never stops, restarts or resets anything and never changes a course. Writes go only
// to batches it uploads itself (fresh candidate ids) and to the certificates of those batches.
import { createHmac, randomUUID } from 'node:crypto';

const WEB = (process.env.SMOKE_URL || 'http://localhost:5173').replace(/\/$/, '');
const PORT_BASE = Number(process.env.PORT_BASE || 4000);
const API = `${WEB}/api`;
const direct = (offset) => `${new URL(WEB).protocol}//${new URL(WEB).hostname}:${PORT_BASE + offset}`;
const run = `PRB-${Date.now().toString(36)}`;
const NUL = String.fromCharCode(0);

let findings = 0;
let total = 0;
function report(name, ok, detail) {
  total++;
  if (!ok) findings++;
  console.log(`${ok ? 'OK     ' : 'FINDING'} ${name}${detail ? ` -> ${detail}` : ''}`);
}

async function call(url, { token, key, body, raw, type, form, method, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  if (key !== undefined) h['x-api-key'] = key;
  if (body !== undefined) h['content-type'] = 'application/json';
  if (type) h['content-type'] = type;
  try {
    const res = await fetch(url.startsWith('http') ? url : `${API}${url}`, {
      method: method ?? (body !== undefined || raw !== undefined || form ? 'POST' : 'GET'),
      headers: h,
      body: form ?? raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
      signal: AbortSignal.timeout(20_000),
    });
    const text = Buffer.from(await res.arrayBuffer()).toString('utf8');
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: res.status, data, headers: res.headers, text };
  } catch (err) {
    return { status: 0, data: err.cause?.code ?? err.message, headers: new Headers(), text: '' };
  }
}

const brief = (r) => `${r.status}${r.data?.error ? ` ${r.data.error.code}: ${r.data.error.message}` : ''}`;
async function want(name, statuses, url, options) {
  const res = await call(url, options);
  report(name, [].concat(statuses).includes(res.status), brief(res));
  return res;
}

const login = async (username) => {
  const res = await call('/identity/auth/login', { body: { username, password: 'test-demo' } });
  // Going on without a token would report every later check as a fault of the app.
  if (!res.data?.token) {
    console.log(`cannot sign in as ${username} on ${WEB}: ${brief(res)} (is the stack up? is the name locked?)`);
    process.exit(2);
  }
  return res.data.token;
};
const [centre, north1, north2, south, state] = await Promise.all(
  ['centre.north', 'officer.north.1', 'officer.north.2', 'officer.south.1', 'state.1'].map(login),
);

const HEADER = 'candidate_id,full_name,phone,attendance_pct,marks';
function upload(content, { token = centre, courseId = 'RETAIL-101', field = 'file', extra } = {}) {
  const form = new FormData();
  if (courseId !== null) form.set('courseId', courseId);
  if (content !== null) form.set(field, new Blob([content], { type: 'text/csv' }), 'probe.csv');
  extra?.(form);
  return call('/batch/batches', { token, form });
}
const row = (id, name = 'Probe Sample') => `${id},${name},+919800000099,95,90`;
const count = async () => (await call('/batch/batches', { token: centre })).data.length;

console.log(`probing ${WEB} (services from port ${PORT_BASE})\n--- sign-in and tokens`);
await want('unknown user and wrong password: 401', 401, '/identity/auth/login', { body: { username: 'nobody', password: 'x' } });
await want('login with objects instead of text: 422', 422, '/identity/auth/login', { body: { username: { $ne: null }, password: ['x'] } });
await want('login with malformed JSON: 422', 422, '/identity/auth/login', { raw: '{"username":', type: 'application/json' });
await want('login with a NUL character in the user name: 401 or 422', [401, 422], '/identity/auth/login', { body: { username: `state.1${NUL}`, password: 'test-demo' } });
await want('login body over 1 MB: 413', 413, '/identity/auth/login', { body: { username: 'a'.repeat(1_200_000), password: 'x' } });
// A name no account has, so no real sign-in is locked.
const tries = [];
for (let i = 0; i < 7; i++) tries.push(await call('/identity/auth/login', { body: { username: run, password: 'x' } }));
report(
  'wrong passwords for one name: five 401, then 429 with Retry-After',
  tries.map((r) => r.status).join() === '401,401,401,401,401,429,429' && Number(tries[5].headers.get('retry-after')) >= 1,
  tries.map((r) => r.status).join(' '),
);

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const [h, p] = state.split('.');
const claims = JSON.parse(Buffer.from(p, 'base64url'));
const forged = (key, c = claims, header = { alg: 'HS256' }) => {
  const head = `${b64(header)}.${b64(c)}`;
  return `${head}.${createHmac('sha256', key).update(head).digest('base64url')}`;
};
const bad = {
  'no token': undefined,
  'alg none': `${b64({ alg: 'none' })}.${p}.`,
  'payload changed, old signature': `${h}.${b64({ ...claims, sub: 'someone' })}.${state.split('.')[2]}`,
  'signed with another key': forged('test-not-the-key-0123456789-abcdefgh'),
  'signed with the sample secret of .env.example': forged('test-only-jwt-secret-replace-before-any-deployment'),
  'garbage': 'a.b.c',
};
for (const [name, token] of Object.entries(bad)) {
  await want(`token, ${name}: 401`, 401, '/issuance/certificates?batchId=x', { token });
}

console.log('--- sheets');
const before = await count();
for (const [name, content, options] of [
  ['empty file', ''],
  ['header only', `${HEADER}\n`],
  ['wrong header', `id,name\n1,a\n`],
  ['broken quoting', `${HEADER}\n"abc,Probe,+919800000099,95,90\n`],
  ['not UTF-8', Buffer.from([0xff, 0xfe, 0x41, 0x00])],
  ['over 1 MB', `${HEADER}\n${Array.from({ length: 30_000 }, (_, i) => row(`${run}-big-${i}`)).join('\n')}`],
  ['NUL in a name', `${HEADER}\n${row(`${run}-nul`, `A${NUL}B`)}\n`],
  ['no file', null],
  ['file in another field', `${HEADER}\n${row(`${run}-f`)}\n`, { field: 'sheet' }],
  ['no course', `${HEADER}\n${row(`${run}-c`)}\n`, { courseId: null }],
  ['two files', `${HEADER}\n${row(`${run}-2`)}\n`, { extra: (f) => f.append('file', new Blob(['x']), 'b.csv') }],
]) {
  const res = await upload(content, options);
  report(`upload, ${name}: 422`, res.status === 422, brief(res));
}
for (const [name, courseId, expected] of [
  ['unknown course', 'NO-SUCH-COURSE', [404, 422]],
  ['NUL in the course id', `RETAIL-101${NUL}`, [404, 422]],
]) {
  const res = await upload(`${HEADER}\n${row(`${run}-u`)}\n`, { courseId });
  report(`upload, ${name}: ${expected.join(' or ')}`, expected.includes(res.status), brief(res));
}
await want('upload as JSON instead of a form: 422', 422, '/batch/batches', { token: centre, body: { courseId: 'RETAIL-101' } });
await want('upload with a broken multipart body: 422', 422, '/batch/batches', { token: centre, raw: '--x\r\nnonsense', type: 'multipart/form-data; boundary=x' });
report('rejected sheets saved nothing', (await count()) === before, `${before} batches before, ${await count()} after`);

const tricky = [
  `${run}-1,<img src=x onerror=alert(1)>,+919800000091,95,90`,
  `${run}-2,"=HYPERLINK(""http://example.invalid"",""x"")",+919800000092,95,90`,
  `${run}-3,"Probe, ""Quoted"" Name",+919800000093,95,90`,
];
const made = await upload(`﻿${[HEADER, ...tricky].join('\r\n')}\r\n`);
report('upload with BOM, CRLF, quotes, HTML and a formula as names: 201, kept as text', made.status === 201 && made.data.candidates[0].fullName === '<img src=x onerror=alert(1)>', brief(made));
const batchId = made.data.batchId;

console.log('--- who may do what');
const nobody = randomUUID();
const writes = [
  ['publish a rule version', '/batch/courses/PROBE-NONE/rules', { minAttendancePct: 1, minMarks: 1 }, [centre, north1]],
  ['upload a batch', '/batch/batches', {}, [north1, state]],
  ['submit a batch', `/batch/batches/${nobody}/submit`, {}, [north1, state]],
  ['decide on a batch', `/workflow/batches/${nobody}/decision`, { action: 'approve' }, [centre]],
  ['cancel a certificate', `/issuance/certificates/${nobody}/cancel`, { reason: 'probe' }, [centre, north1]],
  ['replace a certificate', `/issuance/certificates/${nobody}/replace`, { reason: 'probe' }, [centre, north1]],
  ['re-send a certificate', `/issuance/certificates/${nobody}/resend`, {}, [centre, north1]],
];
for (const [name, url, body, tokens] of writes) {
  const none = await call(url, { body });
  const others = await Promise.all(tokens.map((token) => call(url, { body, token })));
  report(`${name}: 401 without a token, 403 for other roles`, none.status === 401 && others.every((r) => r.status === 403), [none, ...others].map((r) => r.status).join(' '));
}
await want('officer reads a draft batch: 403', 403, `/batch/batches/${batchId}`, { token: north1 });
const southList = await call('/batch/batches', { token: south });
report('south officer sees no north batch in the list', southList.status === 200 && southList.data.every((b) => b.district !== 'North'), `${southList.status}, ${southList.data.length} batches`);

await call(`/batch/batches/${batchId}/submit`, { token: centre, method: 'POST' });
for (let i = 0; i < 30; i++) {
  const q = await call('/workflow/queue', { token: north1 });
  if (q.data.some?.((x) => x.batchId === batchId)) break;
  await new Promise((r) => setTimeout(r, 500));
}
await want('submit twice: 409', 409, `/batch/batches/${batchId}/submit`, { token: centre, method: 'POST' });
await want('south officer reads the north batch: 403', 403, `/batch/batches/${batchId}`, { token: south });
await want('south officer reads its history: 403', 403, `/workflow/batches/${batchId}/history`, { token: south });
await want('south officer decides on it: 403', 403, `/workflow/batches/${batchId}/decision`, { token: south, body: { action: 'approve' } });
const southQueue = await call('/workflow/queue', { token: south });
report('south queue does not list it', southQueue.status === 200 && !southQueue.data.some((x) => x.batchId === batchId), `${southQueue.status}`);
await want('state office decides before the district: 403', 403, `/workflow/batches/${batchId}/decision`, { token: state, body: { action: 'approve' } });

console.log('--- bad decisions');
const decision = `/workflow/batches/${batchId}/decision`;
await want('unknown action: 422', 422, decision, { token: north1, body: { action: 'delete' } });
await want('reject without a reason: 422', 422, decision, { token: north1, body: { action: 'reject' } });
await want('reject with a blank reason: 422', 422, decision, { token: north1, body: { action: 'reject', reason: '     ' } });
await want('reject with a NUL in the reason: 422', 422, decision, { token: north1, body: { action: 'reject', reason: `bad${NUL}reason` } });
await want('decision on a malformed batch id: 404', 404, '/workflow/batches/not-an-id/decision', { token: north1, body: { action: 'approve' } });
await want('decision on a batch id with a NUL: 404 or 422', [404, 422], '/workflow/batches/%00/decision', { token: north1, body: { action: 'approve' } });
await want('history of a batch id with a NUL: 404 or 422', [404, 422], '/workflow/batches/%00/history', { token: north1 });
await want('certificate list for a batch id with a NUL: 200, 404 or 422', [200, 404, 422], '/issuance/certificates?batchId=%00', { token: state });
await want('certificate list without a batch id: 422', 422, '/issuance/certificates', { token: state });
await want('certificate list with two batch ids: 422', 422, `/issuance/certificates?batchId=a&batchId=b`, { token: state });
await want('rules out of range: 422', 422, '/batch/courses/PROBE-NONE/rules', { token: state, body: { minAttendancePct: 500, minMarks: -1 } });

for (const token of [north1, north2, state]) await call(decision, { token, body: { action: 'approve' } });
await want('decide again after the state approval: 403 or 409', [403, 409], decision, { token: state, body: { action: 'reject', reason: 'too late' } });
let certs = [];
for (let i = 0; i < 40 && certs.length < 3; i++) {
  certs = (await call(`/issuance/certificates?batchId=${batchId}`, { token: state })).data;
  await new Promise((r) => setTimeout(r, 500));
}
report('the probe batch got its 3 certificates', certs.length === 3, `${certs.length}`);

console.log('--- certificate access');
await want('south officer lists the north certificates: 403', 403, `/issuance/certificates?batchId=${batchId}`, { token: south });
for (const [who, token] of [['centre', centre], ['district officer', north1]]) {
  const list = await call(`/issuance/certificates?batchId=${batchId}`, { token });
  report(`${who}'s list carries no private link`, list.status === 200 && !list.text.includes('candidateUrl') && !/[?&]t=/.test(list.text), `${list.status}`);
}
const [first, second, third] = certs;
if (first) {
  const tokenOf = (c) => new URL(c.candidateUrl).searchParams.get('t');
  const own = tokenOf(first);
  for (const kind of ['view', 'pdf']) {
    const base = `/issuance/certificates/${first.certificateNumber}/${kind}`;
    for (const [name, query] of [
      ['no token', ''],
      ['empty token', '?t='],
      ['wrong token', '?t=wrong'],
      ["another certificate's token", `?t=${tokenOf(second)}`],
      ['token twice', `?t=${own}&t=${own}`],
      ['token as an object', `?t[a]=${own}`],
      ['token plus one character', `?t=${own}x`],
    ]) {
      await want(`${kind}, ${name}: 404`, 404, base + query);
    }
    for (const length of [6_000, 40_000]) {
      const viaWeb = await call(`${base}?t=${'a'.repeat(length)}`);
      const viaPort = await call(`${direct(3)}/certificates/${first.certificateNumber}/${kind}?t=${'a'.repeat(length)}`);
      report(`${kind}, token of ${length} characters: refused with 4xx`, [viaWeb, viaPort].every((r) => r.status >= 400 && r.status < 500), `web ${viaWeb.status}, port ${viaPort.status}`);
    }
  }
  const view = await call(`/issuance/certificates/${first.certificateNumber}/view?t=${own}`);
  report('holder view returns an HTML name as plain JSON text', view.status === 200 && view.headers.get('content-type').includes('json'), `${view.status} ${view.headers.get('content-type')}`);
  for (const c of certs) {
    const pdf = await call(`/issuance/certificates/${c.certificateNumber}/pdf?t=${tokenOf(c)}`);
    report(`PDF renders for the name ${JSON.stringify(c.holderName.slice(0, 24))}`, pdf.status === 200 && pdf.text.startsWith('%PDF-'), `${pdf.status}`);
  }
  const check = await call(`/verify/verify/${first.certificateNumber}`);
  report('public verify masks the HTML name', check.data.status === 'VALID' && !check.text.includes('onerror'), `${check.data.status} ${check.data.holderNameMasked}`);

  const replace = (c, body) => call(`/issuance/certificates/${c.certificateId}/replace`, { token: state, body });
  const nul = await replace(second, { fullName: `Probe${NUL}Name`, reason: 'probe correction' });
  report('replace with a NUL in the name: 422', nul.status === 422, brief(nul));
  const nulReason = await call(`/issuance/certificates/${third.certificateId}/cancel`, { token: state, body: { reason: `probe${NUL}reason` } });
  report('cancel with a NUL in the reason: 422', nulReason.status === 422, brief(nulReason));
  const lines = await replace(second, { fullName: 'Probe\nSecond Line\tTab', reason: 'probe correction' });
  report('replace refuses line breaks in a name, as the upload does: 422', lines.status === 422, brief(lines));
  await want('cancel without a reason: 422', 422, `/issuance/certificates/${third.certificateId}/cancel`, { token: state, body: {} });
  await want('cancel a certificate that does not exist: 404', 404, `/issuance/certificates/${nobody}/cancel`, { token: state, body: { reason: 'probe' } });
  await call(`/issuance/certificates/${third.certificateId}/cancel`, { token: state, body: { reason: 'probe cancel' } });
  await want('cancel twice: 409', 409, `/issuance/certificates/${third.certificateId}/cancel`, { token: state, body: { reason: 'probe cancel' } });
  await want('re-send a cancelled certificate: 409', 409, `/issuance/certificates/${third.certificateId}/resend`, { token: state, method: 'POST' });
}

console.log('--- public and partner checks');
for (const [name, number] of [['SQL text', "x' OR '1'='1"], ['5000 characters', 'D'.repeat(5000)], ['a NUL', `DIVA-2026-000001${NUL}`]]) {
  const res = await call(`/verify/verify/${encodeURIComponent(number)}`);
  report(`verify ${name}: NOT_FOUND`, res.status === 200 && res.data.status === 'NOT_FOUND', brief(res));
}
const partner = '/verify/partner/verify';
const junk = (n) => ({ numbers: Array.from({ length: n }, (_, i) => `probe-${i}`) }); // not recorded as checked
await want('partner without a key: 401', 401, partner, { body: junk(1) });
await want('partner with a wrong key: 401', 401, partner, { body: junk(1), key: 'test-partner-z' });
await want('partner with an empty key: 401', 401, partner, { body: junk(1), key: '' });
await want('partner with 1001 numbers: 413', 413, partner, { body: junk(1001), key: 'test-partner-a' });
await want('partner with 1000 numbers: 200', 200, partner, { body: junk(1000), key: 'test-partner-a' });
for (const [name, body] of [['no numbers', {}], ['an empty list', { numbers: [] }], ['numbers that are not text', { numbers: [1, null] }], ['text instead of a list', { numbers: 'x' }]]) {
  await want(`partner with ${name}: 422`, 422, partner, { body, key: 'test-partner-a' });
}
await want('partner with a NUL inside a number: 200 or 422', [200, 422], partner, { body: { numbers: [`DIVA-2026-000001${NUL}`] }, key: 'test-partner-a' });
const burst = await Promise.all(Array.from({ length: 60 }, () => call(partner, { body: junk(1), key: 'test-partner-b' })));
const limited = burst.filter((r) => r.status === 429);
const wait = limited[0]?.headers.get('retry-after');
report('a burst of 60 gets 429 with Retry-After', limited.length > 0 && Number(wait) >= 1, `${limited.length} limited, retry-after ${wait}`);
await want('the other partner is not affected: 200', 200, partner, { body: junk(1), key: 'test-partner-a' });

console.log('--- what the app gives away');
const huge = await call('/identity/auth/login', { headers: { 'x-correlation-id': '<script>alert(1)</script>' }, body: { username: 'x', password: 'x' } });
report('an unsafe correlation id is replaced', !huge.headers.get('x-correlation-id')?.includes('<'), huge.headers.get('x-correlation-id'));
for (const path of ['/.env', '/api/identity/../../.env', '/@fs/etc/passwd', '/api/simulators/sent']) {
  const res = await call(`${WEB}${path}`);
  report(`web ${path} gives no file or simulator data`, !/JWT_SECRET|root:|messageId/.test(res.text), `${res.status}`);
}

console.log(`\n${total} checks, ${findings} findings; probe batch ${batchId}`);
process.exitCode = findings ? 1 : 0;
