/**
 * experiencia-nenhuma-130.integration.e2e.ts @integration
 *
 * Spec 130 (P3) — "¿Con qué tipos de pacientes tiene experiencia?" ganhou a opção exclusiva "Sin experiencia previa"
 * (`sin_experiencia`): marcá-la conta como campo preenchido na SSOT (`fn_worker_missing_fields`) e desmarca os outros tipos.
 *
 * SEM mock de dado: frontend real (Vite) + backend real (USE_MOCK_AUTH) + Postgres real. O efeito é PROVADO por SQL
 * (`workers.experience_types` e `fn_worker_missing_fields`), nunca por stub de `/api/workers/me` nem de `PUT general-info`. O único
 * mock é a IDENTIDADE (`loginAsWorker`). Rótulo da opção lido de es.json (não string fixa); gesto humano (click no combobox).
 * Não há botão "Guardar" nesta aba: o formulário grava sozinho (autosave on-change/blur, `useAutoSave`) — o PUT real é o "salvar".
 * Massa 100% sintética; nenhum canal real.
 *
 * Run:
 *   E2E_PG_CONTAINER=<postgres do stack> PW_BASE_URL=http://localhost:<vite> \
 *     npx playwright test --project=integration experiencia-nenhuma-130
 */
import { test, expect, type Page } from '@playwright/test';
import { execSync } from 'child_process';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { loginAsWorker, buildMockToken } from '../helpers/worker-auth-helper';
import { insertEligibilityWorker, cleanupEligibilityWorker } from '../helpers/eligibility-worker-helper';
import { escolherVariosNoCombo } from '../helpers/combobox';

const CONTAINER = process.env.E2E_PG_CONTAINER || 'enlite-postgres';

const es = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../src/infrastructure/i18n/locales/es.json', import.meta.url)), 'utf8'),
) as { workerRegistration: { generalInfo: { noPriorExperience: string } }; publicVacancy: { incompleteModal: { fields: Record<string, string>; goToField: string } } };
const NO_EXPERIENCE_LABEL = es.workerRegistration.generalInfo.noPriorExperience;
// Rótulo da lista de tipos (TRASTORNO_OPTIONS em GeneralInfoFormFields.tsx): não passa por i18n no código, então o spec o repete.
const OTHER_TYPE_LABEL = 'Adicciones';
const OTHER_TYPE_VALUE = 'adicciones';

function psql(sql: string): string {
  return execSync(`docker exec ${CONTAINER} psql -U enlite_admin -d enlite_e2e -t -A -c "${sql}"`, { stdio: 'pipe' }).toString().trim();
}
/** SSOT do banco: o que `fn_worker_missing_fields` devolve para a prestadora. */
const missingFieldsInDb = (workerId: string): string[] => JSON.parse(psql(`SELECT fn_worker_missing_fields('${workerId}'::uuid)::text`));
/** Coluna crua, como o Postgres a escreve (`{a,b}`; vazio de verdade = `` quando NULL). */
const experienceInDb = (workerId: string): string => psql(`SELECT experience_types::text FROM workers WHERE id = '${workerId}'`);

async function login(page: Page, w: { authUid: string; email: string }): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem('i18nextLng', 'es'));
  // `realMe`: `GET /api/workers/me` vai ao backend REAL; a lista de campos que faltam vem do banco semeado.
  await loginAsWorker(page, w.authUid, w.email, { realMe: true });
  // O helper responde 403 a `/me/jobs`; aqui a rota só repassa à API real trocando o token (mesma passagem do spec 096).
  await page.route('**/api/workers/me/jobs**', (route) =>
    route.continue({ headers: { ...route.request().headers(), authorization: `Bearer ${buildMockToken(w.authUid, w.email)}` } }));
}

