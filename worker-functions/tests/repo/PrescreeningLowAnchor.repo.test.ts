/**
 * PrescreeningLowAnchor.repo.test.ts — spec 116, fase 6, T605a: CA-13 (a)-(f) + GET/releitura com Postgres REAL.
 * Os dois escritores (PUT da tela e sync da Talentum) regravam a lista por DELETE+INSERT; a âncora (`low_anchor`) tem de
 * sobreviver pela chave (vaga, lower(btrim(question))), nunca pela posição. Fixtures INVENTADAS; nada toca a Talentum
 * (o sync é chamado só no passo que grava o banco; o PUT de vaga sem `talentum_project_id` não chama cliente algum).
 *
 *   docker run -d --name e2e116f6-pg -p 127.0.0.1:5476:5432 -e POSTGRES_USER=enlite_admin -e POSTGRES_PASSWORD=enlite_password -e POSTGRES_DB=enlite_e2e postgis/postgis:16-3.4
 *   DATABASE_URL=postgresql://enlite_admin:enlite_password@127.0.0.1:5476/enlite_e2e node scripts/run-migrations-docker.js
 *   DATABASE_URL=postgresql://enlite_admin:enlite_password@127.0.0.1:5476/enlite_e2e npx jest --config jest.config.repo.js PrescreeningLowAnchor --maxWorkers=2
 */
import { Pool } from 'pg';
import type { Request, Response } from 'express';
import { logger } from '@shared/logging';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@127.0.0.1:5476/enlite_e2e';
const mockHolder: { pool?: Pool } = {};
jest.mock('@shared/database/DatabaseConnection', () => ({
  DatabaseConnection: { getInstance: () => ({ getPool: () => mockHolder.pool }) },
}));

import { VacancyTalentumController } from '../../src/modules/matching/interfaces/controllers/VacancyTalentumController';
import { SyncTalentumVacanciesUseCase } from '../../src/modules/integration/application/SyncTalentumVacanciesUseCase';
import { loadLocalPrescreeningQuestions } from '../../src/modules/integration/application/prescreeningQuestionRows';

const Q1 = 'Pregunta inventada uno';
const Q2 = 'Pregunta inventada dos';
const A1 = 'Ejemplo inventado que no cumple uno';
const A2 = 'Ejemplo inventado que no cumple dos';

const wire = (question: string, extra: Record<string, unknown> = {}) => ({ question, desiredResponse: 'Respuesta inventada', weight: 5, ...extra });
const synced = (question: string) => ({
  question, type: 'text', responseType: ['text'], desiredResponse: 'Respuesta inventada', weight: 5, required: false, analyzed: true, earlyStoppage: false,
});

