// Light or dark, remembered. index.html applies the saved choice before the first paint.
import { useSyncExternalStore } from 'react';

export type Theme = 'light' | 'dark';

const KEY = 'diva.theme';
const listeners = new Set<() => void>();

const current = (): Theme => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');

export function setTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  const bar = getComputedStyle(document.documentElement).getPropertyValue('--surface').trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bar);
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // storage blocked: the choice lasts until the page reloads
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

// The third argument is for rendering outside a browser (tests): there is no saved choice there.
export const useTheme = () => useSyncExternalStore(subscribe, current, (): Theme => 'light');
