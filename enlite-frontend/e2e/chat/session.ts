/**
 * Spec 134: what the journeys of `*.chat.ts` share. Signing in and writing are done on the screen, with clicks and keys.
 */
import { expect, type Browser, type Locator, type Page } from '@playwright/test';
import type { Account, Case } from './seed';

export type Language = 'es' | 'pt-BR';
const MENU: Record<Language, string> = { es: 'Mensajería', 'pt-BR': 'Mensagens' };

/** Everything a browser of this run asked for. */
export const asked: { url: URL; method: string }[] = [];
const opened: Page[] = [];

const record = (url: string, method = 'GET'): void => {
  if (/^(https?|wss?):/.test(url)) asked.push({ url: new URL(url), method });
};

export const closeSessions = async (): Promise<void> => {
  await Promise.all(opened.splice(0).map((page) => page.context().close()));
};

export const row = (page: Page, c: Case): Locator => page.locator(`[data-conversation-id="${c.conversationId}"]`);
export const bubbles = (page: Page): Locator => page.getByTestId('chat-message');
export const bubble = (page: Page, text: string): Locator => bubbles(page).filter({ hasText: text });

export async function typeInto(page: Page, field: Locator, text: string): Promise<void> {
  await field.click();
  await page.keyboard.type(text);
  await expect(field).toHaveValue(text);
}

/** A new browser session of the account, signed in through the screen. */
export async function login(browser: Browser, who: Account, language: Language = 'es'): Promise<Page> {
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

export async function openChat(page: Page, language: Language = 'es'): Promise<Page> {
  await page.getByText(MENU[language], { exact: true }).click();
  await page.waitForURL(/\/admin\/chat/);
  await expect(page.getByTestId('chat-page')).toBeVisible();
  return page;
}

export async function enter(browser: Browser, who: Account, c?: Case, language: Language = 'es'): Promise<Page> {
  const page = await openChat(await login(browser, who, language), language);
  if (c) {
    await row(page, c).click();
    await expect(page.getByTestId('chat-conversation-pane')).toBeVisible();
  }
  return page;
}

export async function say(page: Page, text: string): Promise<void> {
  await typeInto(page, page.getByTestId('chat-composer'), text);
  await page.keyboard.press('Enter');
}
