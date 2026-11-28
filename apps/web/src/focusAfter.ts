/** Focuses the element remembered before a reload, once the new content is on screen. */
export function focusAfterReload(wanted: { current: string | undefined }, loaded: boolean, doc: Pick<Document, 'getElementById'>) {
  if (!loaded || wanted.current === undefined) return;
  doc.getElementById(wanted.current)?.focus();
  wanted.current = undefined;
}
