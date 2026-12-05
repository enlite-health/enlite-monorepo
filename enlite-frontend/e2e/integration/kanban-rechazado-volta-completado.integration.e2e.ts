/**
 * kanban-rechazado-volta-completado.integration.e2e.ts @integration
 *
 * Rechazados → Completado no Kanban da vaga (PR #976), pela TELA, contra frontend real (Vite) +
 * backend real (Docker, USE_MOCK_AUTH=true) + Postgres real. Molde: `funil-vacante-motivo.integration.e2e.ts`.
 *
 * Por quê: a operação marcou como rechazado quem só faltou ao encuadre e não tinha como devolver a Completado.
 * A volta é CORREÇÃO, nunca atalho para pular o pré-screening:
 *   rechazado-volta-completado-feliz        — quem já esteve em Completado: arrasta, motivo, card em Completado
 *   rechazado-nunca-completou-recusa        — quem nunca esteve em Completado: 422 COMPLETED_NOT_REACHED, banner, card fica
 *   completado-fechado-para-outras-colunas  — de Seleccionados para Completado: o drop não chega à API; o menu não oferece
 */

import { test, expect, type Page, type Request } from '@playwright/test';
import { seedVacancyWithCards, readTrail, putMove, chooseReasonInModal } from '../helpers/funnel-move-e2e-helper';
import { seedMockStaff, cleanupMockStaff } from '../helpers/vacancy-notes-e2e-helper';
import { gotoVacancyDetail } from '../helpers/compativeis-e2e-helper';
import { dragKanbanCard } from '../helpers/kanban-notes-e2e-helper';
import { loginAs, tokenFor, type MockUser } from '../helpers/abac-stack-helper';
import { getWjaByWorkerAndJob } from '../helpers/wja-test-helper';

const BACKEND_URL = process.env.E2E_BACKEND_URL ?? 'http://localhost:8080';

const MOCK_STAFF: MockUser = {
  uid: 'e2e-int-staff-rechazado-completado',
  email: 'staff.rechazado.completado@e2e.test',
  role: 'admin',
  country: 'AR',
};
const MOCK_TOKEN = tokenFor(MOCK_STAFF);

const ALL_COLUMN_IDS = [
  'INVITED', 'INICIADO', 'PRE_SCREENING', 'BLOQUEADO', 'COMPLETED', 'SELECTED', 'QUICK_RESPONSE_TEAM', 'REJECTED',
] as const;

/** Colapsa as colunas fora do caso: origem e destino lado a lado na viewport (régua do drag). */
async function collapseColumnsExcept(page: Page, keep: readonly string[]): Promise<void> {
  for (const id of ALL_COLUMN_IDS) {
    if (keep.includes(id)) continue;
    const collapseButton = page.getByTestId(`kanban-column-${id}-collapse`);
    if (await collapseButton.count()) await collapseButton.click();
  }
  await page.waitForTimeout(400); // transition-all duration-300 assenta antes do boundingBox()
}

const cardIn = (page: Page, column: string, wjaId: string) =>
  page.getByTestId(`kanban-column-${column}`).locator(`[data-testid="kanban-card-${wjaId}"]`);

const isMovePut = (r: Request) => /\/move$/.test(r.url()) && r.method() === 'PUT';

