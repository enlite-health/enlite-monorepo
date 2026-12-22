/**
 * prescreening-chat-117.prescreening.e2e.ts — a TELA do chat de pre-screening (spec 117; CA-1, 2, 4, 5, 6, 7, 9, 11).
 *
 * Mesma stack REAL da 114 (front, BFF, monolito, servico, 2 Postgres, emulador do Firebase), zero `page.route`, modelo = stub.
 * Login pela tela; mensagem digitada com click + keyboard.type + Enter. Texto TODO inventado; nada do print da referencia.
 * A regua do CA-9 e `chat-117-medidas.md` (copia da spec), lida por `chat-117-medidas.ts`: nenhum numero escrito aqui.
 * Roda SO local (o CI nao tem o servico): `--project=prescreening`.
 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import { contrastRatioFromCss, readTextContrastRatio } from '../helpers/contrast-helper';
import { readMedidas } from './chat-117-medidas';
import {
  ANSWERS, CLOSING, OFF_TOPIC, SHOT, bubbles, cleanupAll, composer, openChat, say, scrollToEnd, scroller, urlOf, type Lang,
} from './chat-117-stack';

test.setTimeout(180_000);
test.afterAll(cleanupAll);

const SIZES = [{ width: 360, height: 640 }, { width: 768, height: 600 }, { width: 1280, height: 500 }];
const hexToRgb = (hex: string) => { const n = parseInt(hex.slice(1), 16); return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`; };
const rgbToHex = (css: string) => {
  const m = css.match(/rgba?\(([^)]+)\)/);
  const [r, g, b, a] = (m?.[1] ?? '').split(',').map((s) => parseFloat(s));
  if (a !== undefined && a < 1) throw new Error(`cor com alpha: ${css}`);
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
};
const medida = (id: string) => {
  const m = readMedidas().find((x) => x.id === id);
  if (!m) throw new Error(`id ausente na regua: ${id}`);
  return m.value;
};
const css = (loc: Locator, prop: string) => loc.evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);
const box = async (loc: Locator) => {
  const b = await loc.boundingBox();
  if (!b) throw new Error('sem caixa');
  return b;
};
/** Responde as N primeiras perguntas (Enter) e, na ultima, fecha a sessao e espera o balao de fecho. */
async function answerAll(page: Page, lang: Lang): Promise<void> {
  await say(page, ANSWERS[0]);
  await say(page, ANSWERS[1]);
  await composer(page).click();
  await page.keyboard.type(ANSWERS[2]);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('chat-bubble').filter({ hasText: CLOSING[lang] })).toBeVisible({ timeout: 30_000 });
}
const luzBorders = (page: Page) =>
  bubbles(page).evaluateAll((els) => els.filter((e) => (e as HTMLElement).dataset.kind === 'luz').map((e) => getComputedStyle(e).borderTopColor));

test('117 layout: so a lista rola, cabecalho no topo e barra no fundo, em 360, 768 e 1280', async ({ page }) => {
  await openChat(page, 'es', 'CASO E2E 117 LAYOUT');
  await say(page, ANSWERS[0]);
  for (let i = 0; i < 4; i += 1) await say(page, OFF_TOPIC.es);
  for (const size of SIZES) {
    await page.setViewportSize(size);
    const list = scroller(page);
    expect(await list.evaluate((el) => el.scrollHeight - el.clientHeight), `controle: a lista tem de rolar em ${size.width}`).toBeGreaterThan(0);
    for (const at of ['top', 'end'] as const) {
      await list.evaluate((el, where) => { el.scrollTop = where === 'top' ? 0 : el.scrollHeight; }, at);
      const header = await box(page.getByTestId('chat-header'));
      const bar = await box(page.getByTestId('chat-composer'));
      const tag = `${size.width}px, lista no ${at}`;
      expect(header.y, `cabecalho.top ${tag}`).toBe(0);
      expect(header.x, `cabecalho.left ${tag}`).toBe(0);
      expect(header.width, `cabecalho ocupa a largura ${tag}`).toBe(size.width);
      expect(bar.y + bar.height, `barra.bottom ${tag}`).toBe(size.height);
      expect(bar.width, `barra ocupa a largura ${tag}`).toBe(size.width);
      const doc = await page.evaluate(() => ({ top: document.scrollingElement?.scrollTop ?? 0, h: document.documentElement.scrollHeight }));
      expect(doc, `a pagina nao rola ${tag}`).toEqual({ top: 0, h: size.height });
    }
    expect(await list.evaluate((el) => el.scrollTop), `controle: a lista rolou ${size.width}`).toBeGreaterThan(0);
  }
  await expect(page).toHaveScreenshot('layout-1280.png', { ...SHOT, mask: [page.getByTestId('chat-bubble-time'), page.getByTestId('chat-case-code')] });
});

