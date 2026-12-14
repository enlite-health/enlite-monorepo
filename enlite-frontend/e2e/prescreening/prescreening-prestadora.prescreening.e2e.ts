/**
 * prescreening-prestadora.prescreening.e2e.ts — jornada da prestadora no pre-screening (spec 114, T033; CA-11, CA-24, CA-29).
 *
 * Stack REAL isolado (projeto docker p114): front (Vite 5174) + monolito (API 8091 + Postgres 5441, auth pelo emulador do
 * Firebase 9391) + prescreening-service (processo no host 8092, Postgres 5442) com o motor atras de um stub
 * (`prescreening-vertex-stub.cjs`). Zero `page.route`; login pela tela; resposta digitada com click + keyboard.type.
 * Desde a troca para o backoffice-bff, o front fala com o BFF (`VITE_PRESCREENING_BFF_URL`), nao com o servico:
 * o stack precisa do BFF entre os dois (cookie de sessao + token interno assinado por KMS) — sem ele a suite nao roda.
 * Oraculo = o banco (servico e monolito), nao a tela. Texto de pergunta/resposta e INVENTADO.
 * Roda SO local (o CI nao tem o servico): `--project=prescreening`.
 */
import { test, expect, type Page } from '@playwright/test';
import {
  insertAptoWorker, insertEligibilityWorker, insertMinimalVacancy, cleanupEligibilityWorker, cleanupMinimalVacancy,
  type InsertEligibilityWorkerResult,
} from '../helpers/eligibility-worker-helper';
import {
  seedQuestionnaire, sessionRows, answerCount, gradeCount, verdictOf, outboxTypes, encuadreOf, pauseVacancy,
  cleanupService, monolithSql,
} from '../helpers/prescreening-stack-helper';
import { loginAsEmulatorWorker } from '../helpers/prescreening-worker-login';
import { acceptNotice } from './chat-117-stack';
import { flushOutbox } from '../helpers/prescreening-outbox-bridge';

const QUESTIONS = [
  { text: '¿Tenés experiencia acompañando a adultos mayores?', expected: 'Tiene experiencia previa acompañando a adultos mayores' },
  { text: '¿Podés trabajar los fines de semana?', expected: 'Puede trabajar sábados y domingos' },
  { text: '¿Tenés movilidad propia para llegar al domicilio?', expected: 'Cuenta con movilidad propia' },
];
const SENTINEL = 'SENTINELA-RESPOSTA-7Q';
const OPEN_STATES = ['INITIATED', 'IN_PROGRESS'];

const workers: string[] = [];
const vacancies: string[] = [];

/** Vaga publicavel com titulo fixo (o screenshot nao pode depender de numero sorteado) e 3 perguntas no servico. */
function newVacancy(title: string): string {
  const id = insertMinimalVacancy({ includeInPublicListing: true });
  monolithSql(`UPDATE job_postings SET title = '${title}' WHERE id = '${id}'`);
  seedQuestionnaire(id, QUESTIONS);
  vacancies.push(id);
  return id;
}

function newWorker(): InsertEligibilityWorkerResult {
  const w = insertAptoWorker();
  workers.push(w.workerId);
  return w;
}

const urlOf = (jobId: string) => `/vacantes/${jobId}/prescreening`;
const progress = (page: Page) => page.getByTestId('chat-progress');

const composer = (page: Page) => page.getByTestId('chat-composer').getByRole('textbox');
/** A pergunta aparece como balao da Luz (depois do "Escribiendo…"). */
const questionBubble = (page: Page, text: string) => page.getByTestId('chat-bubble').filter({ hasText: text }).first();

/** Digita como pessoa (click + keyboard.type) e envia; espera o servico aceitar (a barra avanca ou a tela muda). */
async function answer(page: Page, text: string): Promise<void> {
  await composer(page).click();
  await page.keyboard.type(text);
  await expect(composer(page)).toHaveValue(text);
  await page.getByTestId('chat-send').click();
}

/** Tela de entrada -> `Comenzar` -> chat com a 1a pergunta. */
async function startChat(page: Page): Promise<void> {
  await page.getByTestId('chat-entry-start').click();
  await expect(progress(page)).toBeVisible({ timeout: 30_000 });
}

async function openQuestions(page: Page, jobId: string): Promise<void> {
  await page.goto(urlOf(jobId));
  await acceptNotice(page); // aviso com aceite (T615): sem o clique nenhuma pergunta aparece
  await expect(page.getByTestId('chat-entry-start')).toBeVisible({ timeout: 30_000 });
  await startChat(page);
}

