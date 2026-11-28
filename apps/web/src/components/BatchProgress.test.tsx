import type { BatchStatus } from '@diva/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BatchProgress } from './BatchProgress';

const render = (props: Parameters<typeof BatchProgress>[0]) => renderToStaticMarkup(<BatchProgress {...props} />);
/** The text of the step marked as current. */
const current = (html: string) =>
  (/<li[^>]*aria-current="step"[^>]*>(.*?)<\/li>/.exec(html)?.[1] ?? '').replace(/<[^>]+>/g, ' ');

describe('batch progress', () => {
  it.each<[BatchStatus, string]>([
    ['DRAFT', 'Submitted'],
    ['SUBMITTED', 'District approval'],
    ['DISTRICT_APPROVED', 'State approval'],
    ['RETURNED', 'Returned'],
    ['REJECTED', 'Rejected'],
  ])('marks exactly one current step for %s', (status, name) => {
    const html = render({ status });
    expect(html.match(/aria-current="step"/g)).toHaveLength(1);
    expect(current(html)).toContain(name);
    expect(html.match(/<li/g)).toHaveLength(5);
  });

  it('shows the votes only when it is told them', () => {
    expect(render({ status: 'SUBMITTED', votes: 1 })).toContain('1 of 2 approved');
    expect(render({ status: 'SUBMITTED' })).not.toMatch(/\d of \d/);
  });

  it('stops clearly for a returned and a rejected batch, with different words', () => {
    expect(render({ status: 'RETURNED' })).toContain('starts again on resubmit');
    expect(render({ status: 'REJECTED' })).toContain('cannot be resubmitted');
    expect(render({ status: 'RETURNED' })).not.toContain('fix');
  });

  it('BW-B3: never claims certificates it was not told about', () => {
    const unknown = render({ status: 'STATE_APPROVED', eligible: 68 });
    expect(unknown).toContain('Count not available');
    expect(unknown).not.toContain('aria-current');
    expect(unknown.match(/batch-progress-done/g)).toHaveLength(4);
    expect(render({ status: 'STATE_APPROVED', eligible: 0 })).toContain('No eligible candidates');
  });

  it('BW-B3: is still waiting only while no certificate is listed', () => {
    expect(current(render({ status: 'STATE_APPROVED', certificates: 0, eligible: 68 }))).toContain('None listed');
  });

  it.each([
    [68, '68 issued, 68 eligible'],
    [1, '1 issued, 68 eligible. The others already held one for this course.'],
    [69, '69 issued, 68 eligible. Includes replacements.'],
  ])('BW-B3: shows issuing as finished with %i certificates listed', (certificates, detail) => {
    const html = render({ status: 'STATE_APPROVED', certificates, eligible: 68 });
    expect(html).toContain(detail);
    expect(html).not.toContain('aria-current');
    expect(html.match(/batch-progress-done/g)).toHaveLength(5);
  });
});