test('117 baloes: todo balao da pessoa, resposta ou desvio, tem o mesmo fundo escuro da regua', async ({ page }) => {
  await openChat(page, 'es', 'CASO E2E 117 BALOES');
  await say(page, ANSWERS[0]);
  await say(page, OFF_TOPIC.es);
  await say(page, 'No entendi');
  const person = page.locator('[data-testid=chat-bubble][data-kind=answer], [data-testid=chat-bubble][data-kind=deviation]');
  expect(await page.locator('[data-kind=answer]').count(), 'controle: ha resposta').toBeGreaterThanOrEqual(1);
  expect(await page.locator('[data-kind=deviation]').count(), 'controle: ha desvio').toBeGreaterThanOrEqual(2);
  const fundos = await person.evaluateAll((els) => els.map((e) => getComputedStyle(e).backgroundColor));
  expect(fundos.length).toBeGreaterThanOrEqual(3);
  expect(new Set(fundos), 'um unico fundo para toda mensagem da pessoa').toEqual(new Set([hexToRgb(String(medida('user.bg')))]));
  await page.setViewportSize({ width: 360, height: 740 });
  await scrollToEnd(page);
  await expect(page).toHaveScreenshot('baloes-desvio-360.png', { ...SHOT, mask: [page.getByTestId('chat-bubble-time'), page.getByTestId('chat-case-code')] });
});

test('117 aberta: um unico balao da Luz com a borda de destaque na sessao ativa e nenhum com a sessao concluida', async ({ page }) => {
  await openChat(page, 'es', 'CASO E2E 117 ABERTA');
  const open = hexToRgb(String(medida('border.open.color')));
  const neutral = hexToRgb(String(medida('border.neutral.color')));
  const ativa = await luzBorders(page);
  expect(ativa.length, 'controle: saudacao + P1').toBeGreaterThanOrEqual(2);
  expect(ativa.filter((c) => c === open), 'sessao ativa: 1 balao de destaque').toHaveLength(1);
  expect(ativa.at(-1), 'o de destaque e o ultimo da Luz').toBe(open);
  expect(ativa.slice(0, -1).every((c) => c === neutral), 'os anteriores levam a borda neutra').toBe(true);
  await answerAll(page, 'es');
  const concluida = await luzBorders(page);
  expect(concluida.length).toBeGreaterThan(ativa.length);
  expect(concluida.filter((c) => c === open), 'COMPLETED: nenhum balao de destaque').toHaveLength(0);
  await expect(page).toHaveScreenshot('aberta-concluida-1280.png', { ...SHOT, mask: [page.getByTestId('chat-bubble-time'), page.getByTestId('chat-case-code')] });
});

