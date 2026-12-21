/**
 * regua-para-na-rejeicao-manual.integration.e2e.ts @integration — a rejeição à mão para os lembretes do questionário (R03).
 *
 * Achado da revisão de 20/12: levar a candidatura a Rechazados no Kanban não parava a R03; a prestadora rejeitada seguia
 * recebendo "complete o questionário" até o fim da sequência (medido em prd: R03 aberta com candidatura REJECTED).
 *
 * Duas pessoas, duas sessões, no stack real `regua123` (Vite + API + Postgres, USE_MOCK_AUTH=true), nenhuma /api/** simulada:
 *   PRESTADORA — entra pela tela e clica "Postularse" na vaga (a tela leva ao chat do questionário).
 *   OPERADORA  — abre o Kanban da vaga, clica "Rechazar" no card da prestadora e escolhe o motivo no modal.
 * Depois de cada ação o teste lê no banco o que a régua fez.
 *
 * O QUE NÃO É TELA (o mesmo limite de regua-jornada-prestador): o chat do questionário não existe neste stack, então o
 * INITIATED que o serviço publicaria ao abrir o chat entra pela rota interna; e o Pub/Sub é só log em NODE_ENV=test, então
 * cada `domain_events` pendente é entregue à API como o push faria (`entregarEventos`).
 *
 * Side-effects: ZERO mensagem real (Cloud Tasks é log; conferido `messaging_outbox WHERE status='sent'` = 0). Massa sintética.
 *
 * Como rodar: o stack e o Vite do cabeçalho de regua-jornada-prestador.integration.e2e.ts, e depois
 *   npx playwright test --project=integration e2e/integration/regua-para-na-rejeicao-manual.integration.e2e.ts
 */
import '../helpers/regua123-stack-env'; // PRIMEIRO: define os defaults do stack regua123 quando nenhuma das 3 variáveis foi exportada
import { test, expect } from '@playwright/test';
import {
  cleanupEligibilityWorker, cleanupMinimalVacancy, insertAptoWorker, insertMinimalVacancy, resolveWorkerIdByAuthUid,
} from '../helpers/eligibility-worker-helper';
import { openWithWorkerSession } from '../helpers/worker-realreg-auth-helper';
import { installGoogleMapsFake } from '../helpers/google-maps-fake';
import { MOCK_ADMIN, loginAsKanbanAdmin, openKanban } from '../helpers/talentumWebhookHelper';
import { safeSql } from '../helpers/abac-stack-helper';
import { concederPaisAoAdmin, entregarEventos, eventoPrescreening, instancias, passos, sql, travaDoStack } from '../helpers/regua-banco-helper';

test.use({ video: 'on' });

test('@integration operadora rejeita no Kanban (botão Rechazar + motivo) → a R03 da prestadora para (lembretes cancelados)', async ({ browser, request }) => {
  test.setTimeout(240_000);
  travaDoStack();

  const worker = insertAptoWorker();
  const workerId = worker.workerId;
  const vacancyId = insertMinimalVacancy({ includeInPublicListing: true });
  const sessionId = crypto.randomUUID();
  const revogarPais = concederPaisAoAdmin(MOCK_ADMIN);
  const prestadora = await browser.newContext();
  const operadora = await browser.newContext();
  try {
    // ── 1. PRESTADORA entra e clica Postularse; o chat (INITIATED) cria a candidatura → application.created → R03 abre ────
    const p = await prestadora.newPage();
    await installGoogleMapsFake(p);
    await openWithWorkerSession(p, worker.authUid, worker.email);
    expect(resolveWorkerIdByAuthUid(worker.authUid), 'o login caiu na prestadora semeada').toBe(workerId);
    await p.goto(`/vacantes/${vacancyId}`, { waitUntil: 'networkidle', timeout: 30_000 });
    await p.getByRole('button', { name: /Postularse/i }).click();
    await expect(p).toHaveURL(new RegExp(`/vacantes/${vacancyId}/prescreening$`), { timeout: 15_000 });
    await eventoPrescreening(request, { type: 'INITIATED', sessionId, workerId, jobPostingId: vacancyId });
    expect(await entregarEventos(request, workerId, 'application.created')).toBe(1);
    const [r03] = instancias(workerId, 'R03_PRESCREENING');
    expect(r03?.fim, 'R03 aberta pela postulação (cadastro completo)').toBe('ABERTA');
    expect(passos(r03.id).filter((s) => s.startsWith('P_L1:')), 'lembrete P-L1 agendado').toEqual(['P_L1:EMAIL:SCHEDULED', 'P_L1:WHATSAPP:SCHEDULED']);
    const wjaId = sql(`SELECT id FROM worker_job_applications WHERE worker_id = '${workerId}' AND job_posting_id = '${vacancyId}'`);

    // ── 2. OPERADORA clica Rechazar no card de Pre Screening e escolhe o motivo ───────────────────────────────────────────
    const o = await operadora.newPage();
    await loginAsKanbanAdmin(o);
    await openKanban(o, vacancyId);
    const card = o.locator(`[data-testid="kanban-draggable-${wjaId}"]`);
    await expect(card, 'card da prestadora no Kanban').toBeVisible({ timeout: 15_000 });
    await card.getByTestId('reject-button').click();
    await expect(o.getByTestId('rejection-confirm'), 'o modal de motivo abriu').toBeDisabled();
    await o.locator('[data-testid^="rejection-option-"]').first().click({ timeout: 10_000 });
    await expect(o.getByTestId('rejection-confirm')).toBeEnabled();
    await o.getByTestId('rejection-confirm').click({ timeout: 10_000 });
    await expect.poll(() => sql(`SELECT application_funnel_stage FROM worker_job_applications WHERE id = '${wjaId}'`), { timeout: 15_000 }).toBe('REJECTED');

    // ── 3. A régua recebe a rejeição: R03 encerrada, nenhum lembrete pendente ────────────────────────────────────────────
    expect(await entregarEventos(request, workerId, 'application.rejected'), 'a rejeição virou evento para a régua').toBe(1);
    expect(instancias(workerId, 'R03_PRESCREENING')[0].fim, 'R03 parou').toBe('STOPPED_BY_EVENT');
    const depois = passos(r03.id);
    expect(depois.filter((s) => s.endsWith(':SCHEDULED')), 'nenhum passo da R03 continua agendado').toEqual([]);
    expect(depois.filter((s) => s.startsWith('P_L1:')), 'o lembrete P-L1 foi cancelado').toEqual(['P_L1:EMAIL:CANCELLED', 'P_L1:WHATSAPP:CANCELLED']);
    await expect(o.locator('[data-testid="kanban-board"]')).toHaveScreenshot('regua-rejeicao-manual-kanban.png', { maxDiffPixelRatio: 0.05 });

    expect(sql(`SELECT count(*) FROM messaging_outbox WHERE status = 'sent'`), 'nenhum WhatsApp enviado').toBe('0');
  } finally {
    await prestadora.close().catch(() => undefined); // no timeout o Playwright já derrubou o contexto
    await operadora.close().catch(() => undefined);
    safeSql(`DELETE FROM messaging_outbox WHERE worker_id = '${workerId}'`);
    safeSql(`DELETE FROM regua_instances WHERE worker_id = '${workerId}'`); // passos e sinais caem em CASCADE
    safeSql(`DELETE FROM prescreening_event_receipt WHERE session_id = '${sessionId}'`);
    safeSql(`DELETE FROM domain_events WHERE payload->>'workerId' = '${workerId}'`);
    cleanupEligibilityWorker(workerId);
    cleanupMinimalVacancy(vacancyId);
    revogarPais();
  }
});
