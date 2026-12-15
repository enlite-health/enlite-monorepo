/**
 * prescreening-stack-helper.ts — dados e oraculos do e2e do pre-screening (spec 114, T033).
 *
 * Dois bancos reais, sem mock de dado:
 *  - do SERVICO (`PRESCREENING_DB_URL`, papel admin): carga das perguntas e leitores de oraculo (o banco, nao a tela);
 *  - do MONOLITO (container `E2E_PG_CONTAINER`, `docker exec psql`, como `eligibility-worker-helper.ts`).
 * Todo texto aqui e inventado. Nenhum valor de resposta e impresso nem logado.
 */
import { execFileSync, execSync } from 'child_process';

const SERVICE_DB = process.env.PRESCREENING_DB_URL ?? '';
const MONO_CONTAINER = process.env.E2E_PG_CONTAINER || 'p114-postgres';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const assertUuid = (v: string): string => {
  if (!UUID.test(v)) throw new Error('id invalido');
  return v;
};
const lit = (v: string): string => `'${v.replace(/'/g, "''")}'`;

/** SQL no banco do servico; devolve as linhas ja separadas por `|`. Erro de banco nao ecoa DETALHE (so a 1a linha). */
export function serviceSql(sql: string): string[][] {
  if (!SERVICE_DB) throw new Error('PRESCREENING_DB_URL ausente');
  try {
    const out = execFileSync('psql', [SERVICE_DB, '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse', '-At', '-F', '|', '-c', sql], {
      stdio: 'pipe',
    }).toString();
    return out.split('\n').filter((l) => l !== '').map((l) => l.split('|'));
  } catch (err) {
    const e = err as { stderr?: Buffer };
    throw new Error(`service DB error: ${(e.stderr?.toString() ?? '').split('\n')[0]}`);
  }
}