test('117 responsiva: sem rolagem horizontal e sem nada fora da janela em 360, 768 e 1280', async ({ page }) => {
  await openChat(page, 'es', 'CASO E2E 117 RESPONSIVA', { width: 1280, height: 800 }, 'Barrio inventado largo');
  await say(page, `${ANSWERS[0]} acompañando a personas mayores y también a chicos en sus casas`);
  await say(page, OFF_TOPIC.es);
  for (const size of SIZES) {
    await page.setViewportSize(size);
    const m = await page.evaluate(() => {
      const list = document.querySelector('[data-testid=chat-bubble]')?.closest('.overflow-y-auto') as HTMLElement;
      const out = (sel: string) => [...document.querySelectorAll(sel)].map((e) => e.getBoundingClientRect()).filter((r) => r.left < 0 || r.right > innerWidth + 0.5).length;
      return {
        doc: [document.documentElement.scrollWidth, document.documentElement.clientWidth],
        list: [list.scrollWidth, list.clientWidth],
        fora: out('[data-testid=chat-bubble], [data-testid=chat-composer] textarea, [data-testid=chat-send], [data-testid=chat-header]'),
      };
    });
    expect(m.doc[0], `documento ${size.width}: scrollWidth <= clientWidth`).toBeLessThanOrEqual(m.doc[1]);
    expect(m.list[0], `lista ${size.width}: scrollWidth <= clientWidth`).toBeLessThanOrEqual(m.list[1]);
    expect(m.fora, `nada fora da janela em ${size.width}`).toBe(0);
    // RF-10: texto nao cortado (nem reticencias) no cabecalho, na vaga, no progresso e na pilula.
    const cortados = await page.evaluate(() => {
      const bar = document.querySelector('[data-testid=chat-context-bar]') as HTMLElement;
      const alvos: [string, Element | null][] = [
        ['vaga', document.querySelector('[data-testid=chat-job-strip]')],
        ['cabecalho', document.querySelector('[data-testid=chat-header]')],
        ['progresso', document.querySelector('[data-testid=chat-progress]')],
        ['pilula', bar.lastElementChild],
      ];
      return alvos.map(([nome, el]) => [nome, !el ? 'ausente' : [el, ...el.querySelectorAll('*')].some((e) => e.scrollWidth > e.clientWidth)] as const);
    });
    expect(cortados, `texto nao cortado em ${size.width}`).toEqual([['vaga', false], ['cabecalho', false], ['progresso', false], ['pilula', false]]);
    await expect(page.getByTestId('chat-composer').getByRole('textbox')).toBeVisible();
  }
  await expect(page).toHaveScreenshot('responsiva-1280.png', { ...SHOT, mask: [page.getByTestId('chat-bubble-time'), page.getByTestId('chat-case-code')] });
});

test('117 teclado: com a janela de 360x320 (teclado aberto) o campo e a ultima mensagem seguem visiveis', async ({ page }) => {
  await openChat(page, 'es', 'CASO E2E 117 TECLADO', { width: 360, height: 320 }); // a conversa ja abre na janela do teclado aberto
  const visiveis = async (tag: string) => {
    const bar = await box(page.getByTestId('chat-composer'));
    const campo = await box(composer(page));
    const ultimo = await box(bubbles(page).last());
    const topo = await box(page.getByTestId('chat-context-bar'));
    expect(bar.y + bar.height, `barra dentro da janela (${tag})`).toBeLessThanOrEqual(320);
    expect(campo.y, `campo dentro da janela (${tag})`).toBeGreaterThanOrEqual(0);
    expect(ultimo.y + ultimo.height, `ultimo balao acima da barra (${tag})`).toBeLessThanOrEqual(bar.y + 1);
    expect(ultimo.y, `ultimo balao abaixo da barra de contexto (${tag})`).toBeGreaterThanOrEqual(topo.y + topo.height - 1);
  };
  await composer(page).click();
  await page.keyboard.type(ANSWERS[0]);
  await visiveis('digitando');
  await page.keyboard.press('Enter');
  await expect(composer(page)).toHaveValue('', { timeout: 30_000 });
  await expect(page.getByTestId('chat-typing')).toHaveCount(0, { timeout: 30_000 });
  await visiveis('mensagem nova');
  await expect(page).toHaveScreenshot('teclado-360x320.png', { ...SHOT, mask: [page.getByTestId('chat-bubble-time'), page.getByTestId('chat-case-code')] });
});

