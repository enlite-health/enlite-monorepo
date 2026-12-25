/**
 * regua-para-na-desistencia.prescreening.e2e.ts — a prestadora DESISTE do questionário pela tela e os lembretes param.
 *
 * Achado 2 da revisão de 20/12: o evento WITHDRAWN do serviço de pré-screening não chegava à régua, e a régua do
 * questionário (R03) da vaga abandonada seguia mandando lembrete. Jornada: a prestadora abre as perguntas da vaga A
 * (o serviço publica INITIATED → o monolito cria a candidatura → `application.created` abre a R03 da A), responde 1,
 * abre a vaga B, vê o aviso de processo aberto e clica **Desistir**. A ponte entrega o WITHDRAWN real ao monolito.
 * Oráculo = o banco: a R03 da A termina STOPPED_BY_EVENT sem passo agendado.
 *
 * Stack p114 (ver `prescreening-prestadora.prescreening.e2e.ts`): front 5174 + monolito 8091 + serviço + BFF.
 * Nenhum canal real: o monolito roda NODE_ENV=test, e o teste confere `messaging_outbox` sem `sent`.
 */
import { test, expect, type Page } from '@playwright/test';
import {
  insertAptoWorker, insertMinimalVacancy, cleanupEligibilityWorker, cleanupMinimalVacancy,
} from '../helpers/eligibility-worker-helper';
import { seedQuestionnaire, cleanupService, monolithSql } from '../helpers/prescreening-stack-helper';
import { loginAsEmulatorWorker } from '../helpers/prescreening-worker-login';
import { acceptNotice } from './chat-117-stack';
import { flushOutbox } from '../helpers/prescreening-outbox-bridge';

import { entregarEventos, lines, passos } from '../helpers/regua-banco-helper';

// `API()` e `runSQL` leem o env na chamada: aponta para o monolito e o Postgres do p114.
process.env.E2E_BACKEND_URL ??= 'http://localhost:8091';
process.env.E2E_PG_CONTAINER ??= 'p114-postgres';

const QUESTIONS = [
  { text: '¿Tenés experiencia acompañando a adultos mayores?', expected: 'Tiene experiencia previa acompañando a adultos mayores' },
  { text: '¿Podés trabajar los fines de semana?', expected: 'Puede trabajar sábados y domingos' },
];

const workers: string[] = [];
const vacancies: string[] = [];

function newVacancy(title: string): string {
  const id = insertMinimalVacancy({ includeInPublicListing: true });
  monolithSql(`UPDATE job_postings SET title = '${title}' WHERE id = '${id}'`);
  seedQuestionnaire(id, QUESTIONS);
  vacancies.push(id);
  return id;
}

/** `id|fim` da R03 da vaga (fim = end_reason ou ABERTA). */
const r03Da = (workerId: string, jobId: string): Array<{ id: string; fim: string }> =>
  lines(
    `SELECT id || '|' || coalesce(end_reason, 'ABERTA') FROM regua_instances WHERE worker_id = '${workerId}' AND job_posting_id = '${jobId}' AND regua = 'R03_PRESCREENING'`,
  ).map((l) => {
    const [id, fim] = l.split('|');
    return { id, fim };
  });

const progress = (page: Page) => page.getByTestId('chat-progress');

test.describe('@prescreening régua do questionário para quando a prestadora desiste pela tela', () => {
  test.setTimeout(150_000);

  test.afterAll(() => {
    for (const w of workers) {
      monolithSql(`DELETE FROM messaging_outbox WHERE worker_id = '${w}'`);
      monolithSql(`DELETE FROM regua_steps WHERE instance_id IN (SELECT id FROM regua_instances WHERE worker_id = '${w}')`);
      monolithSql(`DELETE FROM regua_instances WHERE worker_id = '${w}'`);
      monolithSql(`DELETE FROM domain_events WHERE payload->>'workerId' = '${w}'`);
    }
    cleanupService(workers, vacancies);
    vacancies.forEach((v) => cleanupMinimalVacancy(v));
    workers.forEach((w) => cleanupEligibilityWorker(w));
  });

  test('Desistir da vaga A pelo aviso da vaga B encerra a R03 da A (STOPPED_BY_EVENT, nada agendado)', async ({ page, request }) => {
    const w = insertAptoWorker();
    workers.push(w.workerId);
    const a = newVacancy('CASO E2E REGUA A');
    const b = newVacancy('CASO E2E REGUA B');

    // Prestadora começa o questionário da A e responde a 1ª pergunta.
    await loginAsEmulatorWorker(page, w);
    await page.goto(`/vacantes/${a}/prescreening`);
    await acceptNotice(page);
    await page.getByTestId('chat-entry-start').click();
    await expect(progress(page)).toHaveText('Pregunta 1 de 2', { timeout: 30_000 });
    await page.getByTestId('chat-composer').getByRole('textbox').click();
    await page.keyboard.type('Sí, tengo experiencia previa');
    await page.getByTestId('chat-send').click();
    await expect(progress(page)).toHaveText('Pregunta 2 de 2', { timeout: 30_000 });

    // O INITIATED real vira candidatura no monolito, e a candidatura abre a R03 da A.
    expect(await flushOutbox(), 'ponte entregou o INITIATED').toBeGreaterThanOrEqual(1);
    expect(await entregarEventos(request, w.workerId, 'application.created'), 'candidatura da A virou evento').toBeGreaterThanOrEqual(1);
    const [r03] = r03Da(w.workerId, a);
    expect(r03?.fim, 'R03 da A aberta antes da desistência').toBe('ABERTA');
    expect(passos(r03.id).some((p) => p.endsWith(':SCHEDULED')), 'há lembrete agendado').toBe(true);

    // Abre a B, vê o aviso do processo aberto na A e DESISTE.
    await page.goto(`/vacantes/${b}/prescreening`);
    await expect(page.getByTestId('prescreening-in-progress')).toContainText('CASO E2E REGUA A', { timeout: 30_000 });
    await page.getByTestId('prescreening-withdraw').click();
    await expect(page).toHaveURL(new RegExp(`/vacantes/${b}/prescreening$`));
    await acceptNotice(page);
    await expect(page.getByTestId('chat-entry-start')).toBeVisible({ timeout: 30_000 });

    // A ponte entrega o WITHDRAWN real: a régua da A para.
    expect(await flushOutbox(), 'ponte entregou o WITHDRAWN').toBeGreaterThanOrEqual(1);
    await expect.poll(() => r03Da(w.workerId, a)[0]?.fim, { timeout: 15_000 }).toBe('STOPPED_BY_EVENT');
    const depois = passos(r03.id);
    expect(depois.filter((p) => p.endsWith(':SCHEDULED')), 'nenhum lembrete pendente').toEqual([]);
    expect(depois.some((p) => p.endsWith(':CANCELLED'))).toBe(true);

    expect(lines(`SELECT 1 FROM messaging_outbox WHERE worker_id = '${w.workerId}' AND status = 'sent'`), 'nada saiu para canal real').toEqual([]);
    await expect(page).toHaveScreenshot('regua-desistencia-b-entrada.png', { maxDiffPixelRatio: 0.02 });
  });
});
