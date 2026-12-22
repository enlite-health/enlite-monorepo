/**
 * worker-experience-none.e2e.ts
 *
 * Spec 130 (P3) — "Sin experiencia previa" no campo de experiência do cadastro da prestadora.
 *
 * A API é STUBADA (padrão de worker-profile-tabs.e2e.ts): o stub de `PUT /api/workers/me/general-info` aplica a mesma regra da
 * SSOT do banco (`fn_worker_missing_fields`: `experience_types` conta como preenchido quando NÃO está vazio), e o `GET /api/workers/me`
 * devolve o estado que o PUT gravou. O gesto é humano (click + teclado no combobox), nunca fill() no campo sob teste.
 * Rótulos lidos de es.json (não string fixa). Massa 100% sintética; nenhum canal real.
 */
import { test, expect } from '@playwright/test';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { escolherVariosNoCombo } from './helpers/combobox';

test.use({ storageState: 'e2e/.auth/profile-worker.json' });

const es = JSON.parse(
  readFileSync(fileURLToPath(new URL('../src/infrastructure/i18n/locales/es.json', import.meta.url)), 'utf8'),
) as { workerRegistration: { generalInfo: { noPriorExperience: string } } };
const NO_EXPERIENCE_LABEL = es.workerRegistration.generalInfo.noPriorExperience;

test.describe('Worker Profile — Sin experiencia previa (130 P3)', () => {
  test("marca 'Sin experiencia previa', preenche o resto e o cadastro deixa de apontar `experience_types`", async ({ page }) => {
    // Estado do "servidor": começa sem experiência informada → a SSOT aponta experience_types.
    const server = { experienceTypes: [] as string[] };
    const missing = (): string[] => (server.experienceTypes.length > 0 ? [] : ['experience_types']);

    await page.route('**/api/workers/me', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            email: 'worker@test.com', firstName: '', lastName: '', phone: '', documentNumber: '',
            birthDate: null, sex: null, gender: null, documentType: 'DNI', titleCertificate: '', languages: [],
            profession: null, knowledgeLevel: null, experienceTypes: server.experienceTypes, yearsExperience: null,
            preferredTypes: [], preferredAgeRange: null, profilePhotoUrl: null, serviceAddress: null,
            serviceRadiusKm: 10, availability: [], missingFields: missing(),
          },
        }),
      });
    });

    let lastPut: Record<string, unknown> | null = null;
    await page.route('**/api/workers/me/general-info', async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      lastPut = route.request().postDataJSON();
      server.experienceTypes = (lastPut?.experienceTypes as string[] | undefined) ?? [];
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: {} }) });
    });

    await page.goto('/worker/profile');
    await page.waitForSelector('nav[aria-label="Tabs"]', { timeout: 10_000 });

    // Antes: o servidor aponta experience_types.
    expect(missing()).toEqual(['experience_types']);

    // Preenche o resto como a pessoa (clique + teclado).
    const fullName = page.locator('#fullName');
    await fullName.click();
    await page.keyboard.type('Alberto');

    // Marca a opção exclusiva no combobox de experiência.
    const trigger = page.locator('[data-testid="experience-types"]');
    await escolherVariosNoCombo(page, trigger, [NO_EXPERIENCE_LABEL]);
    await expect(trigger).toContainText(NO_EXPERIENCE_LABEL);

    // Autosave on-blur: tira o foco do campo e espera o PUT com o valor exclusivo.
    const putDone = page.waitForResponse(
      (r) => r.url().includes('/api/workers/me/general-info') && r.request().method() === 'PUT' && (r.request().postDataJSON()?.experienceTypes ?? []).length > 0,
    );
    await page.locator('#lastName').click();
    await page.locator('#fullName').click();
    await putDone;
    expect(lastPut).not.toBeNull();
    expect((lastPut as unknown as Record<string, unknown>).experienceTypes).toEqual(['sin_experiencia']);

    // Depois: o servidor deixa de apontar experience_types e a tela reidratada mantém o valor.
    const meResp = page.waitForResponse((r) => r.url().endsWith('/api/workers/me') && r.request().method() === 'GET');
    await page.reload();
    const body = (await (await meResp).json()) as { data: { missingFields: string[] } };
    expect(body.data.missingFields).not.toContain('experience_types');
    await page.waitForSelector('nav[aria-label="Tabs"]', { timeout: 10_000 });
    await expect(page.locator('[data-testid="experience-types"]')).toContainText(NO_EXPERIENCE_LABEL);
  });
});