test('117 teclado encolhe: abrindo o teclado com a conversa aberta (360x640 para 360x320) o campo e o ultimo balao seguem visiveis', async ({ page }) => {
  await openChat(page, 'es', 'CASO E2E 117 TECLADO ENCOLHE', { width: 360, height: 640 });
  await say(page, ANSWERS[0]);
  await expect(page.getByTestId('chat-typing')).toHaveCount(0, { timeout: 30_000 });
  await scrollToEnd(page);
  await page.setViewportSize({ width: 360, height: 320 }); // sem mensagem nova: so a janela encolhe
  const bar = page.getByTestId('chat-composer');
  await expect.poll(async () => {
    const b = await box(bar);
    const u = await box(bubbles(page).last());
    return u.y + u.height <= b.y + 1;
  }, { message: 'ultimo balao acima da barra apos encolher a janela' }).toBe(true);
  expect((await box(composer(page))).y, 'campo dentro da janela').toBeGreaterThanOrEqual(0);
  expect((await box(bar)).y + (await box(bar)).height, 'barra dentro da janela').toBeLessThanOrEqual(320);
});

test('117 fonte: hora, nota, separador de dia e pilula usam a mesma familia do texto do balao (e o navegador a renderiza em Lexend)', async ({ page }) => {
  await openChat(page, 'es', 'CASO E2E 117 FONTE');
  await say(page, ANSWERS[0]);
  const fam = (loc: Locator) => css(loc.first(), 'font-family');
  const texto = await fam(page.locator('[data-kind=luz] [data-clarity-mask]'));
  expect(texto, 'controle: o texto do balao e Lexend').toContain('Lexend');
  const alvos: [string, string][] = [
    ['hora (Luz)', '[data-kind=luz] [data-testid=chat-bubble-time]'],
    ['hora (pessoa)', '[data-kind=answer] [data-testid=chat-bubble-time]'],
    ['nota', '[data-testid=chat-composer-note]'],
    ['separador de dia', '[data-testid=chat-day-separator] span span'],
    ['pilula', '[data-testid=chat-context-bar] > span:last-child, [data-testid=chat-context-bar] > :last-child'],
  ];
  const tam = (loc: Locator) => css(loc.first(), 'font-size');
  expect(await tam(composer(page)), 'campo de resposta: font-size = o do texto do balao').toBe(await tam(page.locator('[data-kind=luz] [data-clarity-mask]')));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  const { root } = await cdp.send('DOM.getDocument');
  for (const [nome, sel] of alvos) {
    const loc = page.locator(sel);
    expect(await loc.count(), `controle: ${nome} existe`).toBeGreaterThanOrEqual(1);
    expect(await fam(loc), `${nome}: fontFamily = a do texto do balao`).toBe(texto);
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: sel.split(',')[0] });
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
    expect(fonts.map((f) => f.familyName), `${nome}: fonte realmente usada pelo navegador`).toEqual(['Lexend']);
  }
});

