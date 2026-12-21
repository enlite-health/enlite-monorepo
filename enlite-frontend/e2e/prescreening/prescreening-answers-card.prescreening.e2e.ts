/**
 * prescreening-answers-card.prescreening.e2e.ts — modal "Ver respuestas" do card do Kanban.
 *
 * Pilha REAL de `scripts/prescreening-stack-up.sh` (job `prescreening` do CI): monolito + 2 Postgres + emulador de auth +
 * prescreening-service. Login REAL do operador pelo emulador, zero `page.route`, zero mock de dado: o card chama a rota do
 * monolito, que le o recibo e repassa a leitura do servico. Texto de pergunta e de resposta INVENTADO.
 * Tags: @up (servico no ar) e @down (servico parado: 502). O CI roda o @down num passo proprio, depois de matar o servico.
 */
import { test, expect, type Page } from '@playwright/test';
import { insertAptoWorker, insertMinimalVacancy, cleanupEligibilityWorker, cleanupMinimalVacancy } from '../helpers/eligibility-worker-helper';
import { serviceSql, monolithSql, seedQuestionnaire, cleanupService } from '../helpers/prescreening-stack-helper';
import { openKanban, BACKEND_URL } from '../helpers/talentumWebhookHelper';
import { loginOperadorAbac, idTokenHumano } from '../helpers/login-humano';

const OPERADOR = { email: 'operador.respuestas@e2e.test', nome: 'Operador Respuestas' };

const ANSWER_MARK = 'RESPUESTA-INVENTADA';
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
  // O motor grava k amostras por resposta (engine_version.samples; R1c = 3) e a leitura exige as k: com 1 so, a pergunta sai
  // ENGINE_FAILURE ("falla del motor"). Semeia as k amostras iguais, como o motor gravaria uma nota unanime.
  const [[engineId, samples]] = serviceSql(`SELECT id, samples FROM prescreening.engine_version ORDER BY active_from DESC LIMIT 1`);
  const state = graded ? 'COMPLETED' : 'IN_PROGRESS';
  const done = graded ? `now()` : 'NULL';
  const [[sessionId]] = serviceSql(
    `INSERT INTO prescreening.session (id, worker_id, uid, questionnaire_version_id, state, started_at, expires_at, completed_at)
     VALUES (gen_random_uuid(), '${workerId}', 'uid-e2e116', '${versionId}', '${state}', now(), now() + interval '1 day', ${done}) RETURNING id`,
  );
  const qs = serviceSql(`SELECT id, position FROM prescreening.question WHERE questionnaire_version_id = '${versionId}' ORDER BY position`);
  // Em curso: so a 1a respondida, para a tela mostrar onde a pessoa parou.
  (graded ? qs : qs.slice(0, 1)).forEach(([qid, pos], i) => {
    const [[answerId]] = serviceSql(
      `INSERT INTO prescreening.answer (id, session_id, question_id, text, input_mode, answered_at, revision)
       VALUES (gen_random_uuid(), '${sessionId}', '${qid}', '${ANSWER_MARK}-${pos}', 'text', now(), 1) RETURNING id`,
    );
    // O servico so devolve o texto pelo turno que o carrega, como o chat grava.
    serviceSql(
      `INSERT INTO prescreening.turn (id, session_id, seq, intent, question_id, target_question_id, answer_id, occurred_at)
       VALUES (gen_random_uuid(), '${sessionId}', ${i + 1}, 'ANSWER', '${qid}', NULL, '${answerId}', now())`,
    );
    const [cumple, nota, motivo] = GRADES[i];
    for (let sample = 1; sample <= Number(samples); sample++) {
      serviceSql(
        `INSERT INTO prescreening.grade (answer_id, sample, cumple, nota, motivo, engine_version_id, graded_at)
         VALUES ('${answerId}', ${sample}, '${cumple}', ${nota}, '${motivo}', '${engineId}', now())`,
      );
    }
  });
  if (graded) {
    serviceSql(
      `INSERT INTO prescreening.verdict (session_id, label, score, rule_fired, engine_version_id, decided_at)
       VALUES ('${sessionId}', 'NOT_QUALIFIED', 6.0, 'BELOW_CUTOFF', '${engineId}', '2026-12-01T12:00:00Z')`,
    );
  }
  return sessionId;
}

/** Recibo do monolito (so ids e enums): ANALYZED do motor, ou IN_PROGRESS (quem ainda nao terminou). */
function semearRecibo(c: Cenario, type: 'ANALYZED' | 'IN_PROGRESS'): void {
  monolithSql(
    `INSERT INTO prescreening_event_receipt (event_id, session_id, worker_id, job_posting_id, event_type, verdict, score, source, occurred_at, card_outcome)
     VALUES (gen_random_uuid(), '${c.sessionId}', '${c.workerId}', '${c.vacancyId}', '${type}', ${type === 'ANALYZED' ? `'QUALIFIED', 6.0` : 'NULL, NULL'}, 'engine', now(), 'CARD_SAME_STAGE')`,
  );
}

function cardDe(page: Page, workerId: string) {
  return page.locator('[data-testid^="kanban-card-"][data-stage]').filter({ has: page.locator(`a[href="/admin/workers/${workerId}"]`) });
}

