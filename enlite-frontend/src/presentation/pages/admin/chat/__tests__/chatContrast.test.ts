import { describe, it, expect } from 'vitest';
import { contrastRatioFromCss, cssRgb } from '../../../../../test/contrast';
// @ts-expect-error untyped JS config
import config from '../../../../../../tailwind.config.js';

/** Contrast guard for the chat inbox palette: every text pair must reach WCAG AAA (7:1). */
const inbox: Record<string, string> = config.theme.extend.colors.inbox;
const WHITE = '#ffffff';

const background = (name: string): string => cssRgb(name === 'white' ? WHITE : inbox[name]);

const PAIRS: [string, string][] = [
  ...['ink', 'muted'].flatMap((text) =>
    ['white', 'tint', 'soft', 'page'].map((bg): [string, string] => [text, bg]),
  ),
  ...['white', 'tint', 'soft'].map((bg): [string, string] => ['brand', bg]),
  ['white', 'solid'],
];

describe('chat inbox palette contrast', () => {
  it.each(PAIRS)('%s on %s is at least 7:1', (text, bg) => {
    expect(contrastRatioFromCss(background(text), background(bg))).toBeGreaterThanOrEqual(7);
  });
});
