/**
 * regua-para-ao-fechar-vaga.integration.e2e.ts — a OPERADORA dá baixa na vaga pela ficha e as réguas da vaga param.
 *
 * Achado 3 da revisão de 20/12: fechar a vaga só parava a régua do convite (R01); a do questionário (R03) e a do encuadre
 * (R04) seguiam mandando mensagem de uma vaga que não existe mais.
 *
 *   PRESTADORAS — as duas entram pela tela e clicam Postularse. A 1ª fica com o questionário aberto (R03 aberta); a 2ª
 *                 termina o questionário (R03 encerra, R04 abre com o S0 agendado).
 *   OPERADORA   — abre a ficha da vaga, clica "Dar de baja" e confirma.
 *   Oráculo     — o banco: R03 e R04 encerradas STOPPED_BY_EVENT, nenhum passo agendado.
 *
 * O serviço de pré-screening não existe no stack `regua123`: INITIATED/COMPLETED entram pela rota interna, como o serviço
 * publicaria. O Pub/Sub é só log em NODE_ENV=test: `entregarEventos*` faz o push. Side-effects: ZERO mensagem real.
 *
 * Como rodar: o stack e o Vite do cabeçalho de regua-jornada-prestador.integration.e2e.ts, e depois
 *   npx playwright test --project=integration e2e/integration/regua-para-ao-fechar-vaga.integration.e2e.ts
 */
import '../helpers/regua123-stack-env'; // PRIMEIRO: define os defaults do stack regua123 quando nenhuma das 3 variáveis foi exportada
import { test, expect, type Browser, type APIRequestContext } from '@playwright/test';
import {
  cleanupEligibilityWorker, cleanupMinimalVacancy, insertAptoWorker, insertMinimalVacancy, resolveWorkerIdByAuthUid,
} from '../helpers/eligibility-worker-helper';
import { openWithWorkerSession } from '../helpers/worker-realreg-auth-helper';
import { installGoogleMapsFake } from '../helpers/google-maps-fake';
import { MOCK_ADMIN, loginAsKanbanAdmin } from '../helpers/talentumWebhookHelper';
import { safeSql } from '../helpers/abac-stack-helper';
import {
  concederPaisAoAdmin, entregarEventos, entregarEventosDaVaga, eventoPrescreening, instancias, passos, sql, travaDoStack,
} from '../helpers/regua-banco-helper';

test.use({ video: 'on' });

/** A prestadora entra e clica Postularse; o INITIATED cria a candidatura e a R03 abre. */
async function postularse(browser: Browser, request: APIRequestContext, worker: ReturnType<typeof insertAptoWorker>, vacancyId: string, sessionId: string): Promise<void> {
  const context = await browser.newContext();
  try {
    const p = await context.newPage();
    await installGoogleMapsFake(p);
    await openWithWorkerSession(p, worker.authUid, worker.email);
    expect(resolveWorkerIdByAuthUid(worker.authUid), 'o login caiu na prestadora semeada').toBe(worker.workerId);
    await p.goto(`/vacantes/${vacancyId}`, { waitUntil: 'networkidle', timeout: 30_000 });
    await p.getByRole('button', { name: /Postularse/i }).click();
    await expect(p).toHaveURL(new RegExp(`/vacantes/${vacancyId}/prescreening$`), { timeout: 15_000 });
    await eventoPrescreening(request, { type: 'INITIATED', sessionId, workerId: worker.workerId, jobPostingId: vacancyId });
    expect(await entregarEventos(request, worker.workerId, 'application.created')).toBe(1);
    expect(instancias(worker.workerId, 'R03_PRESCREENING')[0]?.fim, 'R03 aberta pela postulação').toBe('ABERTA');
  } finally {
    await context.close().catch(() => undefined);
  }
}

