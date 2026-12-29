/** Shared gestures for the stage specs: env accounts, human typing (click + keyboard.type + read back), login. */
import { expect, type Browser, type Locator, type Page } from '@playwright/test';
import { digitar } from '../helpers/pti-lista-sinais';

type EnvName = 'STAGE_ADMIN_EMAIL' | 'STAGE_ADMIN_PASSWORD' | 'STAGE_WORKER_EMAIL' | 'STAGE_WORKER_PASSWORD' | 'E2E_OTP_CODE';

export function env(name: EnvName): string {
  const value = process.env[name];
  if (!value) throw new Error(`Stage e2e needs the env var ${name}. It is not set; the test fails instead of skipping.`);
  return value;
}

/** Unique per run; every record created through the screen carries the " QA" surname. */
export const stamp = (): string => Date.now().toString(36);

export async function typeInto(page: Page, field: Locator, text: string, expected: string | RegExp = text): Promise<void> {
  await digitar(page, field, text, { limpar: true });
  await expect(field).toHaveValue(expected);
}

/** Native time input: walk back to the hour segment, then type 11:00 AM. */
export async function typeElevenAm(page: Page, field: Locator): Promise<void> {
  await field.focus();
  for (let i = 0; i < 3; i += 1) await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('1100AM');
  await expect(field).toHaveValue('11:00');
}

async function login(page: Page, path: string, email: string, password: string): Promise<void> {
  await page.addInitScript(() => localStorage.setItem('i18nextLng', 'es'));
  await page.goto(path);
  await typeInto(page, page.locator('input[type="email"]'), email);
  await typeInto(page, page.locator('input[type="password"]'), password);
  await page.getByRole('button', { name: /Iniciar sesi/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 60_000 });
}

export const loginAdmin = (page: Page): Promise<void> =>
  login(page, '/login?next=%2Fadmin', env('STAGE_ADMIN_EMAIL'), env('STAGE_ADMIN_PASSWORD'));

/** Second browser context, so the admin session and the worker session live side by side. */
export async function workerPage(browser: Browser, baseURL: string): Promise<Page> {
  const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await login(page, '/login', env('STAGE_WORKER_EMAIL'), env('STAGE_WORKER_PASSWORD'));
  return page;
}

/** Next given weekday (0 = Sunday), at least one week ahead, as YYYY-MM-DD. */
export function futureWeekday(weekday: number, weeksAhead = 1): string {
  const day = new Date();
  day.setUTCDate(day.getUTCDate() + ((weekday - day.getUTCDay() + 7) % 7) + 7 * weeksAhead);
  return day.toISOString().slice(0, 10);
}

/** Real Google Places: type, then pick the first suggestion with the mouse. */
export async function pickAddress(page: Page, field: Locator, query: string): Promise<void> {
  await field.click();
  await page.keyboard.type(query, { delay: 60 });
  await page.locator('.pac-container .pac-item').first().click();
  await expect(field).toHaveValue(/Corrientes/i);
}
