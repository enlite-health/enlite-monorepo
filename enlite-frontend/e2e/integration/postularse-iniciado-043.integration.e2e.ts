/**
 * postularse-iniciado-043.integration.e2e.ts @integration
 *
 * Spec 043 (D474): só o CLIQUE em "Postularse" cria o Iniciado; o bloqueado entra em
 * Iniciados com a tag BLOQUEADO e borda vermelha.
 *
 * Frontend real + backend real (USE_MOCK_AUTH=true) + Postgres real. O endpoint
 * /api/worker-applications/track-channel NÃO é mockado: a decisão (200 elegível / 403 barrado)
 * vem do gate do backend. O Kanban é lido como ADMIN, em outro contexto de navegador.
 *
 * ATUALIZAÇÃO spec 118 (DF-3, T601): o clique em "Postularse" NÃO cria mais Iniciado/BLOQUEADO — navega para o chat de prescreening
 * (/vacantes/:id/prescreening), sem track-channel. Removidos o FELIZ (convidado clica → card em INICIADO) e o ALT1 (incompleto clica →
 * card BLOQUEADO): ambos dependiam do track-channel disparado pelo botão, que deixou de existir. Resta o ALT2.
 *
 * Cenário:
 *   ALT2  — worker logado abre a página com utm_source e NÃO clica → nenhuma chamada a
 *           track-channel, nenhuma WJA nem tentativa bloqueada no banco, nenhum card no Kanban
 *           (M1/A1).
 *
 * Cada teste usa a PRÓPRIA vaga e o PRÓPRIO worker (os workers do helper têm todos o mesmo nome).
 *
 * Pré-condições: docker (postgres + api) + pnpm dev. Run: pnpm test:e2e:integration -g "043"
 */

import { test, expect, type Browser, type Page } from '@playwright/test';
import {
  insertEligibilityWorker,
  cleanupEligibilityWorker,
  insertMinimalVacancy,
  cleanupMinimalVacancy,
  setWorkerStatus,
  getWorkerStatusByAuthUid,
} from '../helpers/eligibility-worker-helper';
import { runSQL } from '../helpers/patient-detail-a-helper';
import { loginNewWorker } from '../helpers/worker-realreg-auth-helper';
import { loginAsKanbanAdmin, openKanban } from '../helpers/talentumWebhookHelper';

const WHATSAPP_URL = 'https://wa.me/5491155550430';

/** Captura window.open (o redirect do WhatsApp) sem abrir aba real. */
async function captureWindowOpen(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { __openedUrls: string[] }).__openedUrls = [];
    window.open = ((u?: string | URL) => {
      (window as unknown as { __openedUrls: string[] }).__openedUrls.push(String(u));
      return null;
    }) as typeof window.open;
  });
}

async function openedUrls(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __openedUrls?: string[] }).__openedUrls ?? []);
}

/** Conta as chamadas a track-channel que saem da página (request, não só resposta). */
function countTrackChannelRequests(page: Page): () => number {
  let n = 0;
  page.on('request', (req) => {
    if (req.url().includes('/api/worker-applications/track-channel')) n += 1;
  });
  return () => n;
}

/** Abre o Kanban da vaga como ADMIN, em um contexto separado do worker. */
async function openKanbanAsAdmin(browser: Browser, baseURL: string | undefined, vacancyId: string) {
  const adminContext = await browser.newContext({
    baseURL: baseURL ?? 'http://localhost:5173',
    viewport: { width: 1920, height: 1080 },
  });
  const adminPage = await adminContext.newPage();
  await loginAsKanbanAdmin(adminPage);
  await openKanban(adminPage, vacancyId);
  return { adminContext, adminPage };
}

function countRows(sql: string): number {
  return Number(runSQL(sql));
}

test.describe('043 — só o clique em Postularse cria Iniciado; bloqueado em Iniciados @integration', () => {
  test.setTimeout(120_000);
  test.use({ viewport: { width: 1920, height: 1080 } });

  const vacancies: string[] = [];
  const workerIds: string[] = [];

  test.afterAll(() => {
    for (const w of workerIds) cleanupEligibilityWorker(w);
    for (const v of vacancies) cleanupMinimalVacancy(v);
  });

  // ── ALT2 ─────────────────────────────────────────────────────────────────────
  test('alt2 — abrir a página com utm_source e NÃO clicar → nenhuma WJA, nenhuma tentativa, nenhum card', async ({ page, browser, baseURL }) => {
    const vacancyId = insertMinimalVacancy({ talentumWhatsappUrl: WHATSAPP_URL });
    vacancies.push(vacancyId);

    const w = insertEligibilityWorker({ occupation: 'AT' });
    workerIds.push(w.workerId);
    setWorkerStatus(w.workerId, 'REGISTERED');
    expect(getWorkerStatusByAuthUid(w.authUid), 'pré-condição: worker elegível (REGISTERED)').toBe('REGISTERED');

    await captureWindowOpen(page);
    const tracks = countTrackChannelRequests(page);
    await loginNewWorker(page, w.authUid, `${w.authUid}@test.local`);

    await page.goto(`/vacantes/${vacancyId}?utm_source=whatsapp`, { waitUntil: 'networkidle', timeout: 30_000 });
    await expect(page.getByRole('button', { name: /Postularse/i })).toBeVisible({ timeout: 15_000 });
    // O utm_source continua guardado para o clique, mas nada vai ao servidor.
    expect(
      await page.evaluate(() => sessionStorage.getItem('enlite_utm_source')),
      'o utm_source fica na sessão, para o clique',
    ).toBe('whatsapp');
    // Dá tempo a qualquer efeito tardio (o antigo disparava ao carregar a vaga).
    await page.waitForTimeout(3_000);

    expect(tracks(), 'abrir a página NÃO chama track-channel').toBe(0);
    expect(await openedUrls(page), 'nem abre o WhatsApp').toHaveLength(0);
    expect(
      countRows(`SELECT count(*) FROM worker_job_applications WHERE job_posting_id = '${vacancyId}'`),
      'nenhuma WJA nova no banco',
    ).toBe(0);
    expect(
      countRows(`SELECT count(*) FROM worker_blocked_applications WHERE job_posting_id = '${vacancyId}'`),
      'nenhuma tentativa bloqueada no banco',
    ).toBe(0);

    const { adminContext, adminPage } = await openKanbanAsAdmin(browser, baseURL, vacancyId);
    try {
      // O board está montado e nenhuma coluna tem card desta vaga.
      await expect(adminPage.locator('[data-testid="kanban-board"]')).toBeVisible();
      await expect(adminPage.locator('[data-testid="kanban-column-INICIADO-count"]')).toHaveText('0');
      await expect(adminPage.locator('[data-testid="kanban-column-REJECTED-count"]')).toHaveText('0');
      await expect(adminPage.locator('[data-testid^="kanban-card-"][data-stage]')).toHaveCount(0);
      await expect(adminPage.locator('[data-testid="kanban-board"]')).toHaveScreenshot(
        'postularse-043-alt2-board-vazio.png',
        { maxDiffPixelRatio: 0.05 },
      );
    } finally {
      await adminContext.close();
    }
  });
});
