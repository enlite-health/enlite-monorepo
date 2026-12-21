/**
 * regua-arrastar-no-kanban.integration.e2e.ts — a OPERADORA arrasta o card no Kanban da vaga e nenhuma régua abre.
 *
 * Achado 1 da revisão de 20/12. A prestadora (cadastro completo) está em Invitados; a operadora arrasta o card para cada coluna que
 * aceita arrasto fora de Invitados e responde o que a tela pergunta (papel, motivo do salto ou motivo do rechazo).
 * Oráculo = o banco: a etapa mudou, não houve `application.created` e a prestadora não tem régua nenhuma.
 * O caso sem candidatura prévia (a tela não o alcança: card órfão não arrasta) está em worker-functions/tests/e2e/regua-postulacao.
 *
 * Como rodar: o stack e o Vite do cabeçalho de regua-jornada-prestador.integration.e2e.ts, e depois
 *   npx playwright test --project=integration e2e/integration/regua-arrastar-no-kanban.integration.e2e.ts
 */
import '../helpers/regua123-stack-env'; // PRIMEIRO: define os defaults do stack regua123 quando nenhuma das 3 variáveis foi exportada
import { test, expect, type Page } from '@playwright/test';
import { cleanupEligibilityWorker, cleanupMinimalVacancy, insertAptoWorker, insertMinimalVacancy } from '../helpers/eligibility-worker-helper';
import { MOCK_ADMIN, loginAsKanbanAdmin, openKanban } from '../helpers/talentumWebhookHelper';
import { insertWJA, cleanupWJAAndEncuadre } from '../helpers/wja-test-helper';
import { dndKitDrag } from '../helpers/dndKitDrag';
import { safeSql } from '../helpers/abac-stack-helper';
import { concederPaisAoAdmin, contaInstancias, lines, sql, travaDoStack } from '../helpers/regua-banco-helper';

const motivoDoSalto = async (page: Page): Promise<void> => {
  await page.getByText('Encuadre anticipado', { exact: true }).click();
  await page.getByRole('button', { name: 'Confirmar' }).click();
};
const RESPONDE: Record<string, (page: Page) => Promise<void>> = {
  QUICK_RESPONSE_TEAM: motivoDoSalto,
  SELECTED: async (page) => {
    await page.locator('[data-testid^="role-option-"]').first().click();
    await page.getByTestId('role-confirm').click();
    await motivoDoSalto(page);
  },
  REJECTED: async (page) => {
    await page.locator('[data-testid^="rejection-option-"]').first().click();
    await page.getByTestId('rejection-confirm').click();
  },
};

for (const [coluna, responde] of Object.entries(RESPONDE)) {
  test(`@integration operadora arrasta de Invitados para ${coluna} → a etapa muda e nenhuma régua abre`, async ({ page }) => {
    test.setTimeout(120_000);
    travaDoStack();
    const { workerId } = insertAptoWorker();
    const vacancyId = insertMinimalVacancy({ includeInPublicListing: true });
    const wjaId = insertWJA({ workerId, jobPostingId: vacancyId, funnelStage: 'INVITED', source: 'manual' });
    const revogarPais = concederPaisAoAdmin(MOCK_ADMIN);
    try {
      await page.setViewportSize({ width: 1920, height: 1080 });
      await loginAsKanbanAdmin(page);
      await openKanban(page, vacancyId);
      const card = page.getByTestId(`kanban-draggable-${wjaId}`);
      await card.scrollIntoViewIfNeeded(); // fora da janela, o mouse não pega o card
      await dndKitDrag(page, card, page.getByTestId(`kanban-column-${coluna}`));
      await responde(page);

      await expect.poll(() => sql(`SELECT application_funnel_stage FROM worker_job_applications WHERE id = '${wjaId}'`), { timeout: 15_000 }).toBe(coluna);
      expect(lines(`SELECT id FROM domain_events WHERE event = 'application.created' AND payload->>'workerId' = '${workerId}'`), 'arrastar não é postular').toEqual([]);
      expect(contaInstancias(workerId), 'nenhuma régua aberta').toBe(0);
      await expect(page.getByTestId(`kanban-column-${coluna}-count`)).toHaveText('1');
      await expect(page.getByTestId(`kanban-column-${coluna}-count`)).toHaveScreenshot(`regua-arrastar-${coluna.toLowerCase()}.png`, { maxDiffPixelRatio: 0.05 });
    } finally {
      safeSql(`DELETE FROM domain_events WHERE payload->>'workerId' = '${workerId}'`);
      cleanupWJAAndEncuadre(workerId, vacancyId);
      cleanupEligibilityWorker(workerId);
      cleanupMinimalVacancy(vacancyId);
      revogarPais();
    }
  });
}