describe('âncora low_anchor — CA-13 e GET (Postgres real)', () => {
  let pool: Pool;
  let jobId: string;
  let controller: VacancyTalentumController;
  let lossLog: jest.SpyInstance;

  const put = async (questions: unknown[]) => {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await controller.savePrescreeningConfig({ params: { id: jobId }, body: { questions, faq: [] } } as unknown as Request, res as unknown as Response);
    return { status: (res.status.mock.calls[0]?.[0] as number | undefined) ?? 200, body: res.json.mock.calls[0][0] };
  };
  const get = async () => {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await controller.getPrescreeningConfig({ params: { id: jobId } } as unknown as Request, res as unknown as Response);
    return res.json.mock.calls[0][0].data.questions as Array<{ question: string; lowAnchor: string | null; questionOrder: number }>;
  };
  const sync = (questions: unknown[]) =>
    (new SyncTalentumVacanciesUseCase() as unknown as { syncQuestions(id: string, q: unknown[]): Promise<void> }).syncQuestions(jobId, questions);
  const anchorsByOrder = async () =>
    (await pool.query(`SELECT question, low_anchor FROM job_posting_prescreening_questions WHERE job_posting_id = $1 ORDER BY question_order`, [jobId])).rows;
  const lost = () => lossLog.mock.calls.filter((c) => c[0]?.msg === 'prescreening_low_anchor_lost').map((c) => c[0].lost);
  /** Estado de partida: duas perguntas, cada uma com a sua âncora (valor explícito vence a chave). */
  const seed = () => put([wire(Q1, { lowAnchor: A1 }), wire(Q2, { lowAnchor: A2 })]);

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    mockHolder.pool = pool;
    controller = new VacancyTalentumController((() => { throw new Error('IA não é usada aqui'); }) as never);
    jobId = (await pool.query(`INSERT INTO job_postings (title, description, status) VALUES ('Vaga inventada 116f6', 'x', 'SEARCHING') RETURNING id`)).rows[0].id;
  });
  afterAll(async () => {
    await pool.query('DELETE FROM job_postings WHERE id = $1', [jobId]);
    await pool.end();
  });
  beforeEach(async () => {
    lossLog = jest.spyOn(logger, 'info').mockImplementation(() => logger);
    expect((await seed()).status).toBe(200);
    lossLog.mockClear();
  });
  afterEach(() => lossLog.mockRestore());

  it('GET devolve o valor gravado e null quando NULL; a releitura do PUT também', async () => {
    const afterPut = await put([wire(Q1, { lowAnchor: A1 }), wire(Q2, { lowAnchor: null })]);
    expect(afterPut.body.data.questions.map((q: { lowAnchor: unknown }) => q.lowAnchor)).toEqual([A1, null]);
    expect((await get()).map((q) => [q.lowAnchor, q.questionOrder])).toEqual([[A1, 1], [null, 2]]);
  });

  it('(a) salvar pela tela sem o campo: âncoras iguais', async () => {
    expect((await put([wire(Q1, { weight: 9 }), wire(Q2)])).status).toBe(200);
    expect((await anchorsByOrder()).map((r) => r.low_anchor)).toEqual([A1, A2]);
    expect(lost()).toEqual([]);
  });

  it('(b) salvar com null explícito: NULL nessa pergunta, a outra (ausente) fica', async () => {
    await put([wire(Q1, { lowAnchor: null }), wire(Q2)]);
    expect((await anchorsByOrder()).map((r) => r.low_anchor)).toEqual([null, A2]);
  });

  it('(c) sync com a lista reordenada: cada âncora na MESMA pergunta', async () => {
    await sync([synced(Q2), synced(Q1)]);
    expect(await anchorsByOrder()).toEqual([{ question: Q2, low_anchor: A2 }, { question: Q1, low_anchor: A1 }]);
    expect(lost()).toEqual([]);
  });

  it('(c2) a chave ignora caixa e espaços nas pontas', async () => {
    await sync([synced(`  ${Q1.toUpperCase()} `), synced(Q2)]);
    expect((await anchorsByOrder()).map((r) => r.low_anchor)).toEqual([A1, A2]);
  });

  it('(d) sync com o texto de uma pergunta mudado: NULL nela, a outra fica, contagem 1 no log', async () => {
    await sync([synced(`${Q1} reescrita`), synced(Q2)]);
    expect((await anchorsByOrder()).map((r) => r.low_anchor)).toEqual([null, A2]);
    expect(lost()).toEqual([1]);
  });

  it('(e) sync com duas perguntas de mesmo texto: NULL nas duas, contagem 2 no log (e nada cola em outra)', async () => {
    await put([wire(Q1, { lowAnchor: A1 }), wire(Q1, { lowAnchor: A2 })]);
    lossLog.mockClear();
    await sync([synced(Q1), synced(Q1)]);
    expect((await anchorsByOrder()).map((r) => r.low_anchor)).toEqual([null, null]);
    expect(lost()).toEqual([2]);
  });

  it('(e2) texto duplicado vindo da tela com valor explícito mantém a âncora das duas', async () => {
    await put([wire(Q1, { lowAnchor: A1 }), wire(Q1, { lowAnchor: A2 })]);
    expect((await anchorsByOrder()).map((r) => r.low_anchor)).toEqual([A1, A2]);
    expect(lost()).toEqual([]);
  });

  it('(f) PUT com lowAnchor em branco: 200 e NULL; a lista da Talentum não leva o campo', async () => {
    const r = await put([wire(Q1, { lowAnchor: '   ' }), wire(Q2)]);
    expect(r.status).toBe(200);
    expect((await anchorsByOrder()).map((x) => x.low_anchor)).toEqual([null, A2]);
    const toTalentum = await loadLocalPrescreeningQuestions(pool, jobId);
    expect(JSON.stringify(toTalentum).toLowerCase()).not.toContain('anchor');
  });

  it('lowAnchor que não é texto nem null: 400 e nada é regravado', async () => {
    expect((await put([wire(Q1, { lowAnchor: 7 })])).status).toBe(400);
    expect((await anchorsByOrder()).map((r) => r.low_anchor)).toEqual([A1, A2]);
  });

  it('o CHECK do banco recusa branco gravado direto (SQLSTATE 23514)', async () => {
    const code = ((await pool.query(`UPDATE job_posting_prescreening_questions SET low_anchor = '  ' WHERE job_posting_id = $1`, [jobId]).then(() => ({ code: 'OK' }), (e) => e)) as { code: string }).code;
    expect(code).toBe('23514');
  });
});