/** SQL no banco do monolito (docker exec). */
export function monolithSql(sql: string): string[][] {
  const escaped = sql.replace(/'/g, "'\\''");
  try {
    const out = execSync(
      `docker exec ${MONO_CONTAINER} psql -U enlite_admin -d enlite_e2e -v VERBOSITY=terse -At -F '|' -c '${escaped}'`,
      { stdio: 'pipe' },
    ).toString();
    return out.split('\n').filter((l) => l !== '').map((l) => l.split('|'));
  } catch (err) {
    const e = err as { stderr?: Buffer };
    throw new Error(`monolith DB error: ${(e.stderr?.toString() ?? '').split('\n')[0]}`);
  }
}

export interface SeedQuestion {
  text: string;
  expected: string;
  weight?: number;
  required?: boolean;
}

/** Carga da copia das perguntas por SQL (a rota `/internal` do servico exige OIDC do Google: impossivel local). */
export function seedQuestionnaire(jobPostingId: string, questions: SeedQuestion[]): string {
  assertUuid(jobPostingId);
  const [[versionId]] = serviceSql(
    `INSERT INTO prescreening.questionnaire_version (id, job_posting_id, version, published_at)
     VALUES (gen_random_uuid(), '${jobPostingId}', 1, now()) RETURNING id`,
  );
  questions.forEach((q, i) => {
    serviceSql(
      `INSERT INTO prescreening.question
         (id, questionnaire_version_id, position, text, expected_response, weight, required, analyzed, early_stoppage, response_types)
       VALUES (gen_random_uuid(), '${versionId}', ${i + 1}, ${lit(q.text)}, ${lit(q.expected)}, ${q.weight ?? 5},
               ${q.required ?? false}, true, false, '{text}')`,
    );
  });
  // O motor precisa de uma versao ativa; a linha so entra se a tabela estiver vazia (o dado do servico e do servico).
  serviceSql(
    `INSERT INTO prescreening.engine_version (id, model, prompt_sha, rule, cutoff, active_from)
     SELECT gen_random_uuid(), 'stub-e2e', 'e2e', 'R1', 4, now() - interval '1 day'
     WHERE (SELECT count(*) FROM prescreening.engine_version) = 0`,
  );
  return versionId;
}

export interface SessionRow {
  id: string;
  jobPostingId: string;
  state: string;
  cancelReason: string;
  cancelledAt: string;
}

/** As sessoes do prestador (todas as vagas), da mais antiga a mais nova. */
export function sessionRows(workerId: string): SessionRow[] {
  return serviceSql(
    `SELECT s.id, q.job_posting_id, s.state, coalesce(s.cancel_reason, ''), coalesce(s.cancelled_at::text, '')
       FROM prescreening.session s JOIN prescreening.questionnaire_version q ON q.id = s.questionnaire_version_id
      WHERE s.worker_id = '${assertUuid(workerId)}' ORDER BY s.started_at, s.id`,
  ).map(([id, jobPostingId, state, cancelReason, cancelledAt]) => ({ id, jobPostingId, state, cancelReason, cancelledAt }));
}

/** Aceite do aviso gravado na sessao (T615): versao e se ha instante. Sem texto, so metadado. */
export function noticeOf(sessionId: string): { version: string; accepted: boolean } {
  const [version, accepted] = serviceSql(
    `SELECT coalesce(notice_version, ''), (notice_accepted_at IS NOT NULL)::text FROM prescreening.session WHERE id = '${assertUuid(sessionId)}'`,
  )[0];
  return { version, accepted: accepted === 'true' };
}

export function answerCount(sessionId: string): number {
  return Number(serviceSql(`SELECT count(*) FROM prescreening.answer WHERE session_id = '${assertUuid(sessionId)}'`)[0][0]);
}

export interface TurnRow {
  seq: number;
  intent: string;
  questionId: string;
}

/** Turnos da sessao por `seq` (so metadado: a tabela nao tem coluna de texto, DF-38). */
export function turnRows(sessionId: string): TurnRow[] {
  return serviceSql(
    `SELECT seq, intent, question_id FROM prescreening.turn WHERE session_id = '${assertUuid(sessionId)}' ORDER BY seq`,
  ).map(([seq, intent, questionId]) => ({ seq: Number(seq), intent, questionId }));
}

export interface AnswerRow {
  questionId: string;
  revision: number;
}

/** Respostas da sessao (todas as revisoes) por posicao da pergunta e revisao; nunca o texto. */
export function answerRows(sessionId: string): AnswerRow[] {
  return serviceSql(
    `SELECT a.question_id, a.revision FROM prescreening.answer a JOIN prescreening.question q ON q.id = a.question_id
      WHERE a.session_id = '${assertUuid(sessionId)}' ORDER BY q.position, a.revision`,
  ).map(([questionId, revision]) => ({ questionId, revision: Number(revision) }));
}

/**
 * Quantas linhas do schema `prescreening` contem o sentinela (CA-53 pela borda): a linha INTEIRA vira texto, em TODAS as
 * tabelas; onde ha `session_id`, so as da sessao. Conta, nunca devolve a linha.
 */
export function countText(sessionId: string, sentinel: string): number {
  const like = lit(`%${sentinel.replace(/[%_\\]/g, '')}%`);
  const tables = serviceSql(
    `SELECT t.table_name, EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = 'prescreening'
        AND c.table_name = t.table_name AND c.column_name = 'session_id')
       FROM information_schema.tables t WHERE t.table_schema = 'prescreening' AND t.table_type = 'BASE TABLE'`,
  );
  expectTables(tables.length);
  return tables.reduce((sum, [name, hasSession]) => {
    const scope = hasSession === 't' ? ` AND x.session_id = '${assertUuid(sessionId)}'` : '';
    return sum + Number(serviceSql(`SELECT count(*) FROM prescreening."${name}" x WHERE x::text LIKE ${like}${scope}`)[0][0]);
  }, 0);
}

// Contagem zero e falha, nunca sucesso (o `0` tambem significa "nao olhei"): o schema tem 9 tabelas de dado.
function expectTables(n: number): void {
  if (n < 9) throw new Error(`countText viu ${n} tabelas, esperava >= 9`);
}

export function gradeCount(sessionId: string): number {
  return Number(
    serviceSql(
      `SELECT count(*) FROM prescreening.grade g JOIN prescreening.answer a ON a.id = g.answer_id WHERE a.session_id = '${assertUuid(sessionId)}'`,
    )[0][0],
  );
}

/** Rotulo do veredito da sessao, ou null se ainda nao saiu. */
export function verdictOf(sessionId: string): string | null {
  const rows = serviceSql(`SELECT label FROM prescreening.verdict WHERE session_id = '${assertUuid(sessionId)}'`);
  return rows.length === 0 ? null : rows[0][0];
}

export function outboxTypes(sessionId: string): string[] {
  return serviceSql(
    `SELECT type FROM prescreening.outbox_event WHERE session_id = '${assertUuid(sessionId)}' ORDER BY created_at, id`,
  ).map((r) => r[0]);
}

/** O encuadre do prestador na vaga, no banco do MONOLITO (o card que a desistencia recusa). */
export function encuadreOf(workerId: string, jobPostingId: string): { resultado: string; reason: string }[] {
  return monolithSql(
    `SELECT coalesce(resultado, ''), coalesce(rejection_reason_category, '') FROM encuadres
      WHERE worker_id = '${assertUuid(workerId)}' AND job_posting_id = '${assertUuid(jobPostingId)}'`,
  ).map(([resultado, reason]) => ({ resultado, reason }));
}

/** Pausa a vaga no MONOLITO: `ON_HOLD` tira a vaga do feed (decisao real do dono, `readVacancyApplicability`). */
export function pauseVacancy(jobPostingId: string): void {
  monolithSql(`UPDATE job_postings SET status = 'ON_HOLD' WHERE id = '${assertUuid(jobPostingId)}'`);
}

/** Apaga as linhas de teste do servico pelos ids semeados (o papel admin e dono do schema). */
export function cleanupService(workerIds: string[], jobPostingIds: string[]): void {
  const w = workerIds.map((id) => `'${assertUuid(id)}'`).join(',') || 'NULL';
  const j = jobPostingIds.map((id) => `'${assertUuid(id)}'`).join(',') || 'NULL';
  const sess = `SELECT s.id FROM prescreening.session s JOIN prescreening.questionnaire_version q ON q.id = s.questionnaire_version_id
                 WHERE s.worker_id IN (${w}) OR q.job_posting_id IN (${j})`;
  serviceSql(`DELETE FROM prescreening.turn WHERE session_id IN (${sess})`);
  serviceSql(`DELETE FROM prescreening.outbox_event WHERE session_id IN (${sess})`);
  serviceSql(`DELETE FROM prescreening.verdict WHERE session_id IN (${sess})`);
  serviceSql(`DELETE FROM prescreening.grade WHERE answer_id IN (SELECT id FROM prescreening.answer WHERE session_id IN (${sess}))`);
  serviceSql(`DELETE FROM prescreening.answer WHERE session_id IN (${sess})`);
  serviceSql(`DELETE FROM prescreening.session WHERE id IN (${sess})`);
  serviceSql(
    `DELETE FROM prescreening.question WHERE questionnaire_version_id IN (SELECT id FROM prescreening.questionnaire_version WHERE job_posting_id IN (${j}))`,
  );
  serviceSql(`DELETE FROM prescreening.questionnaire_version WHERE job_posting_id IN (${j})`);
}
