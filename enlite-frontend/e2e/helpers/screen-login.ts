/** Screen login gesture shared by the integration and stage suites. Playwright only: no seeding code at load. */
import { expect, type Locator, type Page } from '@playwright/test';

export async function signInThroughScreen(page: Page, { path, email, password, timeout, type }: {
  path: string;
  email: string;
  password: string;
  timeout: number;
  type: (field: Locator, value: string, secret?: boolean) => Promise<void>;
}): Promise<void> {
  await page.addInitScript(() => localStorage.setItem('i18nextLng', 'es'));
  await page.goto(path);
  await type(page.locator('input[type="email"]'), email);
  await type(page.locator('input[type="password"]'), password, true);
  await page.getByRole('button', { name: /Iniciar sesi/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout });
}
