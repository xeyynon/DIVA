import { describe, expect, it, vi } from 'vitest';
import { focusAfterReload } from './focusAfter';

const documentWith = (id: string) => {
  const element = { focus: vi.fn() };
  return { element, doc: { getElementById: (asked: string) => (asked === id ? (element as unknown as HTMLElement) : null) } };
};

describe('keeping the keyboard where it was', () => {
  it('RV-B2: focuses the remembered cell once the list is back, and only once', () => {
    const wanted = { current: 'status-c1' as string | undefined };
    const { element, doc } = documentWith('status-c1');
    focusAfterReload(wanted, false, doc); // still loading
    expect(element.focus).not.toHaveBeenCalled();
    focusAfterReload(wanted, true, doc);
    focusAfterReload(wanted, true, doc);
    expect(element.focus).toHaveBeenCalledTimes(1);
  });

  it('does nothing when no cell was remembered', () => {
    const { element, doc } = documentWith('status-c1');
    focusAfterReload({ current: undefined }, true, doc);
    expect(element.focus).not.toHaveBeenCalled();
  });
});