test('117 contraste: todo texto da tela (cabecalho, vaga, progresso, pilula, separador, baloes, hora, nota, guia) com razao >= 7', async ({ page }) => {
  await openChat(page, 'es', 'CASO E2E 117 CONTRASTE');
  await say(page, ANSWERS[0]);
  await say(page, OFF_TOPIC.es);
  const razoes: [string, number][] = [];
  const all = async (name: string, loc: Locator, min: number) => {
    const n = await loc.count();
    expect(n, `controle: ${name} existe`).toBeGreaterThanOrEqual(min);
    for (let i = 0; i < n; i += 1) razoes.push([`${name}#${i}`, await readTextContrastRatio(loc.nth(i))]);
  };
  const header = page.getByTestId('chat-header');
  await all('cabecalho: nome', header.locator('p').nth(0), 1);
  await all('cabecalho: papel (asistente automatico)', header.locator('p').nth(1), 1);
  await all('texto da vaga', page.getByTestId('chat-job-strip'), 1);
  await all('progresso', page.getByTestId('chat-progress'), 1);
  await all('pilula (texto x fundo da pilula)', page.getByTestId('chat-context-bar').locator('> :last-child'), 1);
  await all('separador de dia (texto x fundo dele)', page.getByTestId('chat-day-separator').locator('span span'), 1);
  const digitando = page.getByTestId('chat-typing'); // so existe enquanto a Luz responde: medido se pego
  if (await digitando.count()) await all('digitando', digitando, 1);
  await all('hora (balao da Luz)', page.locator('[data-kind=luz] [data-testid=chat-bubble-time]'), 1);
  await all('hora (balao da pessoa)', page.locator('[data-kind=answer] [data-testid=chat-bubble-time], [data-kind=deviation] [data-testid=chat-bubble-time]'), 2);
  await all('nota', page.getByTestId('chat-composer-note'), 1);
  await all('texto do balao da Luz', page.locator('[data-kind=luz] [data-clarity-mask]'), 2);
  await all('texto do balao da pessoa', page.locator('[data-kind=answer] [data-clarity-mask], [data-kind=deviation] [data-clarity-mask]'), 2);
  const guia = await composer(page).evaluate((el) => {
    const p = getComputedStyle(el, '::placeholder');
    let node: Element | null = el;
    let bg = 'rgb(255, 255, 255)';
    while (node) {
      const c = getComputedStyle(node).backgroundColor;
      if (c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') { bg = c; break; }
      node = node.parentElement;
    }
    return { fg: p.color, opacity: Number(p.opacity), bg };
  });
  expect(guia.opacity, 'texto guia sem opacidade que o clareie').toBe(1);
  razoes.push(['texto guia', contrastRatioFromCss(guia.fg, guia.bg)]);
  const baixas = razoes.filter(([, r]) => r < 7).map(([n, r]) => `${n}=${r.toFixed(2)}`);
  expect(baixas, `razoes < 7: ${baixas.join(', ')} (de ${razoes.length} medidas)`).toEqual([]);
  expect(razoes.length).toBeGreaterThanOrEqual(15);
});

const PRINT_SIZES = [{ width: 360, height: 740 }, { width: 768, height: 1024 }, { width: 1280, height: 800 }];
/** CA-12: print sem mascara para o olho, so quando pedido; esconde o aviso do emulador como o `SHOT`. */
async function eyePrint(page: Page, nome: string): Promise<void> {
  if (!process.env.CHAT_117_PRINT_DIR) return;
  await page.addStyleTag({ path: SHOT.stylePath });
  await page.screenshot({ path: `${process.env.CHAT_117_PRINT_DIR}/${nome}.png` });
}

for (const lang of ['es', 'pt-BR'] as const) {
  test(`117 jornada ${lang}: 3 respostas digitadas com Enter, fecho e print em 360, 768 e 1280`, async ({ page }) => {
    await openChat(page, lang, `CASO E2E 117 JORNADA ${lang}`);
    await say(page, ANSWERS[0]);
    await say(page, ANSWERS[1]);
    await expect(page.getByTestId('chat-typing')).toHaveCount(0, { timeout: 30_000 });
    await expect(page.locator('[data-testid=chat-bubble][data-open]'), 'sessao ativa: pergunta em aberto').toHaveCount(1);
    for (const size of PRINT_SIZES) {
      await page.setViewportSize(size);
      await scrollToEnd(page);
      await eyePrint(page, `conversa-${lang}-${size.width}`);
    }
    await composer(page).click();
    await page.keyboard.type(ANSWERS[2]);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('chat-bubble').filter({ hasText: CLOSING[lang] })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('chat-composer')).toHaveCount(0);
    expect(await bubbles(page).count()).toBeGreaterThanOrEqual(8); // saudacao + 3 perguntas + 3 respostas + fecho
    for (const size of PRINT_SIZES) {
      await page.setViewportSize(size);
      await scrollToEnd(page);
      await eyePrint(page, `jornada-${lang}-${size.width}`);
      await expect(page).toHaveScreenshot(`jornada-${lang}-${size.width}.png`, { ...SHOT, mask: [page.getByTestId('chat-bubble-time'), page.getByTestId('chat-case-code')] });
    }
  });
}

