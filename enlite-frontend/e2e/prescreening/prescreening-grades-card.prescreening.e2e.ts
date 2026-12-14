/**
 * prescreening-grades-card.prescreening.e2e.ts — bloco "Notas por pregunta" do card do Kanban (spec 116, T311; CA-8, D-17).
 *
 * Stack REAL isolado (projeto docker e2e116): monolito (API 8095 + Postgres 5451, auth mock) + prescreening-service (processo no
 * host 8096, Postgres 5452) + Vite 5176. Zero mock de dado: o card chama a rota do monolito, que le o recibo e repassa a leitura
 * do servico. Unico ator falso: a identidade OIDC do Google no servico (nao existe no host), por preload fora do repositorio.
 * Texto de pergunta e de resposta INVENTADO; a resposta semeada e um marcador que NUNCA pode aparecer na tela.
 * Tags: @up (servico no ar: 3 casos) e @down (servico parado: 502 UNAVAILABLE e a tela diz "no disponible").
 * Roda SO local (o CI nao tem o servico): `--project=prescreening`.
 */
import { test, expect, type Page } from '@playwright/test';
import { insertAptoWorker, insertMinimalVacancy, cleanupEligibilityWorker, cleanupMinimalVacancy } from '../helpers/eligibility-worker-helper';
import { serviceSql, monolithSql, seedQuestionnaire, cleanupService } from '../helpers/prescreening-stack-helper';
import { loginAsKanbanAdmin, openKanban, BACKEND_URL, MOCK_TOKEN } from '../helpers/talentumWebhookHelper';

const ANSWER_MARK = 'MARCADOR-RESPOSTA-116';
const QUESTIONS = [
  { text: 'Pergunta inventada A', expected: 'esperado A', required: true },
  { text: 'Pergunta inventada B', expected: 'esperado B' },
  { text: 'Pergunta inventada C', expected: 'esperado C' },
];
const GRADES: [string, number, string][] = [['si', 9, 'cumple'], ['no_se', 6, 'parcial'], ['no', 3, 'contradice']];

const vacancies: string[] = [];
const workers: string[] = [];

interface Cenario { vacancyId: string; workerId: string; sessionId: string }

function novaCandidatura(source: 'talentum' | 'self'): { vacancyId: string; workerId: string } {
  const vacancyId = insertMinimalVacancy();
  vacancies.push(vacancyId);
  const w = insertAptoWorker({ firstName: 'Marisol', lastName: 'Teste' });
  workers.push(w.workerId);
  monolithSql(
    `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) ` +
      `VALUES ('${w.workerId}', '${vacancyId}', 'COMPLETED', '${source}')`,
  );
  return { vacancyId, workerId: w.workerId };
}

/** Sessao do servico com respostas; `graded` liga notas + veredito. Devolve o id da sessao. */
function semearSessao(vacancyId: string, workerId: string, graded: boolean): string {
  const versionId = seedQuestionnaire(vacancyId, QUESTIONS);
  const [[engineId]] = serviceSql(`SELECT id FROM prescreening.engine_version ORDER BY active_from DESC LIMIT 1`);
  const state = graded ? 'COMPLETED' : 'IN_PROGRESS';
  const done = graded ? `now()` : 'NULL';
  const [[sessionId]] = serviceSql(
    `INSERT INTO prescreening.session (id, worker_id, uid, questionnaire_version_id, state, started_at, expires_at, completed_at)
     VALUES (gen_random_uuid(), '${workerId}', 'uid-e2e116', '${versionId}', '${state}', now(), now() + interval '1 day', ${done}) RETURNING id`,
  );
  const qs = serviceSql(`SELECT id, position FROM prescreening.question WHERE questionnaire_version_id = '${versionId}' ORDER BY position`);
  qs.forEach(([qid, pos], i) => {
    const [[answerId]] = serviceSql(
      `INSERT INTO prescreening.answer (id, session_id, question_id, text, input_mode, answered_at, revision)
       VALUES (gen_random_uuid(), '${sessionId}', '${qid}', '${ANSWER_MARK}-${pos}', 'text', now(), 1) RETURNING id`,
    );
    if (graded) {
      const [cumple, nota, motivo] = GRADES[i];
      serviceSql(
        `INSERT INTO prescreening.grade (answer_id, cumple, nota, motivo, engine_version_id, graded_at)
         VALUES ('${answerId}', '${cumple}', ${nota}, '${motivo}', '${engineId}', now())`,
      );
    }
  });
  if (graded) {
    serviceSql(
      `INSERT INTO prescreening.verdict (session_id, label, score, rule_fired, engine_version_id, decided_at)
       VALUES ('${sessionId}', 'QUALIFIED', 6.0, 'ABOVE_CUTOFF', '${engineId}', '2026-12-01T12:00:00Z')`,
    );
  }
  return sessionId;
}

/** Recibo do monolito (so ids e enums): ANALYZED do motor, ou IN_PROGRESS (sem recibo ANALYZED = NONE). */
function semearRecibo(c: Cenario, type: 'ANALYZED' | 'IN_PROGRESS'): void {
  monolithSql(
    `INSERT INTO prescreening_event_receipt (event_id, session_id, worker_id, job_posting_id, event_type, verdict, score, source, occurred_at, card_outcome)
     VALUES (gen_random_uuid(), '${c.sessionId}', '${c.workerId}', '${c.vacancyId}', '${type}', ${type === 'ANALYZED' ? `'QUALIFIED', 6.0` : 'NULL, NULL'}, 'engine', now(), 'CARD_SAME_STAGE')`,
  );
}

