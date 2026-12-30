/**
 * Spec 134 (F13-19, FL-17 to FL-22, FL-24 and FL-25): the panel chat through the edge, with no data double. Run with
 * the stack of `stack.sh` up. Every message is synthetic and starts with `CANARIO-134`. Each test stands on its own.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { CHAT, seed, type Account, type Case, type Seeded } from './seed';
import { plantMarker, removeMarker, scanStorage } from './storage';

const CONTROL = 'http://127.0.0.1:5192';
const PRINTS = process.env.CHAT_PRINTS_DIR ?? 'test-results/chat-prints';
const HELPER = fileURLToPath(new URL('../../../worker-functions/tests/e2e/helpers/chatStack134.sh', import.meta.url));
const LOCAL = ['localhost', '127.0.0.1'];
// Static files the panel itself imports (web fonts, the login picture): fetched by GET, nothing is sent.
const STATIC_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com', 'api.builder.io'];
const HELLO = 'CANARIO-134 hola';

type Language = 'es' | 'pt-BR';
const TEXT = {
  es: {
    notice: 'Solo horarios, documentos y dudas del turno. Acá no se habla de salud.',
    botNotice: 'En esta conversación participa Luz, asistente virtual.',
    empty: 'Sin conversaciones',
    loading: 'Cargando conversaciones…',
    offline: 'Sin conexión. Reconectando…',
    error: 'No pudimos cargar',
  },
  'pt-BR': {
    notice: 'Só horários, documentos e dúvidas do turno. Aqui não se fala de saúde.',
    botNotice: 'Nesta conversa participa a Luz, assistente virtual.',
    empty: 'Sem conversas',
    loading: 'Carregando conversas…',
    offline: 'Sem conexão. Reconectando…',
    error: 'Não carregou',
  },
};

let data: Seeded;
/** Everything a browser of this run asked for. */
const asked: { url: URL; method: string }[] = [];
const opened: Page[] = [];

const control = async (action: string): Promise<any> => (await fetch(`${CONTROL}/${action}`, { method: 'POST' })).json();
const record = (url: string, method = 'GET'): void => {
  if (/^(https?|wss?):/.test(url)) asked.push({ url: new URL(url), method });
};
/** Playwright cannot put a headless tab in the background: the page is told it is, as the browser would. */
const showTab = (page: Page, visible: boolean): Promise<void> =>
  page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
  }, visible ? 'visible' : 'hidden');
const two = (n: number): string => String(n).padStart(2, '0');

const row = (page: Page, c: Case): Locator => page.locator(`[data-conversation-id="${c.conversationId}"]`);
const bubbles = (page: Page): Locator => page.getByTestId('chat-message');
const bubble = (page: Page, text: string): Locator => bubbles(page).filter({ hasText: text });
const texts = (page: Page): Promise<string[]> => bubbles(page).locator('.whitespace-pre-wrap').allInnerTexts();

async function typeInto(page: Page, field: Locator, text: string): Promise<void> {
  await field.click();
  await page.keyboard.type(text);
  await expect(field).toHaveValue(text);
}

/** A new browser session of the account, signed in through the screen. */
async function login(browser: Browser, who: Account, language: Language = 'es'): Promise<Page> {
  const context = await browser.newContext();
  context.on('request', (request) => record(request.url(), request.method()));
  await context.addInitScript((lng) => localStorage.setItem('i18nextLng', lng), language);
  const page = await context.newPage();
  page.on('websocket', (socket) => record(socket.url()));
  opened.push(page);
  await page.goto('/login');
  await typeInto(page, page.locator('#email'), who.email);
  await typeInto(page, page.locator('#password'), who.password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/admin/);
  return page;
}

async function openChat(page: Page): Promise<Page> {
  await page.getByText('Chat', { exact: true }).click();
  await page.waitForURL(/\/admin\/chat/);
  await expect(page.getByTestId('chat-page')).toBeVisible();
  return page;
}