test('117 jornada volta: sair e voltar mostra o historico com a hora so nos baloes de turno', async ({ page }) => {
  const { job } = await openChat(page, 'es', 'CASO E2E 117 VOLTA');
  await say(page, ANSWERS[0]);
  await say(page, OFF_TOPIC.es);
  await page.getByTestId('chat-header').getByRole('button').first().click(); // seta de voltar
  await expect(page).not.toHaveURL(/prescreening/);
  await page.goto(urlOf(job));
  await expect(page.getByTestId('chat-progress')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('chat-typing')).toHaveCount(0, { timeout: 30_000 });
  const horas = page.getByTestId('chat-bubble-time');
  await expect(horas, 'volta com hora so o que nasceu de um turno: a resposta e a pergunta que ela abriu').toHaveCount(2);
  await expect(horas).toHaveText([/^\d{2}:\d{2}$/, /^\d{2}:\d{2}$/]);
  await expect(page.locator('[data-kind=answer] [data-testid=chat-bubble-time]')).toHaveCount(1);
  for (const n of [0, 1]) await expect(bubbles(page).nth(n).getByTestId('chat-bubble-time'), `balao ${n} (saudacao e P1) sem turno: sem hora`).toHaveCount(0);
  expect(await page.locator('[data-kind=deviation]').count(), 'o desvio nao volta (114 DF-38)').toBe(0);
  await page.setViewportSize({ width: 360, height: 740 });
  await scrollToEnd(page);
  await expect(page).toHaveScreenshot('volta-360.png', { ...SHOT, mask: [horas, page.getByTestId('chat-case-code')] });
});

// ---- CA-9: cada id da regua, medido em 1510x738 (tolerancia 2 px, cor exata) ----
const TOL = 2;
type Measure = (page: Page) => Promise<number | string>;
const bubbleOf = (page: Page, sel: string) => page.locator(`[data-testid=chat-bubble]${sel}`).first();
const rowAvatar = (page: Page) => page.locator('[data-testid=chat-bubble-avatar] > div').first();
const MEDIDORES: Record<string, Measure> = {
  'header.height': async (p) => (await box(p.getByTestId('chat-header'))).height,
  'header.avatar.size': async (p) => (await box(p.locator('[data-testid=chat-header] > div').first())).width,
  'contextbar.height': async (p) => (await box(p.getByTestId('chat-context-bar'))).height,
  'luz.radius': async (p) => parseFloat(await css(bubbleOf(p, '[data-kind=luz]:not([data-open])'), 'border-top-left-radius')),
  'luz.paddingX': async (p) => parseFloat(await css(bubbleOf(p, '[data-kind=luz]:not([data-open])'), 'padding-left')),
  'luz.paddingY': async (p) => parseFloat(await css(bubbleOf(p, '[data-kind=luz]:not([data-open])'), 'padding-top')),
  'luz.bg': async (p) => rgbToHex(await css(bubbleOf(p, '[data-kind=luz]:not([data-open])'), 'background-color')),
  'border.neutral.color': async (p) => rgbToHex(await css(bubbleOf(p, '[data-kind=luz]:not([data-open])'), 'border-top-color')),
  'border.neutral.width': async (p) => parseFloat(await css(bubbleOf(p, '[data-kind=luz]:not([data-open])'), 'border-top-width')),
  'border.open.color': async (p) => rgbToHex(await css(bubbleOf(p, '[data-open]'), 'border-top-color')),
  'border.open.width': async (p) => parseFloat(await css(bubbleOf(p, '[data-open]'), 'border-top-width')),
  'user.radius': async (p) => parseFloat(await css(bubbleOf(p, '[data-kind=answer]'), 'border-top-left-radius')),
  'user.paddingX': async (p) => parseFloat(await css(bubbleOf(p, '[data-kind=answer]'), 'padding-left')),
  'user.paddingY': async (p) => parseFloat(await css(bubbleOf(p, '[data-kind=answer]'), 'padding-top')),
  'user.bg': async (p) => rgbToHex(await css(bubbleOf(p, '[data-kind=answer]'), 'background-color')),
  'user.color': async (p) => rgbToHex(await css(bubbleOf(p, '[data-kind=answer]'), 'color')),
  'time.fontSize': async (p) => parseFloat(await css(p.getByTestId('chat-bubble-time').first(), 'font-size')),
  'time.color.luz': async (p) => rgbToHex(await css(p.locator('[data-kind=luz] [data-testid=chat-bubble-time]').first(), 'color')),
  'time.color.user': async (p) => rgbToHex(await css(p.locator('[data-kind=answer] [data-testid=chat-bubble-time]').first(), 'color')),
  'avatar.side.size': async (p) => (await box(rowAvatar(p))).width,
  'avatar.side.gap': async (p) => {
    const av = await box(rowAvatar(p));
    const bub = await rowAvatar(p).evaluate((el) => (el.closest('[data-testid=chat-bubble-avatar]')?.nextElementSibling as HTMLElement).getBoundingClientRect().left);
    return bub - (av.x + av.width);
  },
  'gap.sameGroup': async (p) => { const [a, b] = [await box(bubbles(p).nth(0)), await box(bubbles(p).nth(1))]; return b.y - (a.y + a.height); },
  'gap.betweenGroups': async (p) => { const [a, b] = [await box(bubbles(p).nth(1)), await box(bubbles(p).nth(2))]; return b.y - (a.y + a.height); },
  'input.height': async (p) => (await box(composer(p))).height,
  'input.radius': async (p) => parseFloat(await css(composer(p), 'border-top-left-radius')),
  'input.borderWidth': async (p) => parseFloat(await css(composer(p), 'border-top-width')),
  'input.borderColor': async (p) => { await composer(p).click(); return rgbToHex(await css(composer(p), 'border-top-color')); }, // o print esta com o campo em foco
  'button.diameter': async (p) => { const b = await box(p.getByTestId('chat-send')); return Math.max(b.width, b.height); },
  'page.bg': async (p) => rgbToHex(await css(scroller(p).locator('xpath=..'), 'background-color')),
  'note.fontSize': async (p) => parseFloat(await css(p.getByTestId('chat-composer-note'), 'font-size')),
  'note.color': async (p) => rgbToHex(await css(p.getByTestId('chat-composer-note'), 'color')),
  'list.marginX': async (p) => (await box(rowAvatar(p))).x, // a lista comeca em x=0: a margem e a borda do avatar
};