function cardDe(page: Page, workerId: string) {
  return page.locator('[data-testid^="kanban-card-"][data-stage]').filter({ has: page.locator(`a[href="/admin/workers/${workerId}"]`) });
}

async function abrirBloco(page: Page, c: { vacancyId: string; workerId: string }) {
  await loginAsKanbanAdmin(page);
  await openKanban(page, c.vacancyId);
  const card = cardDe(page, c.workerId);
  await expect(card).toHaveCount(1, { timeout: 20_000 });
  await card.getByTestId('grades-button').click();
  const bloco = card.getByTestId('grades-block');
  await expect(bloco).toBeVisible();
  await expect(card.getByTestId('grades-loading')).toHaveCount(0, { timeout: 15_000 });
  return { card, bloco };
}

async function api(workerId: string, vacancyId: string) {
  return fetch(`${BACKEND_URL}/api/admin/vacancies/${vacancyId}/workers/${workerId}/prescreening-grades`, {
    headers: { Authorization: `Bearer ${MOCK_TOKEN}` },
  });
}

test.afterAll(() => {
  cleanupService(workers, vacancies);
  for (const v of vacancies) {
    monolithSql(`DELETE FROM prescreening_event_receipt WHERE job_posting_id = '${v}'`);
    monolithSql(`DELETE FROM worker_job_applications WHERE job_posting_id = '${v}'`);
  }
  workers.forEach(cleanupEligibilityWorker);
  vacancies.forEach(cleanupMinimalVacancy);
});

test.describe('notas por pergunta no card (CA-8)', () => {
  test('@up feliz: nota, cumple, motivo, media e corte; nenhum texto de resposta', async ({ page }) => {
    const base = novaCandidatura('self');
    const c = { ...base, sessionId: semearSessao(base.vacancyId, base.workerId, true) };
    semearRecibo(c, 'ANALYZED');

    const res = await api(c.workerId, c.vacancyId);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.source).toBe('SERVICE');
    expect(JSON.stringify(body)).not.toContain(ANSWER_MARK);

    const { bloco } = await abrirBloco(page, c);
    await expect(bloco.getByTestId('grades-average')).toContainText('Promedio del pre-screening (0-10)');
    await expect(bloco.getByTestId('grades-average')).toContainText('6');
    await expect(bloco.getByTestId('grades-q-1')).toContainText('Nota 9');
    await expect(bloco.getByTestId('grades-q-1')).toContainText('cumple');
    await expect(bloco.getByTestId('grades-q-3')).toContainText('contradice');
    await expect(bloco).toContainText('Corte');
    await expect(bloco).toContainText('Regla');
    await expect(page.locator('body')).not.toContainText(ANSWER_MARK);
    await expect(bloco).toHaveScreenshot('grades-feliz.png');
  });

  test('@up sessao sem veredito (em curso, sem recibo ANALYZED): NONE "sin notas por pregunta"', async ({ page }) => {
    const base = novaCandidatura('self');
    const c = { ...base, sessionId: semearSessao(base.vacancyId, base.workerId, false) };
    semearRecibo(c, 'IN_PROGRESS');

    expect((await (await api(c.workerId, c.vacancyId)).json()).source).toBe('NONE');
    const { bloco } = await abrirBloco(page, c);
    await expect(bloco.getByTestId('grades-none')).toHaveText('sin notas por pregunta');
    await expect(page.locator('body')).not.toContainText(ANSWER_MARK);
    await expect(bloco).toHaveScreenshot('grades-sem-veredito.png');
  });

  test('@up candidatura da Talentum (sem sessao do servico): NONE', async ({ page }) => {
    const c = novaCandidatura('talentum');
    expect((await (await api(c.workerId, c.vacancyId)).json()).source).toBe('NONE');
    const { bloco } = await abrirBloco(page, c);
    await expect(bloco.getByTestId('grades-none')).toHaveText('sin notas por pregunta');
    await expect(bloco).toHaveScreenshot('grades-talentum.png');
  });

  // Roda DEPOIS de parar o servico (ver `E2E116_CASE_DOWN`): recibo ANALYZED existe e o servico nao responde.
  test('@down servico parado: API 502 UNAVAILABLE e a tela diz "no disponible", nunca "sin notas"', async ({ page }) => {
    const base = novaCandidatura('self');
    const sessionId = process.env.E2E116_SESSION_ID ?? '00000000-0000-4000-8000-000000000116';
    const c = { ...base, sessionId };
    semearRecibo(c, 'ANALYZED');

    const res = await api(c.workerId, c.vacancyId);
    expect(res.status).toBe(502);
    expect((await res.json()).source).toBe('UNAVAILABLE');
    const { bloco } = await abrirBloco(page, c);
    await expect(bloco.getByTestId('grades-unavailable')).toHaveText('no disponible');
    await expect(bloco.getByTestId('grades-none')).toHaveCount(0);
    await expect(bloco).toHaveScreenshot('grades-indisponivel.png');
  });
});
