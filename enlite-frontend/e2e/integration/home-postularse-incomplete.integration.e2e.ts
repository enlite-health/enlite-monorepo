/**
 * home-postularse-incomplete.integration.e2e.ts @integration
 *
 * ATUALIZAÇÃO spec 118 (DF-3, T601): "Postularse" NAVEGA para /vacantes/:id/prescreening — não chama mais track-channel e não abre
 * mais o IncompleteRegistrationModal nem o PostularseErrorModal a partir do botão (a tela de prescreening trata o cadastro
 * incompleto, F14). Por isso foram REMOVIDOS daqui os testes que dependiam do 403/500 do track-channel disparado pelo clique:
 * "feliz" (modal nomeia os documentos → "Ir a Antecedentes penales"), "alt — falta telefone" e "erro 500 do track-channel →
 * fail-closed". Resta o bloqueio da home para prestador INCOMPLETO (096), que não depende do botão.
 *
 * ATUALIZAÇÃO 096 (regra do Gabriel: vagas na home só com cadastro completo): prestador INCOMPLETO não vê mais a lista na home —
 * nem "Ver Detalles" nem "Postularse" — e nada chama track-channel nem /workers/me/jobs.
 *
 * Frontend real + backend real (USE_MOCK_AUTH=true) + Postgres real. A lista de vagas vem de /api/public/v1/jobs (via o toggle de
 * teste window.__USE_PUBLIC_JOBS_API — não é page.route de dado).
 *
 * Pré-condições: docker (postgres + api) + pnpm dev. Run: pnpm test:e2e:integration
 */

import { test, expect, type Request } from '@playwright/test';
import {
  insertEligibilityWorker,
  cleanupEligibilityWorker,
  insertMinimalVacancy,
  cleanupMinimalVacancy,
  type InsertEligibilityWorkerResult,
} from '../helpers/eligibility-worker-helper';
import { loginNewWorker } from '../helpers/worker-realreg-auth-helper';
import { countJobsRouteCalls, expectHomeBlocked } from '../helpers/home-blocked-helper';

import { gotoHomeInternally } from '../helpers/home-navigation-helper';
test.use({ video: 'on' });

test.describe('@integration Home — cadastro incompleto não vê Postularse/Ver Detalles (bug #2, 096)', () => {
  test.setTimeout(90_000);
  const workers: InsertEligibilityWorkerResult[] = [];
  const vacancies: string[] = [];

  test.afterAll(() => {
    for (const w of workers) cleanupEligibilityWorker(w.workerId);
    for (const v of vacancies) cleanupMinimalVacancy(v);
  });

  test('alt — cadastro incompleto: a home NÃO mostra "Ver Detalles" nem "Postularse" (bloco genérico), sem track-channel e sem /workers/me/jobs', async ({ page }) => {
    const vacancyId = insertMinimalVacancy({ includeInPublicListing: true });
    vacancies.push(vacancyId);
    const w = insertEligibilityWorker({ occupation: 'AT', docCriminalRecord: false });
    workers.push(w);

    const trackChannelRequests: Request[] = [];
    page.on('request', (req) => {
      if (req.url().includes('track-channel')) trackChannelRequests.push(req);
    });
    await page.addInitScript(() => {
      (window as { __USE_PUBLIC_JOBS_API?: boolean }).__USE_PUBLIC_JOBS_API = true;
    });
    await loginNewWorker(page, w.authUid, `${w.authUid}@test.local`);
    const jobsCalls = countJobsRouteCalls(page);
    await gotoHomeInternally(page);

    await expectHomeBlocked(page, jobsCalls);
    await expect(page.getByRole('button', { name: 'Ver Detalles' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Postularse|postularte/ })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Registro incompleto' })).toHaveCount(0);
    expect(trackChannelRequests).toHaveLength(0);
  });
});
