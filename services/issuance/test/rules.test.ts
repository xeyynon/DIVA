// Pure rules: numbering, eligibility, who may see a batch, the WhatsApp -> SMS fallback, the PDF download token.
import { describe, it, expect } from 'vitest';
import { canSeeBatch, eligibleCandidates, formatCertificateNumber } from '../src/domain/certificate';
import { publicJwkOf } from '../src/domain/credential';
import { attemptDelivery, type Channel } from '../src/delivery/policy';
import { printable, renderCertificatePdf, type PdfInput } from '../src/pdf';
import { candidateLink, isDownloadToken, newDownloadToken, pdfLink, verifyLink } from '../src/domain/download';
import { candidates } from './support';

describe('certificate numbers and eligibility', () => {
  it('formats DIVA-<year>-<6 digits> and refuses anything outside it', () => {
    expect(formatCertificateNumber(2026, 123)).toBe('DIVA-2026-000123');
    expect(() => formatCertificateNumber(2026, 1_000_000)).toThrow(/out of range/);
    expect(() => formatCertificateNumber(2026, 0)).toThrow(/out of range/);
  });

  it('keeps eligible candidates only, one per candidate id', () => {
    const list = candidates(2, 'ENR', 1);
    expect(eligibleCandidates([...list, list[0]!]).map((c) => c.candidateId)).toEqual(['ENR-001', 'ENR-002']);
  });

  it('a centre sees its own batch, an officer their district, the state office all', () => {
    const batch = { centreId: 'C-1', district: 'North' };
    const user = (role: 'CENTRE' | 'DISTRICT_OFFICER' | 'STATE_OFFICER', extra = {}) => ({ sub: 'u', name: 'n', role, ...extra });
    expect(canSeeBatch(user('CENTRE', { centreId: 'C-1' }), batch)).toBe(true);
    expect(canSeeBatch(user('CENTRE', { centreId: 'C-2', district: 'North' }), batch)).toBe(false);
    expect(canSeeBatch(user('CENTRE'), batch)).toBe(false);
    expect(canSeeBatch(user('DISTRICT_OFFICER', { district: 'North' }), batch)).toBe(true);
    expect(canSeeBatch(user('DISTRICT_OFFICER', { district: 'South' }), batch)).toBe(false);
    expect(canSeeBatch(user('STATE_OFFICER'), batch)).toBe(true);
  });
});

describe('delivery attempt', () => {
  const message = { to: '+910000000001', certificateNumber: 'DIVA-2026-000001', link: 'x', idempotencyKey: 'k' };
  async function run(failing: Channel[], resume?: Channel, lastAttempt?: boolean) {
    const calls: Channel[] = [];
    const result = await attemptDelivery(
      async (channel) => {
        calls.push(channel);
        if (failing.includes(channel)) throw new Error('down');
      },
      message,
      async () => {},
      resume,
      lastAttempt,
    );
    return { calls, result };
  }

  it('WhatsApp first; SMS only when WhatsApp fails', async () => {
    expect(await run([])).toEqual({ calls: ['whatsapp'], result: { ok: true, channel: 'whatsapp' } });
    expect(await run(['whatsapp'])).toEqual({ calls: ['whatsapp', 'sms'], result: { ok: true, channel: 'sms' } });
  });

  it('reports both errors when neither channel works', async () => {
    const { result } = await run(['whatsapp', 'sms']);
    expect(result).toEqual({ ok: false, error: 'whatsapp: down; sms: down' });
  });

  it('resumes on the channel that was in flight when a worker died', async () => {
    expect((await run([], 'sms')).calls).toEqual(['sms']);
  });

  it('does not switch channel while the in-flight one may already have delivered', async () => {
    expect(await run(['whatsapp'], 'whatsapp')).toEqual({
      calls: ['whatsapp'],
      result: { ok: false, error: 'whatsapp: down', unresolved: 'whatsapp' },
    });
  });

  it('on the last attempt the other channel is tried too, so the message still gets through', async () => {
    expect(await run(['whatsapp'], 'whatsapp', true)).toEqual({
      calls: ['whatsapp', 'sms'],
      result: { ok: true, channel: 'sms' },
    });
  });

  it('does not send if the in-flight marker cannot be saved', async () => {
    let sends = 0;
    await expect(
      attemptDelivery(async () => void sends++, message, async () => Promise.reject(new Error('db down'))),
    ).rejects.toThrow('db down');
    expect(sends).toBe(0);
  });
});