test.describe('@integration Cadastro — "Sin experiencia previa" (130 P3)', () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(120_000);

  const created: string[] = [];
  test.afterAll(() => { created.forEach(cleanupEligibilityWorker); });
  const seed = () => {
    const w = insertEligibilityWorker({ experienceTypes: false });
    created.push(w.workerId);
    return w;
  };

  test('só falta experience_types → home aponta o campo → perfil → "Sin experiencia previa" → banco sem pendência e home sem cartão', async ({ page }) => {
    const w = seed();
    // Antes (SQL): a única pendência é o campo de experiência e a coluna está vazia.
    expect(missingFieldsInDb(w.workerId)).toEqual(['experience_types']);
    expect(experienceInDb(w.workerId)).toBe('');

    await page.setViewportSize({ width: 1280, height: 800 });
    await login(page, w);
    await page.goto('/', { waitUntil: 'networkidle', timeout: 30_000 });

    // A home lista o campo que falta e o clique leva ao perfil, campo exato.
    const label = es.publicVacancy.incompleteModal.fields.experience_types;
    const aria = es.publicVacancy.incompleteModal.goToField.replace('{{field}}', label);
    const locked = page.getByTestId('complete-profile-notice');
    await expect(locked).toBeVisible({ timeout: 30_000 });
    await expect(locked.getByTestId('locked-missing-fields').getByRole('button')).toHaveCount(1);
    await locked.getByRole('button', { name: aria }).click();
    await expect(page).toHaveURL(/\/worker\/profile\?tab=general&focus=experienceTypes$/);
    const field = page.locator('#experienceTypes');
    await expect(field).toBeVisible({ timeout: 20_000 });

    // Escolhe a opção exclusiva com click humano e espera o autosave REAL gravar.
    const trigger = page.getByTestId('experience-types');
    const putOk = page.waitForResponse((r) => r.url().includes('/api/workers/me/general-info') && r.request().method() === 'PUT' && r.ok());
    await escolherVariosNoCombo(page, trigger, [NO_EXPERIENCE_LABEL]);
    await expect(trigger).toContainText(NO_EXPERIENCE_LABEL);
    await putOk;

    // Depois (SQL): gravou a opção exclusiva e a SSOT não aponta mais experience_types.
    await expect.poll(() => experienceInDb(w.workerId), { timeout: 15_000 }).toBe('{sin_experiencia}');
    expect(missingFieldsInDb(w.workerId)).toEqual([]);

    // Prova visual do campo com a opção marcada (baseline darwin; o CI roda com --ignore-snapshots). Espera o destaque do focus sumir.
    await expect(field).not.toHaveClass(/ring-primary/, { timeout: 10_000 });
    await expect(field).toHaveScreenshot('experiencia-nenhuma-campo-marcado.png', { maxDiffPixels: 300 });

    // A home deixa de mostrar o cartão de bloqueio.
    await page.goto('/', { waitUntil: 'networkidle', timeout: 30_000 });
    await expect(page.locator('#jobs-section')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('complete-profile-notice')).toHaveCount(0);
    await expect(page.getByTestId('locked-missing-fields')).toHaveCount(0);
  });

  test('com um tipo marcado, "Sin experiencia previa" desmarca o outro (exclusividade na UI e no banco)', async ({ page }) => {
    const w = seed();
    expect(experienceInDb(w.workerId)).toBe('');

    await page.setViewportSize({ width: 1280, height: 800 });
    await login(page, w);
    await page.goto('/worker/profile?tab=general', { waitUntil: 'networkidle', timeout: 30_000 });
    const trigger = page.getByTestId('experience-types');
    await expect(trigger).toBeVisible({ timeout: 20_000 });

    // 1) Marca um tipo comum, pela UI: o banco o recebe.
    await escolherVariosNoCombo(page, trigger, [OTHER_TYPE_LABEL]);
    await expect(trigger).toContainText(OTHER_TYPE_LABEL);
    await expect.poll(() => experienceInDb(w.workerId), { timeout: 15_000 }).toBe(`{${OTHER_TYPE_VALUE}}`);

    // 2) Marca "Sin experiencia previa": o tipo anterior sai da tela e do banco.
    await escolherVariosNoCombo(page, trigger, [NO_EXPERIENCE_LABEL]);
    await expect(trigger).toContainText(NO_EXPERIENCE_LABEL);
    await expect(trigger).not.toContainText(OTHER_TYPE_LABEL);
    await expect.poll(() => experienceInDb(w.workerId), { timeout: 15_000 }).toBe('{sin_experiencia}');
    expect(missingFieldsInDb(w.workerId)).toEqual([]);
  });
});
