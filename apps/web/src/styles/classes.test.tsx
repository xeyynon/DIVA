import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { VerifyResultView } from '../components/VerifyResultView';

const css = readFileSync(new URL('./app.css', import.meta.url), 'utf8');

/** The class names styled in one section of app.css, which starts at its heading comment. */
function classesStyledIn(heading: string) {
  const [, rest] = css.split(`/* ---------- ${heading} ---------- */`);
  const section = rest!.split('/* ----------')[0]!.replace(/\/\*[\s\S]*?\*\//g, '');
  return new Set([...section.matchAll(/\.([a-z][\w-]*)/g)].map((m) => m[1]!));
}

describe('public check result', () => {
  it("FE-B2: shares no class with the certificate page's layout", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <VerifyResultView
          result={{ certificateNumber: 'DIVA-2026-000123', status: 'VALID', holderNameMasked: 'A*** E***', checkedAt: '2026-11-28T06:00:00.000Z' }}
        />
      </MemoryRouter>,
    );
    const used = [...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1]!.split(/\s+/));
    const certificatePage = classesStyledIn("the holder's certificate");
    expect(certificatePage.size).toBeGreaterThan(10); // the section was found
    expect(used.filter((name) => certificatePage.has(name))).toEqual([]);
  });
});

describe('certificate text on a phone', () => {
  // On a 390 px screen the 1200-unit drawing is 358 px wide.
  const scale = 358 / 1200;
  // What each `@media (max-width: 640px)` block holds: it ends at the first closing brace in the first column.
  const phone = css
    .split('@media (max-width: 640px) {')
    .slice(1)
    .map((rest) => rest.split(/^[}]/m)[0])
    .join(' ');
  const size = (source: string, name: string) =>
    [...source.matchAll(new RegExp(`[.]cert text[.]${name} [{][^}]*font-size: ([0-9]+)px`, 'g'))].at(-1)?.[1];

  it.each(['issuer', 'title', 'small', 'holder', 'course', 'label', 'fact', 'number'])('FE-B3: cert-%s is at least 9 px', (part) => {
    const units = Number(size(phone, `cert-${part}`) ?? size(css, `cert-${part}`));
    expect(units * scale).toBeGreaterThanOrEqual(9);
  });
});
