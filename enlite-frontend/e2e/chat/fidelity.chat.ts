/**
 * Spec 134, F14-1-27: the chat screen measured against the Figma values of §D.3 (frames 197:57835, 199:58474,
 * 200:60277 and 200:62074) and every text of the page against a 7:1 contrast. Screenshots and measures go to
 * `E2E_CHAT_EVIDENCE_DIR`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { seed } from './seed';
import { bubble, closeSessions, enter, row, say } from './session';

const OUT = process.env.E2E_CHAT_EVIDENCE_DIR ?? 'test-results/chat-fidelity';
const SIZE = { width: 1440, height: 900 };

const rgb = (hex: string): string => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
const INK = rgb('#0d054b');
const MUTED = rgb('#434c69');
const BRAND = rgb('#1f3da8');
const SOLID = rgb('#2447c2');
const LINE = rgb('#dfe4f4');
const INPUT = rgb('#80879f');
const PAGE = rgb('#f6f8ff');
const SOFT = rgb('#f3f5fd');
const TINT = rgb('#edf1ff');
const RING = rgb('#c9d5f9');
const DISC = rgb('#dbe3fc');
const WHITE = rgb('#ffffff');

/** A number is pixels, 1px of tolerance. A string is exact. `width`/`height` are the box on screen. */
type Expected = Record<string, number | string>;
interface Measure { row: string; node: string; element: string; property: string; figma: number | string; measured: number | string; ok: boolean }
const measures: Measure[] = [];

const type = (size: number, line: number, weight?: number): Expected => ({
  fontSize: size,
  lineHeight: line,
  ...(weight ? { fontWeight: String(weight) } : {}),
});
const box = (width: number, height: number): Expected => ({ width, height });
const pad = (x: number, y?: number): Expected => ({
  paddingLeft: x,
  paddingRight: x,
  ...(y === undefined ? {} : { paddingTop: y, paddingBottom: y }),
});
const border = (side: 'Top' | 'Right' | 'Bottom' | 'Left', color: string): Expected => ({
  [`border${side}Width`]: 1,
  [`border${side}Color`]: color,
});

async function measure(row_: string, node: string, element: string, target: Locator, expected: Expected): Promise<void> {
  await expect(target.first(), `${row_}: ${element}`).toBeVisible();
  const got = await target.first().evaluate((el, properties) => {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return properties.map((p) => {
      if (p === 'width') return rect.width;
      if (p === 'height') return rect.height;
      return (style as unknown as Record<string, string>)[p];
    });
  }, Object.keys(expected));
  Object.entries(expected).forEach(([property, figma], i) => {
    const raw = got[i];
    const measured = typeof figma === 'number' ? Math.round(parseFloat(String(raw)) * 100) / 100 : String(raw);
    // A radius of "full" is any value of at least half the box: 999 in the design, 9999 in Tailwind.
    const ok =
      property === 'boxShadow'
        ? String(measured).endsWith(String(figma)) // Tailwind puts two empty shadows before the real one
        : typeof figma === 'string'
        ? measured === figma
        : property === 'borderTopLeftRadius' && figma === 999
          ? (measured as number) >= 999
          : Math.abs((measured as number) - figma) <= 1;
    measures.push({ row: row_, node, element, property, figma, measured, ok });
  });
}

/** Every element of the page that paints text of its own, with the contrast against what is behind it. */
function contrasts(page: Page): Promise<{ tag: string; font: string; where: string; ratio: number }[]> {
  return page.getByTestId('chat-page').evaluate((root) => {
    type Rgba = [number, number, number, number];
    const parse = (value: string): Rgba => {
      const n = value.match(/[\d.]+/g)!.map(Number);
      return [n[0], n[1], n[2], n[3] ?? 1];
    };
    const over = (top: Rgba, under: Rgba): Rgba => [
      ...([0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])) as [number, number, number]),
      1,
    ];
    const background = (el: Element | null): Rgba => {
      if (!el) return [255, 255, 255, 1];
      const own = parse(getComputedStyle(el).backgroundColor);
      return own[3] === 1 ? own : over(own, background(el.parentElement));
    };
    const luminance = (c: Rgba) =>
      [0, 1, 2]
        .map((i) => c[i] / 255)
        .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const ratio = (a: Rgba, b: Rgba) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    return [root, ...root.querySelectorAll('*')].flatMap((el) => {
      const field = el instanceof HTMLTextAreaElement;
      const text = field || [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim());
      const rect = el.getBoundingClientRect();
      if (!text || rect.width <= 1 || rect.height <= 1) return []; // nothing painted (`sr-only` included)
      const behind = background(el);
      const color = parse(getComputedStyle(el, field && !el.value ? '::placeholder' : null).color);
      return [{ tag: el.tagName.toLowerCase(), font: getComputedStyle(el).fontFamily.split(',')[0], where: el.closest('[data-testid]')?.getAttribute('data-testid') ?? '', ratio: ratio(over(color, behind), behind) }];
    });
  });
}