/** Operador real no Acesso Master: um dos grupos que a migration 624 autoriza a ler as respostas. */
async function loginComPermissao(page: Page) {
  await loginOperadorAbac(page, OPERADOR);
  monolithSql(
    `INSERT INTO iam.user_groups (user_id, group_id, tenant_id)
     SELECT u.firebase_uid, g.id, g.tenant_id FROM users u, iam.permission_groups g
      WHERE u.email = '${OPERADOR.email}' AND g.id = 'a0000000-0000-0000-0000-000000000001' ON CONFLICT DO NOTHING`,
  );
  // O login ja carregou o contrato sem o grupo, e o monolito o guarda em cache (30 s por padrao).
  const token = await idTokenHumano(OPERADOR.email);
  await expect.poll(async () => (await fetch(`${BACKEND_URL}/v1/me/authz`, { headers: { Authorization: `Bearer ${token}` } })).text(), { timeout: 45_000 })
    .toContain('prescreening_answers:read');
}

/** Pede o operador ja logado (`loginComPermissao` no inicio do caso). */
async function abrirModal(page: Page, c: { vacancyId: string; workerId: string }) {
  await openKanban(page, c.vacancyId);
  const card = cardDe(page, c.workerId);
  await expect(card).toHaveCount(1, { timeout: 20_000 });
  await card.getByTestId('answers-button').click();
  const modal = page.getByTestId('answers-modal'); // `dialog` por papel pegaria tambem o painel de notificacoes
  await expect(modal).toBeVisible();
  await expect(modal.getByTestId('answers-loading')).toHaveCount(0, { timeout: 15_000 });
  return { card, modal };
}

/** Chamada direta a rota com o token REAL do operador (a conta nasce em `loginOperadorAbac`, chamado antes). */
async function api(workerId: string, vacancyId: string) {
  const token = await idTokenHumano(OPERADOR.email);
  return fetch(`${BACKEND_URL}/api/admin/vacancies/${vacancyId}/workers/${workerId}/prescreening-answers`, {
    headers: { Authorization: `Bearer ${token}` },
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

test.describe('respostas da pre-selecao no card', () => {
  test.describe.configure({ timeout: 90_000 });

  test('@up terminou: pergunta, resposta e conclusao; o que precisa de revisao ja vem aberto', async ({ page }) => {
    await loginComPermissao(page);
    const base = novaCandidatura('self');
    const c = { ...base, sessionId: semearSessao(base.vacancyId, base.workerId, true) };
    semearRecibo(c, 'ANALYZED');

    const { card, modal } = await abrirModal(page, c);
    await expect(modal.getByTestId('answers-summary')).toHaveText('No pasó la preselección');
    const [cumple, duda, noCumple] = [1, 2, 3].map((n) => modal.getByTestId(`answers-q-${n}`));
    await expect(cumple.getByTestId('answers-text')).toBeHidden();
    await expect(duda.getByTestId('answers-text')).toHaveText(`${ANSWER_MARK}-2`);
    await expect(duda.getByTestId('answers-conclusion')).toHaveText('Con dudas: responde solo una parte');
    await expect(noCumple.getByTestId('answers-text')).toHaveText(`${ANSWER_MARK}-3`);
    await expect(noCumple.getByTestId('answers-conclusion')).toHaveText('No cumple: dice algo distinto de lo que se pide');
    await cumple.getByText(QUESTIONS[0].text).click();
    await expect(cumple.getByTestId('answers-text')).toHaveText(`${ANSWER_MARK}-1`);

    // O acesso fica na trilha (gravada depois da resposta). Aqui sao 2 linhas: o StrictMode do vite dev monta duas vezes;
    // o "1 busca por abertura" do build de producao e provado em KanbanCardAnswers.test.tsx.
    await expect.poll(() => monolithSql(
      `SELECT count(*) FROM resource_access_log WHERE resource_id = '${c.workerId}' AND action = 'read_prescreening_answers'`,
    )[0][0]).not.toBe('0');

    await page.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);
    await expect(card.getByTestId('answers-button')).toBeFocused();
  });

  test('@up nao terminou (sem recibo ANALYZED): mostra em que pergunta parou', async ({ page }) => {
    await loginComPermissao(page);
    const base = novaCandidatura('self');
    const c = { ...base, sessionId: semearSessao(base.vacancyId, base.workerId, false) };
    semearRecibo(c, 'IN_PROGRESS');

    const { modal } = await abrirModal(page, c);
    await expect(modal.getByTestId('answers-summary')).toHaveText('Se quedó en la pregunta 2 de 3');
    await expect(modal.getByTestId('answers-q-2')).toContainText('Todavía no respondió');
    await expect(modal.getByTestId('answers-q-3')).toHaveCount(0);
  });

  test('@up candidatura sem sessao do servico: diz que nao comecou', async ({ page }) => {
    await loginComPermissao(page);
    const { modal } = await abrirModal(page, novaCandidatura('talentum'));
    await expect(modal.getByTestId('answers-none')).toHaveText('Todavía no empezó la preselección.');
  });

  // Roda DEPOIS de parar o servico (no CI: passo proprio): o recibo existe e o servico nao responde.
  test('@down servico parado: API 502 e a tela oferece reintentar, nunca "no empezo"', async ({ page }) => {
    await loginComPermissao(page);
    const c = { ...novaCandidatura('self'), sessionId: '00000000-0000-4000-8000-000000000116' };
    semearRecibo(c, 'ANALYZED');

    expect((await api(c.workerId, c.vacancyId)).status).toBe(502);
    const { modal } = await abrirModal(page, c);
    await expect(modal.getByTestId('answers-unavailable')).toContainText('No pudimos cargar las respuestas');
    await expect(modal.getByTestId('answers-none')).toHaveCount(0);
  });
});
