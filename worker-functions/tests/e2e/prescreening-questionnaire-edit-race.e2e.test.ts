/**
 * T508 (spec 120 §9.2, CA-7): edição das perguntas × carga concorrente, com 2 clients de verdade contra POSTGRES REAL e um stub HTTP do
 * prescreening-service (porta efêmera, no processo do jest; nada sai para serviço/canal de verdade). Fixtures inventadas.
 *
 * Cenário: a carga L lê as perguntas v1 e fica segurando a trava/transação (o 1º PUT do stub espera); no meio, o controller de edição
 * grava v2. Regra: o recibo só existe se a ÚLTIMA carga leu a ÚLTIMA edição.
 *  - com `lockQuestionnaireWrite` no controller, a edição ESPERA a carga L terminar; depois o trigger apaga o recibo de L e a carga da
 *    edição (2º PUT → 500) falha → 502 e 0 recibo;
 *  - sem a trava, a edição commita no meio, L grava um recibo velho por cima e a carga da edição falha → recibo STALE (vermelho).
 * Sabotagem: remover `lockQuestionnaireWrite` do `savePrescreeningConfig` → este teste fica VERMELHO.
 */
import http from 'http';
import type { AddressInfo } from 'net';
import { Pool } from 'pg';
import type { Request, Response } from 'express';

let mockPool: Pool;
jest.mock('@shared/database/DatabaseConnection', () => ({
  DatabaseConnection: { getInstance: () => ({ getPool: () => mockPool }) },
}));

import { VacancyTalentumController } from '../../src/modules/matching/interfaces/controllers/VacancyTalentumController';
import { LoadJobPostingQuestionnaireUseCase } from '../../src/modules/matching/application/prescreening/LoadJobPostingQuestionnaireUseCase';
import { PublishedQuestionnaireLoader } from '../../src/modules/matching/application/prescreening/PublishedQuestionnaireLoader';
import { PgQuestionnaireLoadUnitOfWork } from '../../src/modules/matching/infrastructure/PgQuestionnaireLoadUnitOfWork';
import { HttpPrescreeningQuestionnaireClient } from '../../src/modules/matching/infrastructure/HttpPrescreeningQuestionnaireClient';

const DATABASE_URL =
  process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const PREFIX = 'T508-';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('T508 — edição × carga concorrente (CA-7), Postgres real', () => {
  let admin: Pool;
  let server: http.Server;
  let baseUrl: string;
  let puts = 0;
  let releaseFirstPut: () => void;
  let firstPutGate: Promise<void>;

  beforeAll(async () => {
    admin = new Pool({ connectionString: DATABASE_URL });
    mockPool = new Pool({ connectionString: DATABASE_URL, max: 5 });
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', async () => {
        const n = ++puts;
        if (n === 1) await firstPutGate; // a carga L segura a transação aqui
        if (n >= 2) { res.writeHead(500).end(); return; } // a carga da edição falha
        const id = /job-postings\/([0-9a-f-]{36})\//.exec(req.url ?? '')![1];
        const questions = JSON.parse(Buffer.concat(chunks).toString()).questions;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jobPostingId: id, version: 1, publishedAt: new Date().toISOString(), questions }));
      });
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await admin.query(`DELETE FROM job_postings WHERE title LIKE $1`, [`${PREFIX}%`]);
    await admin.end();
    await mockPool.end();
    await new Promise((done) => server.close(done));
  });

  it('CA-7: edição durante a carga espera a trava; recibo só existe se a última carga leu a última edição', async () => {
    puts = 0;
    firstPutGate = new Promise<void>((r) => { releaseFirstPut = r; });
    const id = (await admin.query<{ id: string }>(
      `INSERT INTO job_postings (title, country, is_draft) VALUES ($1, 'AR', false) RETURNING id`, [`${PREFIX}${Date.now()}`])).rows[0].id;
    await admin.query(
      `INSERT INTO job_posting_prescreening_questions (job_posting_id, question_order, question, desired_response, weight)
       VALUES ($1, 1, 'pergunta sintetica v1', 'resposta sintetica', 5)`, [id]);

    const loadPool = new Pool({ connectionString: DATABASE_URL, max: 2 });
    const gateway = new HttpPrescreeningQuestionnaireClient({ baseUrl, authNone: true });
    const useCaseOf = (p: Pool) => new LoadJobPostingQuestionnaireUseCase(new PgQuestionnaireLoadUnitOfWork(p), gateway);
    const loadL = useCaseOf(loadPool).execute(id); // carga L: lê v1, segura a transação no 1º PUT
    while (puts < 1) await sleep(20);

    const loader = new PublishedQuestionnaireLoader(useCaseOf(mockPool), async () => true);
    const controller = new VacancyTalentumController((() => ({})) as never, loader);
    const status = jest.fn();
    const res = { status: status.mockReturnThis(), json: jest.fn() } as unknown as Response;
    let editDone = false;
    const edit = controller
      .savePrescreeningConfig(
        { params: { id }, body: { questions: [{ question: 'pergunta sintetica v2', desiredResponse: 'resposta sintetica', weight: 5 }], faq: [] }, headers: {} } as unknown as Request,
        res,
      )
      .then(() => { editDone = true; });

    // com a trava, a edição fica esperando (advisory lock não concedido); sem ela, a espera expira e a edição segue
    for (let i = 0; i < 40; i++) {
      const w = await admin.query(`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`);
      if (w.rowCount) break;
      await sleep(50);
    }
    expect(editDone).toBe(false); // a edição NÃO terminou enquanto a carga L segura a trava

    releaseFirstPut();
    await loadL;
    await edit;

    expect(status).toHaveBeenCalledWith(502); // a carga da edição (2º PUT) falhou
    const saved = await admin.query(`SELECT question FROM job_posting_prescreening_questions WHERE job_posting_id = $1`, [id]);
    expect(saved.rows.map((r) => r.question)).toEqual(['pergunta sintetica v2']); // o banco gravou a última edição
    const recibo = await admin.query(`SELECT 1 FROM prescreening_questionnaire_load WHERE job_posting_id = $1`, [id]);
    expect(recibo.rowCount).toBe(0); // última carga NÃO leu a última edição → sem recibo
    await loadPool.end();
  }, 30000);
});
