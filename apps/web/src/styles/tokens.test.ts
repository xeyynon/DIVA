import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';

const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
const [lightCss, darkCss = ''] = read('./tokens.css').split(":root[data-theme='dark']");
const parse = (css: string) => Object.fromEntries([...css.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})\b/g)].map((m) => [m[1]!, m[2]!]));
const THEMES = { light: parse(lightCss!), dark: { ...parse(lightCss!), ...parse(darkCss) } };
let tokens = THEMES.light;

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string) {
  const [low, high] = [luminance(tokens[a]!), luminance(tokens[b]!)].sort((x, y) => x - y);
  return (high! + 0.05) / (low! + 0.05);
}

describe.each(['light', 'dark'] as const)('%s theme colours', (theme) => {
  beforeEach(() => {
    tokens = THEMES[theme];
  });

  it.each([
    ['text', 'surface'],
    ['text', 'bg'],
    ['text-muted', 'surface'],
    ['text-muted', 'bg'],
    ['action', 'surface'],
    ['action', 'bg'],
    ['on-action', 'action'],
    ['on-action', 'action-hover'],
    ['danger-text', 'surface'],
    ['text', 'paper'],
    ['text', 'bg-2'],
    ['text-muted', 'bg-2'],
    ['action', 'bg-2'],
    ['danger-text', 'bg'],
    ['ok-text', 'bg'],
    ['cert-ink', 'cert-paper'],
    ['cert-muted', 'cert-paper'],
    ['cert-bad', 'cert-paper'],
    ['cert-accent', 'cert-paper'],
    ['text', 'shade'],
    ['text-muted', 'shade'],
    ['action', 'shade'],
    ['text-muted', 'paper'],
    ['ok-text', 'paper'],
    ['warn-text', 'paper'],
    ['danger-text', 'paper'],
    ['action', 'paper'],
    ['ok-text', 'surface'],
    ['warn-text', 'surface'],
  ])('%s on %s is at least 4.5:1', (fg, bg) => {
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['surface', 'bg'])('field edge on %s is at least 3:1', (bg) => {
    expect(contrast('field-line', bg)).toBeGreaterThanOrEqual(3);
  });

  it('are the only place a literal colour is written', () => {
    expect(read('./app.css')).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i);
  });
});

// Glass is see-through, so measure it blended over the darkest and lightest things it can cover.
describe.each(['light', 'dark'] as const)('%s theme glass', (theme) => {
  const [, css] = theme === 'light' ? ['', lightCss!] : ['', darkCss];
  const [, r, g, b, a] = /--glass-bg:\s*rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/.exec(css!)!.map(Number);
  const over = (hex: string) =>
    '#' + [r!, g!, b!].map((c, i) => Math.round(c * a! + parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) * (1 - a!)).toString(16).padStart(2, '0')).join('');

  it.each(['text', 'text-muted', 'action'])('%s stays at least 4.5:1', (ink) => {
    for (const behind of ['bg', 'shade', 'text', 'action']) {
      tokens = { ...THEMES[theme], glass: over(THEMES[theme][behind]!) };
      expect(contrast(ink, 'glass'), `over ${behind}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
