/**
 * admin-experiencia-nenhuma-130.integration.e2e.ts @integration
 *
 * Spec 130 (P3) — a edição de prestador do ADMIN (`WorkerEditProfessionalFields`) ganhou a opção exclusiva
 * "Sin experiencia previa" (`sin_experiencia`) em "Tipos de experiencia"; a ficha a mostra pelo rótulo
 * (`getExperienceTypeLabel`), nunca pelo valor cru.
 *
 * SEM mock de dado: navegador real → worker-functions real (USE_MOCK_AUTH) → Postgres real. O único mock é a
 * IDENTIDADE do staff (`loginComoStaffMock`); nenhum `page.route` na API do worker-functions. Prestador sintético
 * semeado por SQL; o efeito é PROVADO por SQL (`workers.experience_types`) e pela ficha RECARREGADA.
 * Gesto humano: click no combobox + click na opção pelo rótulo do es.json + click no botão "Guardar" real.
 *
 * Run:
 *   E2E_PG_CONTAINER=<postgres do stack> PW_BASE_URL=http://localhost:<vite> \
 *     npx playwright test --project=integration admin-experiencia-nenhuma-130
 */
import { test, expect } from '@playwright/test';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { loginComoStaffMock } from '../helpers/login-mock-staff';
import type { MockUser } from '../helpers/abac-stack-helper';
import { insertEligibilityWorker, cleanupEligibilityWorker } from '../helpers/eligibility-worker-helper';
import { runSQL } from '../helpers/patient-detail-a-helper';
import { escolherVariosNoCombo } from '../helpers/combobox';

const es = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../src/infrastructure/i18n/locales/es.json', import.meta.url)), 'utf8'),
) as { workerRegistration: { generalInfo: { noPriorExperience: string } } };
const NO_EXPERIENCE_LABEL = es.workerRegistration.generalInfo.noPriorExperience;
const NO_EXPERIENCE_VALUE = 'sin_experiencia';

const STAMP = Date.now().toString().slice(-7);
const STAFF: MockUser = { uid: `e2e-int-admin-w130-${STAMP}`, email: `admin.w130.${STAMP}@e2e.test`, role: 'admin', country: 'AR' };

const experienceInDb = (workerId: string): string => runSQL(`SELECT experience_types::text FROM workers WHERE id = '${workerId}'`);

test.use({ viewport: { width: 1600, height: 900 } });

test.describe('@integration Admin — edição do prestador com "Sin experiencia previa" (130 P3)', () => {
  test.setTimeout(120_000);

  let workerId = '';
  test.beforeAll(() => {
    const w = insertEligibilityWorker();
    workerId = w.workerId;
    // Parte de um tipo comum (adicciones) para provar que a opção exclusiva o substitui.
    runSQL(`UPDATE workers SET experience_types = ARRAY['adicciones']::varchar[] WHERE id = '${workerId}'`);
  });
  test.afterAll(() => { if (workerId) cleanupEligibilityWorker(workerId); });

  test('admin abre a edição, marca "Sin experiencia previa", guarda → banco {sin_experiencia} e a ficha recarregada mostra o rótulo', async ({ page }) => {
    expect(experienceInDb(workerId)).toBe('{adicciones}');

    await loginComoStaffMock(page, STAFF, 'E2E W130');
    await page.goto(`/admin/workers/${workerId}`);
    const card = page.getByTestId('worker-professional-card');
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card).toContainText('Adicciones');

    // Abre a edição pelo botão real e escolhe a opção exclusiva com click humano.
    await page.getByTestId('worker-edit-button').click();
    const drawer = page.getByTestId('worker-edit-modal');
    await expect(drawer).toBeVisible({ timeout: 15_000 });
    const trigger = drawer.locator('#we-experienceTypes');
    await escolherVariosNoCombo(page, trigger, [NO_EXPERIENCE_LABEL]);
    await expect(trigger).toContainText(NO_EXPERIENCE_LABEL);
    await expect(trigger).not.toContainText('Adicciones');

    // Salva pelo botão real; o PATCH da API real é o "salvar".
    const patchOk = page.waitForResponse((r) => r.url().includes(`/api/admin/workers/${workerId}/profile`) && r.request().method() === 'PATCH' && r.ok());
    await drawer.getByTestId('we-save').click();
    await patchOk;

    // Banco: só a opção exclusiva.
    await expect.poll(() => experienceInDb(workerId), { timeout: 15_000 }).toBe(`{${NO_EXPERIENCE_VALUE}}`);

    // Recarrega: a ficha lê do backend e mostra o RÓTULO, nunca o valor cru.
    await page.reload();
    const cardAfter = page.getByTestId('worker-professional-card');
    await expect(cardAfter).toBeVisible({ timeout: 30_000 });
    await expect(cardAfter).toContainText(NO_EXPERIENCE_LABEL);
    await expect(cardAfter).not.toContainText(NO_EXPERIENCE_VALUE);
    await expect(cardAfter).not.toContainText('Adicciones');
  });
});
