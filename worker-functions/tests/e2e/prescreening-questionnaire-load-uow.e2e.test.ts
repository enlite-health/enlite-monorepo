/**
 * T506 (spec 120 §9.2): unidade de trabalho da carga, contra POSTGRES REAL + stub HTTP do prescreening-service (porta efêmera,
 * no processo do jest; nada sai para serviço/canal de verdade). Fixtures inventadas.
 * (a) carga OK grava o recibo; (b) PUT 500 → ROLLBACK e 0 recibo; (c) Pool de 1 conexão: a carga não trava
 * (o Source lê pelo client da transação, `txBoundPool`; se lesse pelo Pool, esperaria a 2ª conexão e estouraria o connectionTimeout).
 * Sabotagem: PgQuestionnaireLoadUnitOfWork ler o Source pelo Pool em vez de `txBoundPool(client)` → (a) e (c) ficam VERMELHOS.
 */
import http from 'http';
import type { AddressInfo } from 'net';
import { Pool } from 'pg';
import { LoadJobPostingQuestionnaireUseCase } from '../../src/modules/matching/application/prescreening/LoadJobPostingQuestionnaireUseCase';
import { PgQuestionnaireLoadUnitOfWork } from '../../src/modules/matching/infrastructure/PgQuestionnaireLoadUnitOfWork';
import { HttpPrescreeningQuestionnaireClient } from '../../src/modules/matching/infrastructure/HttpPrescreeningQuestionnaireClient';
import { PrescreeningServiceUnavailableError } from '../../src/modules/matching/application/ports/PrescreeningQuestionnairePort';

const DATABASE_URL =
  process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const PREFIX = 'T506-';

describe('T506 — LoadJobPostingQuestionnaireUseCase + PgQuestionnaireLoadUnitOfWork (Postgres real)', () => {
  let admin: Pool;
  let server: http.Server;
  let baseUrl: string;
  let status = 200;
  let puts = 0;

  beforeAll(async () => {
    admin = new Pool({ connectionString: DATABASE_URL });
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        puts += 1;
        if (status !== 200) { res.writeHead(status).end(); return; }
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
    await new Promise((done) => server.close(done));
  });
  beforeEach(() => { status = 200; puts = 0; });

  async function vagaComPergunta(): Promise<string> {
    const id = (await admin.query<{ id: string }>(
      `INSERT INTO job_postings (title, country) VALUES ($1, 'AR') RETURNING id`, [`${PREFIX}${Date.now()}-${Math.random()}`])).rows[0].id;
    await admin.query(
      `INSERT INTO job_posting_prescreening_questions (job_posting_id, question_order, question, desired_response, weight)
       VALUES ($1, 1, 'pergunta sintetica', 'resposta sintetica', 5)`, [id]);
    return id;
  }
  const temRecibo = async (id: string) =>
    (await admin.query(`SELECT 1 FROM prescreening_questionnaire_load WHERE job_posting_id = $1`, [id])).rowCount === 1;

  /** Pool de 1 conexão; espia os comandos de controle do client. */
  function build() {
    const pool = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 2000 });
    const control: string[] = [];
    const connect = pool.connect.bind(pool) as () => Promise<any>;
    (pool as any).connect = async () => {
      const c = await connect();
      const q = c.query.bind(c);
      c.query = (sql: unknown, ...rest: unknown[]) => {
        if (typeof sql === 'string' && ['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) control.push(sql);
        return q(sql, ...rest);
      };
      return c;
    };
    const gateway = new HttpPrescreeningQuestionnaireClient({ baseUrl, authNone: true });
    return { pool, control, useCase: new LoadJobPostingQuestionnaireUseCase(new PgQuestionnaireLoadUnitOfWork(pool), gateway) };
  }

  it('(a)+(c) carga OK com Pool de 1 conexão: não trava, 1 PUT, recibo gravado, COMMIT', async () => {
    const id = await vagaComPergunta();
    const { pool, control, useCase } = build();
    expect(await useCase.execute(id)).toEqual({ jobPostingId: id, version: 1, questionCount: 1 });
    expect(puts).toBe(1);
    expect(await temRecibo(id)).toBe(true);
    expect(control).toEqual(['BEGIN', 'COMMIT']);
    await pool.end();
  });

  it('(b) PUT 500 → ROLLBACK, erro do serviço sobe, 0 recibo, conexão devolvida ao pool', async () => {
    const id = await vagaComPergunta();
    status = 500;
    const { pool, control, useCase } = build();
    await expect(useCase.execute(id)).rejects.toBeInstanceOf(PrescreeningServiceUnavailableError);
    expect(control).toEqual(['BEGIN', 'ROLLBACK']);
    expect(await temRecibo(id)).toBe(false);
    expect(pool.idleCount).toBe(1); // a única conexão voltou ao pool (release no finally)
    await pool.end();
  });

  it('(b2) carga que falha não apaga o recibo que já existia (ROLLBACK só desfaz a própria unidade)', async () => {
    const id = await vagaComPergunta();
    const ok = build();
    await ok.useCase.execute(id);
    await ok.pool.end();
    status = 500;
    const bad = build();
    await expect(bad.useCase.execute(id)).rejects.toBeInstanceOf(PrescreeningServiceUnavailableError);
    expect(await temRecibo(id)).toBe(true); // ROLLBACK não toca o recibo que já existia
    await bad.pool.end();
  });
});