async function enter(browser: Browser, who: Account, c?: Case, language: Language = 'es'): Promise<Page> {
  const page = await openChat(await login(browser, who, language));
  if (c) {
    await row(page, c).click();
    await expect(page.getByTestId('chat-conversation-pane')).toBeVisible();
  }
  return page;
}

async function say(page: Page, text: string): Promise<void> {
  await typeInto(page, page.getByTestId('chat-composer'), text);
  await page.keyboard.press('Enter');
}

/** Asks for older pages until the first message, checking that the one on top stays where it was. */
async function loadAll(page: Page): Promise<number[]> {
  const older = page.getByRole('button', { name: 'Ver anteriores' });
  const moved: number[] = [];
  await expect(bubbles(page).first()).toBeVisible();
  while (await older.isVisible()) {
    await older.scrollIntoViewIfNeeded();
    // The text is what the eye holds: the author line above it goes when the older message is of the same author.
    const top = await bubbles(page).first().locator('.whitespace-pre-wrap').innerText();
    const line = bubble(page, top).locator('.whitespace-pre-wrap');
    const before = (await line.boundingBox())!.y;
    const count = await bubbles(page).count();
    await older.click();
    await expect.poll(() => bubbles(page).count()).toBeGreaterThan(count);
    await expect(older.and(page.locator(':disabled'))).toHaveCount(0);
    moved.push(Math.abs((await line.boundingBox())!.y - before));
  }
  return moved;
}

test.beforeAll(async () => {
  data = await seed();
  const provider = await data.device(data.provider, data.cases[0].conversationId);
  await provider.send(HELLO);
  provider.close();
});

test.afterEach(async () => {
  await control('restore');
  await control('delay?ms=0');
  await Promise.all(opened.splice(0).map((page) => page.context().close()));
});

test('1. whole journey: menu, two cases, unread, read, answer (FL-17, FL-18, FL-19)', async ({ browser }) => {
  const [first, second] = data.cases;
  const a = await openChat(await login(browser, data.a));
  await expect(a.getByTestId('chat-conversation')).toHaveCount(2);
  await expect(row(a, first)).toContainText(`Caso EN${first.caseNumber}`);
  await expect(row(a, second)).toContainText(`Caso EN${second.caseNumber}`);
  await expect(row(a, first)).toContainText('No leídas: 1');
  await a.evaluate(() => Object.assign(window, { sameDocument: true }));

  await row(a, first).click();
  await expect(a).toHaveURL(new RegExp(`/admin/chat\\?c=${first.conversationId}$`));
  await expect(bubble(a, HELLO)).toHaveCount(1);
  await say(a, 'CANARIO-134 respuesta');
  await expect(bubble(a, 'CANARIO-134 respuesta')).toHaveCount(1);
  await expect(row(a, first)).not.toContainText('No leídas');
  expect(await a.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument)).toBe(true);
});

test('2. history of 60: 24 on opening, older pages to the first, each once (FL-18)', async ({ browser }) => {
  const [first] = data.cases;
  const provider = await data.device(data.provider, first.conversationId);
  for (let i = (await provider.count()) + 1; i <= 60; i += 1) await provider.send(`CANARIO-134 historia ${two(i)}`);
  expect(await provider.count()).toBe(60);
  provider.close();

  const a = await enter(browser, data.a, first);
  await expect(bubbles(a)).toHaveCount(24);
  await expect(bubbles(a).last()).toBeInViewport({ ratio: 1 }); // it opens on the latest message
  const moved = await loadAll(a);
  await expect(bubbles(a)).toHaveCount(60);
  expect(new Set(await texts(a)).size).toBe(60);
  expect(moved.length).toBeGreaterThanOrEqual(2);
  expect(Math.max(...moved)).toBeLessThanOrEqual(2);
});