test.describe('Kanban da vaga — Rechazados volta a Completado @integration', () => {
  test.use({ viewport: { width: 1366, height: 768 }, locale: 'es-AR', timezoneId: 'America/Argentina/Buenos_Aires' });
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(120_000);

  test.beforeAll(() => seedMockStaff(MOCK_STAFF, 'E2E Rechazado Completado'));
  test.afterAll(() => cleanupMockStaff(MOCK_STAFF));

  test('rechazado-volta-completado-feliz', async ({ page, request }) => {
    // Esteve em Completado de verdade: nasce COMPLETED e é rechazado pela API (trilha COMPLETED → REJECTED).
    const seed = seedVacancyWithCards([{ stage: 'COMPLETED' }]);
    const [card] = seed.cards;
    try {
      const rej = await putMove(request, BACKEND_URL, MOCK_TOKEN, card.encuadreId, { targetStage: 'REJECTED', reasonCategory: 'OTHER' });
      expect(rej.status, `rechazar deveria ser 2xx: ${JSON.stringify(rej.body)}`).toBe(200);

      await loginAs(page, MOCK_STAFF);
      await gotoVacancyDetail(page, seed.vacancyId);
      await collapseColumnsExcept(page, ['COMPLETED', 'REJECTED']);
      await expect(cardIn(page, 'REJECTED', card.wjaId)).toBeVisible();

      const [firstPut] = await Promise.all([page.waitForResponse((r) => isMovePut(r.request())), dragKanbanCard(page, card.wjaId, 'COMPLETED')]);
      expect(firstPut.status(), 'sair de Rechazados sem motivo pede motivo (422)').toBe(422);

      const modal = page.getByTestId('move-reason-modal');
      await expect(modal).toBeVisible();
      await expect(page.getByTestId('move-reason-option-rejeitado-por-engano')).toBeVisible();
      await expect(page.getByTestId('kanban-board')).toHaveScreenshot('rechazado-completado-1-motivo.png', { maxDiffPixelRatio: 0.05 });

      const [confirmPut] = await Promise.all([
        page.waitForResponse((r) => isMovePut(r.request())),
        chooseReasonInModal(page, 'move-reason', 'REJEITADO_POR_ENGANO'),
      ]);
      expect(confirmPut.ok(), `PUT com motivo deveria ser 2xx, veio ${confirmPut.status()}`).toBe(true);
      await expect(modal).toHaveCount(0);

      await expect(cardIn(page, 'COMPLETED', card.wjaId)).toBeVisible({ timeout: 15_000 });
      await expect(cardIn(page, 'REJECTED', card.wjaId)).toHaveCount(0);
      await expect(page.getByTestId('kanban-board')).toHaveScreenshot('rechazado-completado-2-em-completado.png', { maxDiffPixelRatio: 0.05 });

      expect(getWjaByWorkerAndJob(card.workerId, seed.vacancyId)?.funnelStage).toBe('COMPLETED');
      const last = readTrail(card.wjaId).slice(-1)[0];
      expect(last).toMatchObject({ oldValue: 'REJECTED', newValue: 'COMPLETED', reasonCategory: 'REJEITADO_POR_ENGANO' });
    } finally {
      seed.cleanup();
    }
  });

  test('rechazado-nunca-completou-recusa', async ({ page }) => {
    // Rechazado sem nunca ter estado em Completado (ex.: Talentum NOT_QUALIFIED). Apto, para a recusa ser SÓ a regra nova.
    const seed = seedVacancyWithCards([{ stage: 'REJECTED', apto: true }]);
    const [card] = seed.cards;
    try {
      await loginAs(page, MOCK_STAFF);
      await gotoVacancyDetail(page, seed.vacancyId);
      await collapseColumnsExcept(page, ['COMPLETED', 'REJECTED']);
      await expect(cardIn(page, 'REJECTED', card.wjaId)).toBeVisible();

      const [put] = await Promise.all([page.waitForResponse((r) => isMovePut(r.request())), dragKanbanCard(page, card.wjaId, 'COMPLETED')]);
      expect(put.status()).toBe(422);
      expect(await put.json()).toMatchObject({ code: 'COMPLETED_NOT_REACHED' });

      // A recusa vem ANTES do motivo: nenhum modal pede motivo inútil; o banner explica em espanhol.
      await expect(page.getByTestId('move-reason-modal')).toHaveCount(0);
      const banner = page.getByTestId('kanban-move-error');
      await expect(banner).toBeVisible();
      await expect(banner).toContainText('Solo vuelve a Completado quien ya estuvo en Completado en esta vacante');
      await expect(cardIn(page, 'REJECTED', card.wjaId)).toBeVisible();
      await expect(page.locator('main')).toHaveScreenshot('rechazado-completado-3-recusa.png', { maxDiffPixelRatio: 0.05 });

      expect(getWjaByWorkerAndJob(card.workerId, seed.vacancyId)?.funnelStage, 'continua REJECTED').toBe('REJECTED');
    } finally {
      seed.cleanup();
    }
  });

  test('completado-fechado-para-outras-colunas', async ({ page }) => {
    const seed = seedVacancyWithCards([{ stage: 'SELECTED' }, { stage: 'REJECTED', apto: true }], { providersNeeded: 2 });
    const [selected, rejected] = seed.cards;
    try {
      await loginAs(page, MOCK_STAFF);
      await gotoVacancyDetail(page, seed.vacancyId);
      await collapseColumnsExcept(page, ['COMPLETED', 'SELECTED', 'REJECTED']);
      await expect(cardIn(page, 'SELECTED', selected.wjaId)).toBeVisible();

      const puts: string[] = [];
      page.on('request', (r) => { if (isMovePut(r)) puts.push(r.url()); });
      await dragKanbanCard(page, selected.wjaId, 'COMPLETED');
      await page.waitForTimeout(1_000);
      expect(puts, 'soltar de Seleccionados em Completado não chama a API').toHaveLength(0);
      await expect(cardIn(page, 'SELECTED', selected.wjaId)).toBeVisible();

      // Menu "Mover a…": Completado só aparece no card de Rechazados.
      const selCard = page.locator(`[data-testid="kanban-card-${selected.wjaId}"]`);
      await selCard.getByTestId('move-to-button').click();
      await expect(selCard.getByTestId('move-to-option-COMPLETED')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await page.mouse.click(5, 5);

      const rejCard = page.locator(`[data-testid="kanban-card-${rejected.wjaId}"]`);
      await rejCard.getByTestId('move-to-button').click();
      await expect(rejCard.getByTestId('move-to-option-COMPLETED')).toBeVisible();
      await expect(page.getByTestId('kanban-board')).toHaveScreenshot('rechazado-completado-4-menu.png', { maxDiffPixelRatio: 0.05 });

      expect(getWjaByWorkerAndJob(selected.workerId, seed.vacancyId)?.funnelStage).toBe('SELECTED');
    } finally {
      seed.cleanup();
    }
  });
});