test.describe('117 medidas', () => {
  let page: Page;
  test.beforeAll(async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, viewport: { width: 1510, height: 738 } });
    page = await ctx.newPage();
    await openChat(page, 'es', 'CASO E2E 117 MEDIDAS', { width: 1510, height: 738 });
    await say(page, ANSWERS[0]); // saudacao, P1, resposta, P2 (aberta): todos os tipos de balao na tela
    await expect(bubbles(page)).toHaveCount(4);
  });
  test.afterAll(async () => { await page.context().close(); });

  test('117 medidas regua: a copia da tabela foi lida (controle do leitor)', () => {
    const todas = readMedidas();
    expect(todas.length, 'tabela lida').toBeGreaterThanOrEqual(30);
    expect(todas.find((m) => m.id === 'time.color.luz'), 'o desvio vale no lugar da linha original').toMatchObject({ value: '#525252', desvio: true });
    expect(todas.find((m) => m.id === 'note.color'), 'idem').toMatchObject({ value: '#525252', desvio: true });
    expect(todas.filter((m) => !MEDIDORES[m.id]).map((m) => m.id), 'todo id tem medidor (ou fica fixme abaixo)').toEqual([]);
  });

  for (const m of readMedidas()) {
    const run = MEDIDORES[m.id];
    if (!run) {
      test.fixme(`117 medidas ${m.id}`, () => { /* a tela nao tem como medir este id: sem medidor registrado */ });
      continue;
    }
    test(`117 medidas ${m.id} = ${m.value}${m.unit === 'px' ? ' px' : ''}${m.desvio ? ' (desvio declarado)' : ''}`, async () => {
      const got = await run(page);
      if (m.unit === 'hex') expect(got, m.id).toBe(m.value);
      else expect(Math.abs((got as number) - (m.value as number)), `${m.id}: medido ${got}, regua ${m.value}, tolerancia ${TOL}`).toBeLessThanOrEqual(TOL);
    });
  }
});
