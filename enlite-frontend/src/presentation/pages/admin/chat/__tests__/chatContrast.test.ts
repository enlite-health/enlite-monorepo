import { describe, it, expect } from 'vitest';
// @ts-expect-error untyped JS config
import config from '../../../../../../tailwind.config.js';

/** Contrast guard for the chat inbox palette: every text pair must reach WCAG AAA (7:1). */
const inbox: Record<string, string> = config.theme.extend.colors.inbox;
const WHITE = '#ffffff';

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const channel = parseInt(hex.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

const background = (name: string): string => (name === 'white' ? WHITE : inbox[name]);

const PAIRS: [string, string][] = [
  ...['ink', 'muted'].flatMap((text) =>
    ['white', 'tint', 'soft', 'page'].map((bg): [string, string] => [text, bg]),
  ),
  ...['white', 'tint', 'soft'].map((bg): [string, string] => ['brand', bg]),
  ['white', 'solid'],
];

describe('chat inbox palette contrast', () => {
  it.each(PAIRS)('%s on %s is at least 7:1', (text, bg) => {
    expect(ratio(background(text), background(bg))).toBeGreaterThanOrEqual(7);
  });
});