async function sessionOf(workerId: string, jobId: string) {
  const s = sessionRows(workerId).filter((r) => r.jobPostingId === jobId);
  expect(s).toHaveLength(1);
  return s[0];
}

test.use({ video: 'on' });

test.describe('@prescreening prestadora responde o pre-screening pela tela', () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(120_000);

  test.afterAll(() => {
    cleanupService(workers, vacancies);
    vacancies.forEach((v) => cleanupMinimalVacancy(v));
    workers.forEach((w) => cleanupEligibilityWorker(w));
  });

  test('CA-11 feliz: a prestadora responde as 3 perguntas pela tela e vê a confirmação', async ({ page }) => {
    const w = newWorker();
    const job = newVacancy('CASO E2E FELIZ');
    await loginAsEmulatorWorker(page, w);
    await openQuestions(page, job);

    await expect(progress(page)).toHaveText('Pregunta 1 de 3');
    await expect(questionBubble(page, QUESTIONS[0].text)).toBeVisible();
    await answer(page, `${SENTINEL} sí, tengo experiencia`);
    await expect(progress(page)).toHaveText('Pregunta 2 de 3');
    await answer(page, 'Sí, puedo los fines de semana');
    await expect(progress(page)).toHaveText('Pregunta 3 de 3');
    await answer(page, 'Sí, tengo movilidad propia');
    // DF-41: ao concluir o chat continua na tela e o fecho e um balao da Luz (nao o aviso antigo `prescreening-completed`).
    await expect(page.getByTestId('chat-bubble').filter({ hasText: '¡Recibimos tus respuestas!' })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('prescreening-completed')).toHaveCount(0);
    await expect(page.getByTestId('chat-composer')).toHaveCount(0);

    // A prestadora nao ve nota nem veredito.
    await expect(page.getByTestId('prescreening-page')).not.toContainText(/calificad|rechazad|\d+\s*\/\s*10/i);

    const s = await sessionOf(w.workerId, job);
    expect(s.state).toBe('COMPLETED');
    expect(answerCount(s.id)).toBe(3);
    await expect.poll(() => gradeCount(s.id), { timeout: 30_000 }).toBe(3);
    await expect.poll(() => verdictOf(s.id), { timeout: 30_000 }).not.toBeNull();
    expect(verdictOf(s.id)).toBe('QUALIFIED');
    await expect(page).toHaveScreenshot('ca11-feliz-confirmacion.png', { maxDiffPixelRatio: 0.02 });
  });

  test('CA-11 alternativo 1: cadastro incompleto não vê pergunta', async ({ page }) => {
    const w = insertEligibilityWorker({ firstName: false });
    workers.push(w.workerId);
    const job = newVacancy('CASO E2E INCOMPLETO');
    await loginAsEmulatorWorker(page, w);
    await page.goto(urlOf(job));

    await expect(page.getByTestId('incomplete-modal-pending-list')).toContainText('Nombre', { timeout: 30_000 });
    await expect(page.getByTestId('chat-composer')).toHaveCount(0);
    expect(sessionRows(w.workerId)).toHaveLength(0);
    await expect(page).toHaveScreenshot('ca11-alt1-cadastro-incompleto.png', { maxDiffPixelRatio: 0.02 });
  });

  test('CA-11 alternativo 2: volta no meio e continua da primeira sem resposta', async ({ page }) => {
    const w = newWorker();
    const job = newVacancy('CASO E2E VOLTA');
    await loginAsEmulatorWorker(page, w);
    await openQuestions(page, job);
    await answer(page, 'Sí, tengo experiencia previa');
    await expect(progress(page)).toHaveText('Pregunta 2 de 3');
    const before = await sessionOf(w.workerId, job);

    await page.reload();
    await expect(progress(page)).toHaveText('Pregunta 2 de 3', { timeout: 30_000 });
    await expect(questionBubble(page, QUESTIONS[1].text)).toBeVisible();
    const after = await sessionOf(w.workerId, job);
    expect(after.id).toBe(before.id);
    expect(answerCount(after.id)).toBe(1);
    await expect(page).toHaveScreenshot('ca11-alt2-continua-pregunta-2.png', { maxDiffPixelRatio: 0.02 });
  });

  /** Ponto de partida do CA-24: processo aberto na vaga A (1 resposta); a prestadora abre a URL da vaga B. */
  async function openBWithAOpen(page: Page) {
    const w = newWorker();
    const a = newVacancy('CASO E2E A');
    const b = newVacancy('CASO E2E B');
    await loginAsEmulatorWorker(page, w);
    await openQuestions(page, a);
    await answer(page, 'Sí, tengo experiencia previa');
    await expect(progress(page)).toHaveText('Pregunta 2 de 3');
    await page.goto(urlOf(b));
    const notice = page.getByTestId('prescreening-in-progress');
    await expect(notice).toBeVisible({ timeout: 30_000 });
    await expect(notice).toContainText('CASO E2E A');
    await expect(page.getByTestId('prescreening-in-progress-progress')).toHaveText('1 de 3 preguntas respondidas');
    return { w, a, b };
  }

  test('CA-24 continuar: com processo aberto na vaga A, a vaga B mostra o aviso e Continuar volta à pergunta certa', async ({ page }) => {
    const { w, a } = await openBWithAOpen(page);
    await page.getByTestId('prescreening-continue').click();
    await expect(page).toHaveURL(new RegExp(`${urlOf(a)}$`));
    await expect(progress(page)).toHaveText('Pregunta 2 de 3', { timeout: 30_000 });
    const rows = sessionRows(w.workerId);
    expect(rows).toHaveLength(1);
    expect(OPEN_STATES).toContain(rows[0].state);
    expect(answerCount(rows[0].id)).toBe(1);
    await expect(page).toHaveScreenshot('ca24-continuar-pregunta-2.png', { maxDiffPixelRatio: 0.02 });
  });

  test('CA-24 desistir: Desistir recusa a A com o motivo e abre a B na 1ª pergunta', async ({ page }) => {
    const { w, a, b } = await openBWithAOpen(page);
    await page.getByTestId('prescreening-withdraw').click();
    await expect(page).toHaveURL(new RegExp(`${urlOf(b)}$`));
    await acceptNotice(page); // sessao nova da B = aviso novo (o aceite e por sessao)
    await startChat(page);
    await expect(progress(page)).toHaveText('Pregunta 1 de 3', { timeout: 30_000 });

    const rows = sessionRows(w.workerId);
    const sa = rows.find((r) => r.jobPostingId === a)!;
    const sb = rows.find((r) => r.jobPostingId === b)!;
    expect(sa.state).toBe('CANCELLED');
    expect(sa.cancelReason).toBe('WORKER_WITHDREW');
    expect(OPEN_STATES).toContain(sb.state);
    expect(rows.filter((r) => OPEN_STATES.includes(r.state))).toHaveLength(1);

    // A ponte entrega a outbox real ao monolito; o card da A vira recusa com o motivo.
    const delivered = await flushOutbox();
    console.log(`[ponte] eventos entregues: ${delivered}`);
    expect(delivered).toBeGreaterThanOrEqual(1);
    expect(outboxTypes(sa.id)).toContain('WITHDRAWN');
    expect(encuadreOf(w.workerId, a)).toEqual([{ resultado: 'RECHAZADO', reason: 'WORKER_WITHDREW' }]);
    await expect(page).toHaveScreenshot('ca24-desistir-pregunta-1.png', { maxDiffPixelRatio: 0.02 });
  });

  for (const c of [
    { lang: 'es' as const, caso: 'CA-29 vaga pausada no meio (es): a 2ª resposta recebe o aviso \'Esta vacante fue pausada\'', title: 'Esta vacante fue pausada', cta: 'Ver otras vacantes', shot: 'ca29-pausada-es.png' },
    { lang: 'pt-BR' as const, caso: 'CA-29 vaga pausada no meio (pt-BR): o mesmo aviso sai \'Esta vaga foi pausada\'', title: 'Esta vaga foi pausada', cta: 'Ver outras vagas', shot: 'ca29-pausada-pt-br.png' },
  ]) {
    test(c.caso, async ({ page }) => {
      const w = newWorker();
      const job = newVacancy(`CASO E2E PAUSA ${c.lang}`);
      await loginAsEmulatorWorker(page, w, { lang: c.lang });
      await openQuestions(page, job);
      await answer(page, 'Sí, tengo experiencia previa');
      await expect(progress(page)).toContainText('2');
      pauseVacancy(job);

      await answer(page, 'Sí, puedo los fines de semana');
      const paused = page.getByTestId('prescreening-paused');
      await expect(paused).toBeVisible({ timeout: 30_000 });
      await expect(paused).toContainText(c.title);
      await expect(page.getByTestId('prescreening-other-cta')).toHaveText(c.cta);

      const s = await sessionOf(w.workerId, job);
      expect(s.state).toBe('CANCELLED');
      expect(s.cancelReason).toBe('VACANCY_CLOSED');
      expect(s.cancelledAt).not.toBe('');
      expect(answerCount(s.id)).toBe(1);
      expect(outboxTypes(s.id)).not.toContain('WITHDRAWN');
      await expect(page).toHaveScreenshot(c.shot, { maxDiffPixelRatio: 0.02 });
    });
  }
});
