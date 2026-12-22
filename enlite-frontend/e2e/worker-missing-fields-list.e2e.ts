/**
 * worker-missing-fields-list.e2e.ts — spec 130 (P2): a prestadora com cadastro incompleto vê NA HOME o campo que falta
 * (lista do cartão de bloqueio) e, ao clicar, chega ao campo exato da aba certa, com destaque.
 * Completa (`missingFields = []`) não vê o cartão de bloqueio.
 *
 * API 100% mockada via page.route() (padrão root-entry-redirect.e2e.ts) — sem canal real, sem produção, sem PII.
 * A execução é do CI; local só `--list` + `tsc`.
 */
import { test, expect, Page } from '@playwright/test';

test.use({ storageState: 'e2e/.auth/profile-worker.json' });

const FIELD_LABEL = 'Tipos de experiencia';

const worker = (missingFields: string[]) => ({
  id: 'test-worker-id', authUid: 'test-uid', email: 'test@enlite-test.com', currentStep: 1, status: 'pending',
  registrationCompleted: false, country: 'AR', timezone: 'America/Argentina/Buenos_Aires',
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', missingFields,
});
const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

async function mockApis(page: Page, missingFields: string[]): Promise<void> {
  // Registrado primeiro = menor prioridade: qualquer outra rota de worker responde "completo", sem tocar a rede.
  await page.route('**/api/workers/**', (route) => route.fulfill(json({ success: true, data: { missingFields: [] } })));
  await page.route('**/api/workers/me/documents**', (route) => route.fulfill(json({ success: true, data: {
    resumeCvUrl: null, identityDocumentUrl: null, criminalRecordUrl: null, professionalRegistrationUrl: null, liabilityInsuranceUrl: null } })));
  await page.route('**/api/workers/me/availability**', (route) => route.fulfill(json({ success: true, data: [] })));
  await page.route('**/api/workers/me/jobs**', (route) => route.fulfill(json({ success: true, data: [] })));
  await page.route('**/api/workers/me', (route) => route.request().method() === 'GET'
    ? route.fulfill(json({ success: true, data: worker(missingFields) })) : route.continue());
  await page.route('**/api/workers/me/prescreening/open', (route) => route.fulfill(json({ jobPostingId: null })));
}

test.describe('home: o que falta no cadastro', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  test('missingFields = [experience_types] → o cartão lista o campo e o clique leva ao campo, destacado', async ({ page }) => {
    await mockApis(page, ['experience_types']);
    await page.goto('/');

    const locked = page.getByTestId('complete-profile-notice');
    await expect(locked).toBeVisible({ timeout: 30_000 });
    const field = locked.getByTestId('locked-missing-fields').getByRole('button', { name: new RegExp(FIELD_LABEL) });
    await expect(field).toBeVisible();

    await field.click();

    await expect(page).toHaveURL(/\/worker\/profile\?tab=general&focus=experienceTypes$/);
    await expect(page.locator('#experienceTypes')).toHaveClass(/ring-primary/, { timeout: 10_000 });
  });

  test('missingFields = [] → sem cartão de bloqueio', async ({ page }) => {
    await mockApis(page, []);
    const consultou = page.waitForResponse('**/api/workers/me/prescreening/open');
    await page.goto('/');
    await consultou;

    await expect(page.getByTestId('root-entry-checking')).toHaveCount(0);
    await expect(page.getByTestId('complete-profile-notice')).toHaveCount(0);
    await expect(page.getByTestId('locked-missing-fields')).toHaveCount(0);
  });
});
