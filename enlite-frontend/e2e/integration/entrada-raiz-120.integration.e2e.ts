/**
 * entrada-raiz-120.integration.e2e.ts @integration
 *
 * Spec 120 — o lembrete do WhatsApp manda `https://app.enlite.health` (raiz). Com o backend REAL e o Postgres REAL (nenhum
 * `page.route` de dado; `/me` e `/prescreening/open` vêm da API do CI), a CARGA do documento em `/` leva a prestadora a:
 *   1. documento pendente → /worker/profile?tab=documents
 *   2. senão, questionário aberto (recibo em `prescreening_event_receipt` + vaga aplicável) → /vacantes/<id>/prescreening
 * e voltar a `/` por navegação interna (como o logo) abre a HOME. Critério de aceite do Gabriel: a raiz COM e SEM barra final.
 *
 * `page.goto('')` resolve para o baseURL SEM barra final; `page.goto('/')` para o MESMO caminho com barra. O navegador normaliza
 * os dois para o pathname `/`. O destino do questionário é só conferido por URL + a casca da página (o chat depende do
 * prescreening-service, fora do stack deste CI — mesma régua de `postularse-journey.integration.e2e.ts`).
 *
 * Pré-condições: docker (postgres + api desta worktree) + pnpm dev. Run (CI): pnpm test:e2e:integration --grep "entrada-raiz-120".
 */
import { test, expect, type Page } from '@playwright/test';
import { execSync } from 'child_process';
import {
  insertEligibilityWorker,
  cleanupEligibilityWorker,
  insertMinimalVacancy,
  cleanupMinimalVacancy,
  type InsertEligibilityWorkerResult,
} from '../helpers/eligibility-worker-helper';
import { loginNewWorker } from '../helpers/worker-realreg-auth-helper';
import { navigateToHomeInternally } from '../helpers/home-navigation-helper';

const CONTAINER = process.env.E2E_PG_CONTAINER || 'enlite-postgres';

function runSQL(sql: string): void {
  const escaped = sql.replace(/'/g, "'\\''");
  execSync(`docker exec ${CONTAINER} psql -U enlite_admin -d enlite_e2e -c '${escaped}'`, { stdio: 'pipe' });
}

/** Sessão aberta: um único recibo INITIATED da prestadora na vaga (sessão sintética, sem texto clínico). */
function seedOpenSession(workerId: string, jobPostingId: string): void {
  runSQL(`INSERT INTO prescreening_event_receipt (event_id, session_id, worker_id, job_posting_id, event_type, source, occurred_at, received_at, card_outcome)
          VALUES (gen_random_uuid(), gen_random_uuid(), '${workerId}', '${jobPostingId}', 'INITIATED', 'engine', now(), now(), 'CARD_SAME_STAGE')`);
}

// '' → baseURL SEM barra final; '/' → COM barra final.
const RAIZES = [['sem barra final', ''], ['com barra final', '/']] as const;

test.describe('@integration Entrada pela raiz (spec 120) — backend real', () => {
  test.setTimeout(90_000);
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  const workers: InsertEligibilityWorkerResult[] = [];
  const vacancies: string[] = [];

  test.afterAll(() => {
    for (const w of workers) {
      runSQL(`DELETE FROM prescreening_event_receipt WHERE worker_id = '${w.workerId}'`);
      cleanupEligibilityWorker(w.workerId);
    }
    for (const v of vacancies) cleanupMinimalVacancy(v);
  });

  async function login(page: Page, w: InsertEligibilityWorkerResult): Promise<void> {
    workers.push(w);
    await loginNewWorker(page, w.authUid, `${w.authUid}@test.local`);
  }

  for (const [rotulo, caminho] of RAIZES) {
    test(`documento pendente (${rotulo}) → /worker/profile?tab=documents`, async ({ page }) => {
      await login(page, insertEligibilityWorker({ occupation: 'AT', docCriminalRecord: false }));
      await page.goto(caminho);
      await expect(page).toHaveURL(/\/worker\/profile\?tab=documents$/, { timeout: 20_000 });
      const slot = page.getByTestId('doc-slot-criminal_record');
      await expect(slot).toBeVisible({ timeout: 20_000 });
      await expect(slot).toHaveScreenshot(`entrada-raiz-documentos-${rotulo.replace(/ /g, '-')}.png`, { maxDiffPixels: 200, animations: 'disabled' });
    });

    test(`sem pendência e com questionário aberto (${rotulo}) → /vacantes/<id>/prescreening`, async ({ page }) => {
      const w = insertEligibilityWorker({ occupation: 'AT' }); // todos os campos e documentos: nada pendente
      const vacancyId = insertMinimalVacancy({ includeInPublicListing: true }); // vaga aplicável (publicável + recibo da carga)
      vacancies.push(vacancyId);
      await login(page, w);
      seedOpenSession(w.workerId, vacancyId);
      await page.goto(caminho);
      await expect(page).toHaveURL(new RegExp(`/vacantes/${vacancyId}/prescreening$`), { timeout: 20_000 });
      const casca = page.getByTestId('prescreening-page');
      await expect(casca).toBeVisible({ timeout: 20_000 });
      await page.waitForLoadState('networkidle');
      await expect(casca).toHaveScreenshot(`entrada-raiz-questionario-${rotulo.replace(/ /g, '-')}.png`, { maxDiffPixels: 200, animations: 'disabled' });
    });
  }

  test('a entrada leva aos documentos UMA vez: voltar a `/` por navegação interna abre a home (bloco do cadastro incompleto)', async ({ page }) => {
    await login(page, insertEligibilityWorker({ occupation: 'AT', docCriminalRecord: false }));
    await page.goto('');
    await expect(page).toHaveURL(/\/worker\/profile\?tab=documents$/, { timeout: 20_000 });
    await navigateToHomeInternally(page);
    await expect(page).toHaveURL(/\/$/);
    const aviso = page.getByTestId('complete-profile-notice');
    await expect(aviso).toBeVisible({ timeout: 20_000 });
    await expect(aviso).toHaveScreenshot('entrada-raiz-home-apos-navegacao-interna.png', { maxDiffPixels: 200, animations: 'disabled' });
  });
});