const contrastRuns: { frame: string; elements: number; lowest: number }[] = [];

async function capture(page: Page, frame: string): Promise<void> {
  await page.mouse.move(0, 0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    (document.activeElement as HTMLElement | null)?.blur();
  });
  await page.screenshot({ path: path.join(OUT, `tela-${frame}.png`), animations: 'disabled' });
  const found = await contrasts(page);
  expect(found.length, `${frame}: no text element measured`).toBeGreaterThan(0);
  const lowest = Math.min(...found.map((f) => f.ratio));
  contrastRuns.push({ frame, elements: found.length, lowest: Math.round(lowest * 100) / 100 });
  expect(found.filter((f) => f.ratio < 7), `${frame}: below 7:1`).toEqual([]);
  expect(found.filter((f) => f.font !== '"Atkinson Hyperlegible Next"'), `${frame}: another font`).toEqual([]);
}

test.use({ viewport: SIZE });
test.afterEach(closeSessions);

test('fidelity: the four frames match the values of the design and keep 7:1', async ({ browser }) => {
  mkdirSync(OUT, { recursive: true });
  const data = await seed();
  const provider = await data.device(data.provider, data.cases[0].conversationId);
  await provider.send('CANARIO-134 hola');
  const b = await enter(browser, data.b, data.cases[1]);
  await say(b, 'CANARIO-134 otro equipo');

  // 19.1: an open conversation, with a message of each side and another conversation unread.
  const a = await enter(browser, data.a, data.cases[0]);
  await say(a, 'CANARIO-134 respuesta');
  await row(b, data.cases[0]).click();
  await expect(bubble(a, 'CANARIO-134 respuesta')).toContainText('Leído');
  const id = (testid: string) => a.getByTestId(testid);
  const open = row(a, data.cases[0]);
  const other = row(a, data.cases[1]);
  await expect(other.getByTestId('chat-row-unread')).toBeVisible();
  await capture(a, '19.1');

  await measure('breadcrumb', '197:58002', 'bar', id('chat-breadcrumb'), { height: 64, ...pad(32), ...border('Bottom', LINE), backgroundColor: WHITE });
  await measure('breadcrumb', '197:58002', 'text', id('chat-breadcrumb').locator('h1'), type(14, 20));
  const column = id('chat-list').locator('..');
  await measure('list', '197:58258', 'column', column, { width: 400, ...border('Right', LINE) });
  const filters = id('chat-filter-all').locator('..');
  await measure('filter', '197:58284', 'row', filters, { ...pad(16, 16), columnGap: 6 });
  const pill = { height: 32, ...pad(12), borderTopLeftRadius: 999 };
  await measure('filter active', '197:58284', 'pill', id('chat-filter-all'), {
    ...pill, backgroundColor: WHITE, color: INK,
    boxShadow: 'rgba(13, 5, 75, 0.08) 0px 4px 6px -1px',
  });
  await measure('filter inactive', '197:58296', 'pill', id('chat-filter-unread'), { ...pill, backgroundColor: SOFT, color: MUTED });
  await measure('filter active', '197:58284', 'text', id('chat-filter-all').locator('span'), type(14, 20, 500));
  await measure('conversation selected', '197:58335', 'row', open, { ...pad(16, 12), ...border('Bottom', LINE), backgroundColor: TINT });
  await measure('conversation', '197:58408', 'row', other, { ...pad(16, 12), backgroundColor: WHITE });
  await measure('conversation', '197:58335', 'columns', open.locator(':scope > span'), { columnGap: 12 });
  const avatar = other.locator(':scope > span > :first-child');
  await measure('conversation', '197:58335', 'avatar', avatar, { ...box(48, 48), backgroundColor: TINT });
  await measure('conversation', '197:58335', 'avatar text', avatar.getByText(/\S/).or(avatar).last(), { color: BRAND, fontSize: 14, fontWeight: '600' });
  await measure('row title', '197:58335', 'title', other.getByTestId('chat-row-title'), { ...type(14, 20, 600), color: INK, textOverflow: 'ellipsis' });
  await measure('row time', '197:58335', 'time, read', open.getByTestId('chat-row-time'), { ...type(12, 18), color: MUTED });
  await measure('row time', '197:58335', 'time, unread', other.getByTestId('chat-row-time'), { color: BRAND });
  await measure('row preview', '197:58335', 'preview', other.getByTestId('chat-row-preview'), { ...type(14, 20), color: MUTED, textOverflow: 'ellipsis', whiteSpace: 'nowrap' });
  await measure('row unread', '44:5817', 'badge', other.getByTestId('chat-row-unread'), {
    ...box(22, 22), borderTopLeftRadius: 999, backgroundColor: SOLID, color: WHITE, fontSize: 12, fontWeight: '600',
  });
  const channel = other.getByTestId('chat-row-channel');
  await measure('row channel', '197:58335', 'chip', channel, {
    ...type(12, 18), color: MUTED, ...border('Top', LINE), borderTopLeftRadius: 12, ...pad(6, 2),
  });
  await measure('row channel', '197:58335', 'space above', channel.locator('..'), { paddingTop: 4 });

  const header = id('chat-header');
  await measure('header', '197:58778', 'bar', header, { ...pad(24, 12), columnGap: 12, ...border('Bottom', LINE) });
  await measure('header', '197:58793', 'avatar', header.locator('[data-clarity-mask] > :first-child'), box(40, 40));
  await measure('header', '197:58793', 'title', header.locator('h2'), { ...type(14, 20, 600), color: INK });
  await measure('header', '197:58793', 'subtitle', id('chat-header-subtitle'), { ...type(12, 18), color: MUTED });
  await measure('info button', '197:58847', 'button', id('chat-info-button'), { ...box(40, 40), borderTopLeftRadius: 999 });
  await measure('info button', '197:58847', 'icon', id('chat-info-button').locator('svg'), box(20, 20));
  const notice = id('chat-notice');
  await measure('notice', '197:58853', 'strip', notice, { backgroundColor: TINT, ...pad(24, 8), columnGap: 8 });
  await measure('notice', '197:58857', 'lock', notice.locator('svg'), box(14, 14));
  await measure('notice', '197:58857', 'text', notice.locator('p'), { ...type(12, 18), color: MUTED });
  await measure('scroll', '197:58858', 'area', id('chat-scroll'), { backgroundColor: PAGE, ...pad(48, 24) });
  await measure('scroll', '197:58858', 'messages', id('chat-scroll').getByRole('log'), { rowGap: 8 });
  await measure('day', '196:56633', 'label', id('chat-day'), {
    backgroundColor: WHITE, ...border('Top', LINE), borderTopLeftRadius: 12, ...pad(12, 6), justifySelf: 'center',
  });
  await measure('day', '196:56633', 'text', id('chat-day').locator('span'), { ...type(12, 18), color: MUTED });

  const bubbleShape = { borderTopLeftRadius: 12, ...pad(14, 10) };
  const received = bubble(a, 'CANARIO-134 hola');
  const balloon = (message: Locator, text: string) => message.getByText(text, { exact: true }).locator('..');
  await measure('bubble received', 'I197:59057;3180:184109', 'balloon', balloon(received, 'CANARIO-134 hola'), { ...bubbleShape, backgroundColor: SOFT, color: INK });
  await measure('bubble received', 'I197:59057;3180:184109', 'text', received.getByText('CANARIO-134 hola', { exact: true }), type(14, 20));
  await measure('bubble received', 'I197:59057;3180:184109', 'time', received.getByText(/^\d\d:\d\d$/), { fontSize: 12, color: MUTED });
  await measure('bubble received', 'I197:59057;3180:184109', 'column', balloon(received, 'CANARIO-134 hola').locator('..'), { maxWidth: 480 });
  await measure('bubble received', 'I197:59057;3180:184109', 'line', received, { columnGap: 12 });
  const author = received.locator(':scope > :first-child');
  await measure('bubble received', 'I197:59057;3180:184109', 'avatar', author, { ...box(28, 28), backgroundColor: SOLID, color: WHITE });
  await measure('bubble received', 'I197:59057;3180:184109', 'author', received.locator(':scope > div > span'), { ...type(12, 18), color: MUTED, paddingLeft: 14 });
  const sent = bubble(a, 'CANARIO-134 respuesta');
  await measure('bubble sent', 'I197:59123;3180:184103', 'balloon', balloon(sent, 'CANARIO-134 respuesta'), { ...bubbleShape, backgroundColor: SOLID, color: WHITE });
  await measure('bubble sent', 'I197:59123;3180:184103', 'text', sent.getByText('CANARIO-134 respuesta', { exact: true }), type(14, 20));
  await measure('bubble sent', 'I197:59123;3180:184103', 'time', sent.getByText(/^\d\d:\d\d$/), { fontSize: 12, color: WHITE });
  await measure('bubble sent', 'I197:59123;3180:184103', 'icon', sent.locator('svg'), box(14, 14));
  const field = id('chat-composer');
  await measure('composer', '197:58859', 'area', field.locator('..'), { ...pad(24, 12), ...border('Top', LINE) });
  await measure('composer', '197:58898', 'field', field, {
    height: 40, minHeight: 40, borderTopLeftRadius: 20, ...border('Top', INPUT), ...type(14, 20),
  });
  await measure('composer', '197:58898', 'send', id('chat-send'), { ...box(40, 40), borderTopLeftRadius: 999, backgroundColor: SOLID });

  // 19.3: the team panel open.
  await id('chat-info-button').click();
  const panel = id('chat-info-panel');
  await expect(panel.getByRole('listitem')).toHaveCount(5);
  await capture(a, '19.3');
  await measure('info panel', '199:59440', 'column', panel, { width: 360, ...border('Left', LINE), ...pad(24, 16), rowGap: 12 });
  await measure('info panel', '199:59440', 'title', panel.locator('h3'), type(16, 24, 500));
  await measure('info panel', '199:59440', 'team avatar', panel.locator('[data-clarity-mask] > :first-child'), box(48, 48));
  const member = panel.getByRole('listitem').first();
  await measure('info panel', '199:59440', 'member', member, { columnGap: 10 });
  await measure('info panel', '199:59440', 'member avatar', member.locator(':scope > :first-child'), box(32, 32));
  await measure('info panel', '199:59440', 'member name', member.locator('p').first(), { ...type(14, 20, 600), color: INK });
  await measure('info panel', '199:59440', 'member detail', member.locator('p').nth(1), { ...type(12, 18), color: MUTED });

  const file = panel.getByRole('link');
  await measure('info panel', '199:59466', 'patient file', file, { borderTopLeftRadius: 999, ...pad(10, 6), columnGap: 8, color: BRAND });
  await measure('info panel', '199:59466', 'patient file icon', file.locator('svg'), box(16, 16));
  await expect(id('chat-header-subtitle')).toHaveText('5 miembros');

  // 19.10: nothing chosen, with something unread.
  await provider.send('CANARIO-134 pendiente');
  provider.close();
  const idle = await enter(browser, data.a);
  await expect(row(idle, data.cases[1]).getByTestId('chat-row-unread')).toBeVisible();
  const empty = idle.getByTestId('chat-empty-panel');
  await expect(row(idle, data.cases[0]).getByTestId('chat-row-preview')).toContainText('CANARIO-134 pendiente');
  await capture(idle, '19.10');
  await measure('empty panel', '200:62509', 'area', empty, { backgroundColor: PAGE, rowGap: 12 });
  await measure('empty panel', '200:62509', 'circle', empty.locator(':scope > span').first(), {
    ...box(64, 64), backgroundColor: DISC, ...border('Top', RING), borderTopLeftRadius: 999,
  });
  await measure('empty panel', '200:62509', 'title', empty.locator(':scope > p').first(), { ...type(20, 28, 500), color: INK });
  await measure('empty panel', '200:62509', 'text', empty.locator(':scope > p').nth(1), { ...type(14, 20), color: MUTED, width: 440 });

  // 19.11: the unread filter with everything read.
  for (const c of data.cases) {
    await row(idle, c).click();
    await expect(row(idle, c).getByTestId('chat-row-unread')).toHaveCount(0);
  }
  const done = await enter(browser, data.a);
  await done.getByTestId('chat-filter-unread').click();
  const none = done.getByTestId('chat-empty-unread');
  await expect(none).toBeVisible();
  await capture(done, '19.11');
  await measure('empty unread', '200:62444', 'block', none, { maxWidth: 400, ...pad(32), rowGap: 16 });
  await measure('empty unread', '200:62444', 'texts', none.locator(':scope > div'), {});
  await measure('empty unread', '200:62444', 'circle', none.locator(':scope > span'), {
    ...box(56, 56), backgroundColor: SOFT, ...border('Top', LINE), borderTopLeftRadius: 999,
  });
  await measure('empty unread', '200:62444', 'title', none.locator('p').first(), { ...type(24, 30, 600), color: INK });
  await measure('empty unread', '200:62444', 'message', none.locator('p').nth(1), { ...type(16, 24), color: MUTED, marginTop: 12 });

  const rows = new Set(measures.map((m) => m.node)).size;
  writeFileSync(path.join(OUT, 'measures.json'), JSON.stringify({ measures, contrastRuns }, null, 1));
  console.log(`D.3: ${new Set(measures.map((m) => m.row)).size} rows, ${rows} nodes, ${measures.length} values measured`);
  console.log(`contrast: ${contrastRuns.map((r) => `${r.frame}=${r.elements} elements (lowest ${r.lowest})`).join(', ')}`);
  expect(measures.filter((m) => !m.ok)).toEqual([]);
});
