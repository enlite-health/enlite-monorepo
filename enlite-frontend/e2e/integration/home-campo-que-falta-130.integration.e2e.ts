/**
 * home-campo-que-falta-130.integration.e2e.ts @integration
 *
 * Spec 130 (P2) — a home da prestadora com cadastro incompleto lista o campo que falta (cartão de bloqueio) e o clique leva
 * à aba + campo exatos. Completa (`fn_worker_missing_fields` = []) não vê o cartão.
 *
 * SEM mock de dado: frontend real (Vite) + backend real (USE_MOCK_AUTH) + Postgres real. A completude vem da MASSA semeada e é
 * PROVADA por SQL no próprio teste (`fn_worker_missing_fields`), nunca por stub de `/api/workers/me`. O único mock é a IDENTIDADE
 * (`loginAsWorker` intercepta identitytoolkit/securetoken). Rótulos lidos de es.json / pt-BR.json (não string fixa); idioma
 * trocado por `localStorage.i18nextLng` (a mesma chave que `config.ts` lê). Massa 100% sintética; nenhum canal real.
 *
 * Run:
 *   E2E_PG_CONTAINER=<postgres do stack> PW_BASE_URL=http://localhost:<vite> \
 *     npx playwright test --project=integration home-campo-que-falta-130
 */
import { test, expect, type Page } from '@playwright/test';
import { execSync } from 'child_process';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { loginAsWorker, buildMockToken } from '../helpers/worker-auth-helper';
import { insertEligibilityWorker, cleanupEligibilityWorker } from '../helpers/eligibility-worker-helper';

const CONTAINER = process.env.E2E_PG_CONTAINER || 'enlite-postgres';

type Locale = { publicVacancy: { incompleteModal: { fields: Record<string, string>; goToField: string } } };
const loadLocale = (name: 'es' | 'pt-BR'): Locale =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../../src/infrastructure/i18n/locales/${name}.json`, import.meta.url)), 'utf8'));
const LOCALES = { es: loadLocale('es'), 'pt-BR': loadLocale('pt-BR') } as const;

/** SSOT do banco para a prestadora: o que `fn_worker_missing_fields` devolve, em texto JSON compacto. */
function missingFieldsInDb(workerId: string): string {
  const sql = `SELECT fn_worker_missing_fields('${workerId}'::uuid)::text`;
  return execSync(`docker exec ${CONTAINER} psql -U enlite_admin -d enlite_e2e -t -A -c "${sql}"`, { stdio: 'pipe' }).toString().trim();
}

async function openHome(page: Page, lng: 'es' | 'pt-BR', w: { authUid: string; email: string }): Promise<void> {
  await page.addInitScript((l) => window.localStorage.setItem('i18nextLng', l), lng);
  // `realMe`: `GET /api/workers/me` vai ao backend REAL (sem o stub de prestador completo): a lista vem do banco semeado.
  await loginAsWorker(page, w.authUid, w.email, { realMe: true });
  // O helper responde 403 a `/me/jobs`; aqui a rota só repassa à API real trocando o token (mesma passagem do spec 096). Sem resposta fabricada.
  await page.route('**/api/workers/me/jobs**', (route) =>
    route.continue({ headers: { ...route.request().headers(), authorization: `Bearer ${buildMockToken(w.authUid, w.email)}` } }));
  await page.goto('/', { waitUntil: 'networkidle', timeout: 30_000 });
}

test.describe('@integration Home — o campo que falta no cadastro (130 P2)', () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(90_000);

  const created: string[] = [];
  const seed = (opts: Parameters<typeof insertEligibilityWorker>[0]) => {
    const w = insertEligibilityWorker(opts);
    created.push(w.workerId);
    return w;
  };
  test.afterAll(() => { created.forEach(cleanupEligibilityWorker); });

  for (const lng of ['es', 'pt-BR'] as const) {
    test(`falta só experience_types (${lng}) → o cartão mostra o rótulo e o clique cai na aba general, campo experienceTypes`, async ({ page }) => {
      const w = seed({ experienceTypes: false });
      // Prova no banco ANTES da tela: a lista que a tela mostra é a do servidor, e é exatamente esta.
      expect(JSON.parse(missingFieldsInDb(w.workerId))).toEqual(['experience_types']);

      await page.setViewportSize({ width: 1280, height: 800 });
      await openHome(page, lng, w);

      const label = LOCALES[lng].publicVacancy.incompleteModal.fields.experience_types;
      const aria = LOCALES[lng].publicVacancy.incompleteModal.goToField.replace('{{field}}', label);
      const locked = page.getByTestId('complete-profile-notice');
      await expect(locked).toBeVisible({ timeout: 30_000 });
      const items = locked.getByTestId('locked-missing-fields').getByRole('button');
      await expect(items).toHaveCount(1);
      await expect(locked.getByRole('button', { name: aria })).toContainText(label);

      // Prova visual do cartão de bloqueio com o campo listado (baseline darwin; o CI roda com --ignore-snapshots).
      await expect(locked).toHaveScreenshot(`home-campo-que-falta-cartao-${lng}.png`, { maxDiffPixels: 300 });

      await locked.getByRole('button', { name: aria }).click();

      await expect(page).toHaveURL(/\/worker\/profile\?tab=general&focus=experienceTypes$/);
      const target = page.locator('#experienceTypes');
      await expect(target).toBeVisible({ timeout: 20_000 });
      await expect(target).toHaveClass(/ring-primary/, { timeout: 10_000 }); // destaque transitório (2 s) do alvo do focus
    });
  }

  test('cadastro completo na SSOT ([]) → sem cartão de bloqueio e sem lista', async ({ page }) => {
    const w = seed({});
    expect(JSON.parse(missingFieldsInDb(w.workerId))).toEqual([]);

    await page.setViewportSize({ width: 1280, height: 800 });
    await openHome(page, 'es', w);

    await expect(page.locator('#jobs-section')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('complete-profile-notice')).toHaveCount(0);
    await expect(page.getByTestId('locked-missing-fields')).toHaveCount(0);
  });
});