test('3. two people live: received, read, answer and typing (FL-19, FL-20, FL-21)', async ({ browser }) => {
  const [, second] = data.cases;
  // `b` has the conversation open in a tab in the background: the message arrives there and is not read.
  const b = await enter(browser, data.b, second);
  await showTab(b, false);
  const a = await enter(browser, data.a, second);

  await say(a, 'CANARIO-134 vivo de a');
  await expect(bubble(a, 'CANARIO-134 vivo de a')).toContainText('Recibido');
  await expect(bubble(b, 'CANARIO-134 vivo de a')).toHaveCount(1);
  await showTab(b, true);
  await expect(bubble(a, 'CANARIO-134 vivo de a')).toContainText('Leído');

  await say(b, 'CANARIO-134 vivo de b');
  await expect(bubble(a, 'CANARIO-134 vivo de b')).toHaveCount(1);
  // At a person's pace: a keystroke signal leaves at most once every 3 s, and `a` has just sent one.
  await a.getByTestId('chat-composer').click();
  await a.keyboard.type('CANARIO-134 escribiendo', { delay: 200 });
  await expect(b.getByText('Escribiendo…')).toBeVisible();
});

test('4. 20 messages with the network cut in the middle: 20 on both screens, each once (FL-22)', async ({ browser }) => {
  const [, second] = data.cases;
  const run = Date.now().toString(36);
  const message = (n: number): string => `CANARIO-134 corte ${run} ${two(n)}`;
  // Reads the engine from outside the edge: it says what arrived, whatever the screens show.
  const engine = await data.device(data.b, second.conversationId);
  const before = await engine.count();
  const a = await enter(browser, data.a, second);
  const b = await enter(browser, data.b, second);

  for (let n = 1; n <= 10; n += 1) await say(a, message(n));
  await expect(bubble(b, message(10))).toHaveCount(1);
  await control('mute'); // the 11th arrives and its answer is lost
  await say(a, message(11));
  await expect.poll(() => engine.count()).toBe(before + 11);
  const { destroyed } = await control('cut');
  expect(destroyed).toBeGreaterThanOrEqual(1);

  const offline = a.getByRole('status').filter({ hasText: TEXT.es.offline });
  await expect(offline).toBeVisible();
  for (let n = 12; n <= 20; n += 1) await say(a, message(n));
  await expect(bubble(a, message(20))).toContainText('Pendiente');
  await control('restore');
  await expect(offline).toHaveCount(0, { timeout: 90_000 });

  await expect(bubble(b, message(20))).toHaveCount(1, { timeout: 90_000 });
  await expect(a.getByText('Pendiente')).toHaveCount(0);
  await a.waitForTimeout(3000); // a late second copy would land here
  for (let n = 1; n <= 20; n += 1) {
    await expect(bubble(a, message(n))).toHaveCount(1);
    await expect(bubble(b, message(n))).toHaveCount(1);
  }
  expect(await engine.count()).toBe(before + 20);
  engine.close();
});

test('5. a second session of the same account: same history, same count (FL-24)', async ({ browser }) => {
  const [first] = data.cases;
  const one = await enter(browser, data.a, first);
  await loadAll(one);
  const two = await enter(browser, data.a, first);
  await loadAll(two);
  const history = await texts(one);
  expect(history.length).toBeGreaterThanOrEqual(1);
  expect(await texts(two)).toEqual(history);
});

test('6. the notice of the conversation in both languages, without the assistant line (FL-25)', async ({ browser }) => {
  for (const language of ['es', 'pt-BR'] as const) {
    const a = await enter(browser, data.a, data.cases[0], language);
    await expect(a.getByText(TEXT[language].notice)).toBeVisible();
    await expect(a.getByText(TEXT[language].botNotice)).toHaveCount(0);
  }
});

