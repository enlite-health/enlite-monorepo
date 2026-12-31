/** WCAG 2.1 contrast math, shared by the unit tests and the Playwright helpers. No DOM, no runner. */
export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

export type Rgb = Omit<Rgba, 'a'>;

export function parseCssColor(css: string): Rgba {
  const m = css.match(/rgba?\(([^)]+)\)/);
  if (!m) throw new Error(`Cor não reconhecida (esperava rgb()/rgba()): "${css}"`);
  const parts = m[1].split(',').map((s) => parseFloat(s.trim()));
  const [r, g, b, a] = parts;
  return { r, g, b, a: a === undefined ? 1 : a };
}

/** `#rrggbb` as the `rgb()` the browser reports for it. */
export const cssRgb = (hex: string): string => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;

function channelLuminance(channel255: number): number {
  const s = channel255 / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance({ r, g, b }: Rgb): number {
  return 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b);
}

/**
 * Composita `fg` (que pode ter alpha < 1) sobre `bg` OPACO — "o que o olho
 * vê" de verdade, não a cor nominal do canal `color`.
 */
export function compositeOverOpaqueBackground(fg: Rgba, bg: Rgb): Rgb {
  return {
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
  };
}

/** Razão de contraste WCAG 2.1 (fórmula (L1+0.05)/(L2+0.05), L1 ≥ L2) entre duas cores CSS `rgb()`/`rgba()`. */
export function contrastRatioFromCss(fgCss: string, bgCss: string): number {
  const fg = parseCssColor(fgCss);
  const bg = parseCssColor(bgCss);
  const composited = compositeOverOpaqueBackground(fg, bg);
  const l1 = relativeLuminance(composited);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}