describe('certificate PDF', () => {
  const base: PdfInput = {
    certificateNumber: 'DIVA-2026-000001',
    holderName: 'Test Person',
    courseName: 'Sample Course',
    issuerName: 'DIVA Skills Programme (sample issuer)',
    issuedAt: new Date('2026-11-28T10:00:00.000Z'),
    status: 'VALID',
    verifyUrl: 'http://web.test/verify/DIVA-2026-000001',
  };
  const long = 'Very Long Sample Name '.repeat(9).trim(); // 197 characters

  it.each<[string, Partial<PdfInput>]>([
    ['valid', {}],
    ['cancelled, with long texts', { status: 'CANCELLED', holderName: long, courseName: long, issuerName: long }],
    ['replaced, one unbroken word', { status: 'REPLACED', replacedBy: 'DIVA-2026-000002', holderName: 'X'.repeat(200) }],
    ['a long web address', { verifyUrl: `http://${'host'.repeat(60)}.test/verify/DIVA-2026-000001` }],
    // the built-in fonts cannot draw these letters: a statement is printed instead, and the download works
    ['Tamil and Devanagari names', { holderName: 'ரவி குமார் रवि कुमार' }],
  ])('is one landscape A4 page: %s', async (_name, extra) => {
    const pdf = (await renderCertificatePdf({ ...base, ...extra })).toString('latin1');
    expect(pdf.startsWith('%PDF-')).toBe(true);
    expect(pdf.match(/\/Type \/Page(?!s)/g)).toHaveLength(1);
    expect(pdf).toContain('[0 0 841.89 595.28]');
  });
});

describe('what the PDF can print', () => {
  it('keeps Latin names, also with accents typed as separate marks', () => {
    for (const name of ['Asha Test', 'José Müller-O’Brien', 'Zoë Šimek']) expect(printable(name, 'Name')).toBe(name);
    expect(printable('Jose\u0301   Test', 'Name')).toBe('José Test');
  });

  it('says so instead of printing wrong letters', () => {
    for (const name of ['ரவி குமார்', 'रवि कुमार', 'Łukasz Test']) {
      expect(printable(name, 'Name')).toBe('[Name not printable here: see the online certificate]');
    }
  });
});

describe('download token and public key', () => {
  it('tokens are long, random and matched exactly', () => {
    const token = newDownloadToken();
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(newDownloadToken()).not.toBe(token);
    expect(isDownloadToken(token, token)).toBe(true);
    for (const wrong of [newDownloadToken(), token.slice(1), '', undefined, [token]]) {
      expect(isDownloadToken(token, wrong)).toBe(false);
    }
    expect(isDownloadToken('', '')).toBe(false);
  });

  it('builds the contract links', () => {
    expect(candidateLink('http://web.test/', 'DIVA-2026-000001', 'tok')).toBe(
      'http://web.test/certificate/DIVA-2026-000001?t=tok',
    );
    expect(pdfLink('http://web.test/', 'DIVA-2026-000001', 'tok')).toBe(
      'http://web.test/api/issuance/certificates/DIVA-2026-000001/pdf?t=tok',
    );
    expect(verifyLink('http://web.test', 'DIVA-2026-000001')).toBe('http://web.test/verify/DIVA-2026-000001');
  });

  it('the published JWK never carries the private part', () => {
    const jwk = publicJwkOf(JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'pub', d: 'private', kid: 'k1' }));
    expect(jwk).toEqual({ kty: 'OKP', crv: 'Ed25519', x: 'pub', kid: 'k1', alg: 'EdDSA', use: 'sig' });
  });
});