test('7. nothing of the conversation or of its key is stored in the browser', async ({ browser }) => {
  const [first] = data.cases;
  const a = await enter(browser, data.a, first);
  const canary = `CANARIO-134 nada guardado ${Date.now().toString(36)}`;
  await say(a, canary);
  await expect(bubble(a, canary)).toHaveCount(1);
  const answer = await fetch(`${CHAT}/v1/me/conversations/${first.conversationId}/key`, {
    headers: { authorization: `Bearer ${await data.a.token()}` },
  });
  const keys: string[] = ((await answer.json()) as { keys: { key: string }[] }).keys.map((k) => k.key);
  expect(keys.length).toBeGreaterThanOrEqual(1);
  const needles = ['CANARIO-134', ...keys];
  expect(await scanStorage(a, needles)).toEqual([]);

  await plantMarker(a, 'CANARIO-134 control');
  expect(await scanStorage(a, ['CANARIO-134 control'])).toHaveLength(3);
  await removeMarker(a);

  await a.evaluate(() => Object.assign(window, { chatDocument: true }));
  await a.getByText('Pedidos de turno', { exact: true }).click();
  await a.waitForFunction(() => !location.pathname.startsWith('/admin/chat') && !('chatDocument' in window));
  expect(await scanStorage(a, needles)).toEqual([]);
});

test('8. the send button is not covered at 1280x720', async ({ browser }) => {
  const a = await enter(browser, data.a, data.cases[0]);
  await typeInto(a, a.getByTestId('chat-composer'), 'CANARIO-134 boton');
  const box = (await a.getByTestId('chat-send').boundingBox())!;
  const onTop = await a.evaluate(
    ([x, y]) => document.elementFromPoint(x, y)?.closest('[data-testid]')?.getAttribute('data-testid'),
    [box.x + box.width / 2, box.y + box.height / 2],
  );
  expect(onTop).toBe('chat-send');
});

test('9. screenshots of the states in both languages', async ({ browser }) => {
  const shot = (page: Page, name: string) => page.screenshot({ path: path.join(PRINTS, `${name}.png`), animations: 'disabled' });
  const chatService = (command: string) => execFileSync('sh', [HELPER, command], { stdio: 'ignore' });

  for (const language of ['es', 'pt-BR'] as const) {
    const nobody = await enter(browser, data.empty, undefined, language);
    await expect(nobody.getByText(TEXT[language].empty)).toBeVisible();
    await shot(nobody, `vazio-${language}`);

    await control('delay?ms=8000');
    const slow = await enter(browser, data.a, undefined, language);
    await expect(slow.getByText(TEXT[language].loading)).toBeVisible();
    await shot(slow, `carregando-${language}`);
    await control('delay?ms=0');

    const a = await enter(browser, data.a, data.cases[0], language);
    await expect(a.getByTestId('chat-conversation')).toHaveCount(2);
    await expect(bubbles(a).last()).toBeInViewport({ ratio: 1 });
    await a.evaluate(() => document.fonts.ready);
    await shot(a, `com-conversas-${language}`);

    await control('cut');
    await expect(a.getByText(TEXT[language].offline)).toBeVisible();
    await expect(bubbles(a).last()).toBeInViewport({ ratio: 1 }); // the strip does not cover it
    await shot(a, `sem-conexao-${language}`);
    await control('restore');
  }

  // Last: the restarted service loses the keys of its KMS double.
  chatService('stop-service');
  try {
    for (const language of ['es', 'pt-BR'] as const) {
      const a = await enter(browser, data.a, undefined, language);
      await expect(a.getByText(TEXT[language].error)).toBeVisible({ timeout: 60_000 });
      await shot(a, `erro-${language}`);
    }
  } finally {
    chatService('start-service');
  }
});

test('10. no real channel: the browsers sent nothing outside this machine and no push was asked', async ({ browser }) => {
  await enter(browser, data.a);
  const outside = asked.filter(({ url }) => !LOCAL.includes(url.hostname));
  expect(outside.filter(({ url, method }) => method !== 'GET' || !STATIC_HOSTS.includes(url.hostname)).map(({ url }) => url.host)).toEqual([]);
  expect(asked.filter(({ url }) => url.port === '5191').length).toBeGreaterThanOrEqual(1);
  const counts = await control('counts');
  expect(counts.personsRoot).toBeGreaterThanOrEqual(1); // the service did call out through the proxy
  expect(counts.chatPush).toBe(0);
});
