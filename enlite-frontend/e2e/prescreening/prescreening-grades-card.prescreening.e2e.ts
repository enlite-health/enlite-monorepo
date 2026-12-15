/**
 * prescreening-grades-card.prescreening.e2e.ts — bloco "Notas por pregunta" do card do Kanban (spec 116, T311; CA-8, D-17).
 *
 * Pilha REAL de `scripts/prescreening-stack-up.sh` (job `prescreening` do CI): monolito + 2 Postgres + emulador de auth +
 * prescreening-service (processo no host, :8092). Login REAL do operador pelo emulador (`loginComoHumano`), zero `page.route`, zero
 * mock de dado: o card chama a rota do monolito, que le o recibo e repassa a leitura do servico (OIDC falso por preload da pilha).
 * Texto de pergunta e de resposta INVENTADO; a resposta semeada e um marcador que NUNCA pode aparecer na tela.
 * Tags: @up (servico no ar: 3 casos) e @down (servico parado: 502 UNAVAILABLE e a tela diz "no disponible").
 * No CI: os @up rodam no passo principal (`--grep-invert @down`); o @down roda num passo proprio DEPOIS de o job matar o servico
 * (`--grep @down`), para nao derrubar os outros arquivos da mesma pilha. Local: `--project=prescreening`, mesma divisao.
 */
import { test, expect, type Page } from '@playwright/test';
import { insertAptoWorker, insertMinimalVacancy, cleanupEligibilityWorker, cleanupMinimalVacancy } from '../helpers/eligibility-worker-helper';
import { serviceSql, monolithSql, seedQuestionnaire, cleanupService } from '../helpers/prescreening-stack-helper';
import { openKanban, BACKEND_URL } from '../helpers/talentumWebhookHelper';
import { loginComoHumano, idTokenHumano } from '../helpers/login-humano';
import { ensureDefaultCountries } from '../helpers/country-grant-e2e';

const OPERADOR = { email: 'operador.grades116@e2e.test', nome: 'Operador Grades 116' };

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
  qs.forEach(([qid, pos], i) => {
    const [[answerId]] = serviceSql(
      `INSERT INTO prescreening.answer (id, session_id, question_id, text, input_mode, answered_at, revision)
       VALUES (gen_random_uuid(), '${sessionId}', '${qid}', '${ANSWER_MARK}-${pos}', 'text', now(), 1) RETURNING id`,
    );
    if (graded) {
      const [cumple, nota, motivo] = GRADES[i];
      for (let sample = 1; sample <= Number(samples); sample++) {
        serviceSql(
          `INSERT INTO prescreening.grade (answer_id, sample, cumple, nota, motivo, engine_version_id, graded_at)
           VALUES ('${answerId}', ${sample}, '${cumple}', ${nota}, '${motivo}', '${engineId}', now())`,
        );
      }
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

/** Operador entra pela tela de login. O ABAC do monolito exige pais por GRUPO (claim sozinha da 403 COUNTRY_SCOPE_REQUIRED). */
async function loginOperador(page: Page): Promise<void> {
  await loginComoHumano(page, OPERADOR.email, OPERADOR.nome, 'AR');
  const [[uid]] = monolithSql(`SELECT firebase_uid FROM users WHERE email = '${OPERADOR.email}'`);
  ensureDefaultCountries(uid, 'admin', []);
}

/** Pede o operador ja logado (`loginOperador` no inicio do caso). */
async function abrirBloco(page: Page, c: { vacancyId: string; workerId: string }) {
  await openKanban(page, c.vacancyId);
  const card = cardDe(page, c.workerId);
  await expect(card).toHaveCount(1, { timeout: 20_000 });
  await card.getByTestId('grades-button').click();
  const bloco = card.getByTestId('grades-block');
  await expect(bloco).toBeVisible();
  await expect(card.getByTestId('grades-loading')).toHaveCount(0, { timeout: 15_000 });
  return { card, bloco };
}

/** Chamada direta a rota com o token REAL do operador (a conta nasce em `loginOperador`, chamado antes). */
async function api(workerId: string, vacancyId: string) {
  const token = await idTokenHumano(OPERADOR.email);
  return fetch(`${BACKEND_URL}/api/admin/vacancies/${vacancyId}/workers/${workerId}/prescreening-grades`, {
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

test.describe('notas por pergunta no card (CA-8)', () => {
  test('@up feliz: nota, cumple, motivo, media e corte; nenhum texto de resposta', async ({ page }) => {
    await loginOperador(page);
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
    await loginOperador(page);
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
    await loginOperador(page);
    const c = novaCandidatura('talentum');
    expect((await (await api(c.workerId, c.vacancyId)).json()).source).toBe('NONE');
    const { bloco } = await abrirBloco(page, c);
    await expect(bloco.getByTestId('grades-none')).toHaveText('sin notas por pregunta');
    await expect(bloco).toHaveScreenshot('grades-talentum.png');
  });

  // Roda DEPOIS de parar o servico (no CI: passo proprio, apos `pkill` do servico): recibo ANALYZED existe e o servico nao responde.
  test('@down servico parado: API 502 UNAVAILABLE e a tela diz "no disponible", nunca "sin notas"', async ({ page }) => {
    await loginOperador(page);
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
