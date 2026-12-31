/** Shared gestures for the stage specs: env accounts, human typing (click + keyboard.type + read back), login. */
import { expect, type Browser, type Locator, type Page } from '@playwright/test';
import { typeSegments } from '../helpers/itinerario-aba-e2e-helper';
import { digitar } from '../helpers/pti-lista-sinais';
import { signInThroughScreen } from '../helpers/screen-login';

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
  await typeSegments(page, field, '1100AM', '11:00');
}

/** The password read-back compares a boolean, so a mismatch never prints the value. */
const login = (page: Page, path: string, email: string, password: string): Promise<void> =>
  signInThroughScreen(page, {
    path, email, password, timeout: 60_000,
    type: async (field, value, secret) => {
      if (!secret) return typeInto(page, field, value);
      const read = await digitar(page, field, value, { limpar: true });
      expect(read === value, 'password field read-back').toBe(true);
    },
  });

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

/**
 * Product defect: the floating "Asistentes" button covers the drawer footer and takes the click on "Guardar".
 * Drag it away as a person would; the app remembers the position, so call this once per browser session.
 */
export async function dragAssistantsFabAway(page: Page): Promise<void> {
  const fab = page.getByTestId('assistants-fab');
  const box = (await fab.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(400, 40, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await fab.boundingBox())!.y).toBeLessThan(100);
}

/** Real Google Places: type, then pick the first suggestion with the mouse. */
export async function pickAddress(page: Page, field: Locator, query: string): Promise<void> {
  await field.click();
  await page.keyboard.type(query, { delay: 60 });
  await page.locator('.pac-container .pac-item').first().click();
  // The typed query already contains the street; only the Place Details answer adds the postal code.
  await expect(field).toHaveValue(/Corrientes.*C\d{4}/i);
}