test('@integration operadora dá baixa na vaga pela ficha → a R03 e a R04 das prestadoras param', async ({ browser, page, request }) => {
  test.setTimeout(300_000);
  travaDoStack();

  const vacancyId = insertMinimalVacancy({ includeInPublicListing: true });
  const comQuestionario = insertAptoWorker();
  const avaliada = insertAptoWorker();
  const sessoes = { q: crypto.randomUUID(), a: crypto.randomUUID() };
  const revogarPais = concederPaisAoAdmin(MOCK_ADMIN);
  try {
    // ── 1. As duas prestadoras se postulam; a 2ª termina o questionário → R04 abre ────────────────────────────────────────
    await postularse(browser, request, comQuestionario, vacancyId, sessoes.q);
    await postularse(browser, request, avaliada, vacancyId, sessoes.a);
    await eventoPrescreening(request, { type: 'COMPLETED', sessionId: sessoes.a, workerId: avaliada.workerId, jobPostingId: vacancyId });
    const [r03] = instancias(comQuestionario.workerId, 'R03_PRESCREENING');
    const [r04] = instancias(avaliada.workerId, 'R04_ENCUADRE');
    expect(r04?.fim, 'R04 aberta ao terminar o questionário').toBe('ABERTA');
    expect(passos(r03.id).some((s) => s.endsWith(':SCHEDULED')), 'lembrete da R03 agendado').toBe(true);
    expect(passos(r04.id).some((s) => s.endsWith(':SCHEDULED')), 'mensagem da R04 agendada').toBe(true);

    // ── 2. OPERADORA abre a ficha da vaga, clica "Dar de baja" e confirma ─────────────────────────────────────────────────
    await loginAsKanbanAdmin(page);
    await page.goto(`/admin/vacancies/${vacancyId}`);
    await page.getByTestId('vacancy-baja-button').click();
    await expect(page.getByTestId('vacancy-baja-confirm')).toBeVisible();
    await page.getByTestId('vacancy-baja-confirm-ok').click();
    await expect(page.getByTestId('vacancy-de-baja-banner')).toBeVisible({ timeout: 15_000 });
    expect(sql(`SELECT status FROM job_postings WHERE id = '${vacancyId}'`)).toBe('DE_BAJA');

    // ── 3. A baixa vira evento da vaga: R03 e R04 encerradas, nenhum passo pendente ───────────────────────────────────────
    expect(await entregarEventosDaVaga(request, vacancyId, 'vacancy.closed'), 'a baixa virou evento').toBe(1);
    expect(instancias(comQuestionario.workerId, 'R03_PRESCREENING')[0].fim, 'R03 parou').toBe('STOPPED_BY_EVENT');
    expect(instancias(avaliada.workerId, 'R04_ENCUADRE')[0].fim, 'R04 parou').toBe('STOPPED_BY_EVENT');
    const pendentes = [...passos(r03.id), ...passos(r04.id)].filter((s) => s.endsWith(':SCHEDULED'));
    expect(pendentes, 'nenhum passo da R03/R04 continua agendado').toEqual([]);

    await expect(page.getByTestId('vacancy-de-baja-banner')).toHaveScreenshot('regua-fechar-vaga-banner.png', { maxDiffPixelRatio: 0.05 });
    expect(sql(`SELECT count(*) FROM messaging_outbox WHERE status = 'sent'`), 'nenhum WhatsApp enviado').toBe('0');
  } finally {
    for (const w of [comQuestionario.workerId, avaliada.workerId]) {
      safeSql(`DELETE FROM messaging_outbox WHERE worker_id = '${w}'`);
      safeSql(`DELETE FROM regua_instances WHERE worker_id = '${w}'`); // passos e sinais caem em CASCADE
      safeSql(`DELETE FROM domain_events WHERE payload->>'workerId' = '${w}'`);
    }
    safeSql(`DELETE FROM domain_events WHERE payload->>'vacancyId' = '${vacancyId}'`);
    safeSql(`DELETE FROM prescreening_event_receipt WHERE session_id IN ('${sessoes.q}', '${sessoes.a}')`);
    cleanupEligibilityWorker(comQuestionario.workerId);
    cleanupEligibilityWorker(avaliada.workerId);
    cleanupMinimalVacancy(vacancyId);
    revogarPais();
  }
});
