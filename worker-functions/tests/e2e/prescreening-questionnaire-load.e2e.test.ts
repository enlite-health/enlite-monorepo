/**
 * Migration 613 (recibo da carga do questionário), contra POSTGRES REAL, com o recibo operado como `enlite_app`.
 * (a) PK duplicada → 23505; (b) INSERT/UPDATE/DELETE em job_posting_prescreening_questions apaga o recibo da vaga e SÓ dela;
 * (c) GRANT SELECT/INSERT/DELETE para enlite_app. Fixtures inventadas (sem texto de candidato).
 * O role `enlite_app` é GLOBAL no cluster e o agentes-veredicto-fk-dono-078 o trata como "dele" (cria com senha ou recusa): criá-lo aqui, sem
 * dropar, o fazia achar um NOLOGIN sem senha e morrer em 28P01. Então o teste usa um role de NOME ÚNICO (`qa120_app_*`, NOLOGIN, dropado no fim) e
 * reaplica a migration (idempotente) com o nome trocado, para o GRANT valer; (c0) prova que a 613 real continua concedendo ao `enlite_app` literal.
 * O dono da tabela fica sendo o superuser, então só o GRANT dá acesso ao role — é isso que (c) prova.
 */
import fs from 'fs';
import path from 'path';
import { Pool, PoolClient } from 'pg';

const DATABASE_URL =
  process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const SQL_613 = fs.readFileSync(path.join(__dirname, '..', '..', 'migrations', '613_prescreening_questionnaire_load.sql'), 'utf8');
const PREFIX = 'T502-';
const ROLE_APP = `qa120_app_${Date.now().toString(36)}`;
const SQL_613_ROLE = SQL_613.replace(/enlite_app/g, ROLE_APP);

describe('migration 613 — prescreening_questionnaire_load (recibo + trigger + GRANT enlite_app)', () => {
  let pool: Pool;
  const jobs: string[] = [];

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await pool.query(`CREATE ROLE ${ROLE_APP} NOLOGIN`);
    // ALTER DEFAULT PRIVILEGES (mig 269) mascara a falta de GRANT na tabela criada localmente; zera para que só o GRANT da 613 conte.
    await pool.query(`REVOKE ALL ON prescreening_questionnaire_load FROM app_runtime, app_system`);
    await pool.query(SQL_613_ROLE); // reaplica: 2ª vez idempotente e agora com o role presente (GRANT)
    await pool.query(`GRANT USAGE ON SCHEMA public TO ${ROLE_APP}`);
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM job_postings WHERE title LIKE $1`, [`${PREFIX}%`]);
    await pool.query(`DROP OWNED BY ${ROLE_APP}`); // revoga o GRANT: sem isso o DROP ROLE recusa
    await pool.query(`DROP ROLE IF EXISTS ${ROLE_APP}`);
    await pool.end();
  });

  const vaga = async (): Promise<string> => {
    const id = (await pool.query<{ id: string }>(
      `INSERT INTO job_postings (title, country) VALUES ($1, 'AR') RETURNING id`, [`${PREFIX}vaga-${jobs.length}`])).rows[0].id;
    jobs.push(id);
    return id;
  };
  const pergunta = (job: string, ordem: number) =>
    pool.query(
      `INSERT INTO job_posting_prescreening_questions (job_posting_id, question_order, question, desired_response, weight)
       VALUES ($1, $2, 'pergunta sintetica', 'resposta sintetica', 5)`, [job, ordem]);
  /** Operações do recibo como o role de teste (no lugar do enlite_app de prd) (SET LOCAL ROLE dentro de transação). */
  async function comoApp<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL ROLE ${ROLE_APP}`);
      const r = await fn(c);
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }
  const recibo = (job: string) => comoApp((c) => c.query(`INSERT INTO prescreening_questionnaire_load (job_posting_id) VALUES ($1)`, [job]));
  const temRecibo = async (job: string) =>
    (await pool.query(`SELECT 1 FROM prescreening_questionnaire_load WHERE job_posting_id = $1`, [job])).rowCount === 1;

  it('(a) INSERT duplicado no PK falha com 23505', async () => {
    const j = await vaga();
    await recibo(j);
    await expect(recibo(j)).rejects.toMatchObject({ code: '23505' });
  });

  it.each([
    ['INSERT', async (j: string) => { await pergunta(j, 2); }],
    ['UPDATE', async (j: string) => { await pool.query(`UPDATE job_posting_prescreening_questions SET weight = 7 WHERE job_posting_id = $1`, [j]); }],
    ['DELETE', async (j: string) => { await pool.query(`DELETE FROM job_posting_prescreening_questions WHERE job_posting_id = $1`, [j]); }],
  ])('(b) %s em job_posting_prescreening_questions apaga o recibo da vaga e só dela', async (_op, escreve) => {
    const alvo = await vaga();
    const outra = await vaga();
    await pergunta(alvo, 1);
    await pergunta(outra, 1);
    await recibo(alvo);
    await recibo(outra);
    expect(await temRecibo(alvo)).toBe(true);
    await escreve(alvo);
    expect(await temRecibo(alvo)).toBe(false);
    expect(await temRecibo(outra)).toBe(true);
  });

  it('(c0) a migration 613 real concede SELECT/INSERT/DELETE ao `enlite_app` (guardado por existência do role)', () => {
    expect(SQL_613).toMatch(/rolname = 'enlite_app'/);
    expect(SQL_613).toMatch(/GRANT SELECT, INSERT, DELETE ON prescreening_questionnaire_load TO enlite_app;/);
  });

  it('(c) o role do app tem SELECT/INSERT/DELETE no recibo (e roda sem superuser)', async () => {
    const j = await vaga();
    const quem = await comoApp(async (c) =>
      (await c.query<{ u: string; s: boolean }>(
        `SELECT current_user::text AS u, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS s`)).rows[0]);
    expect(quem).toEqual({ u: ROLE_APP, s: false });
    await comoApp(async (c) => {
      await c.query(`INSERT INTO prescreening_questionnaire_load (job_posting_id) VALUES ($1)`, [j]);
      expect((await c.query(`SELECT 1 FROM prescreening_questionnaire_load WHERE job_posting_id = $1`, [j])).rowCount).toBe(1);
      expect((await c.query(`DELETE FROM prescreening_questionnaire_load WHERE job_posting_id = $1`, [j])).rowCount).toBe(1);
    });
  });

  /** Em prd o app roda como app_runtime (mig 269): UPSERT do recibo e o trigger (invoker) têm de funcionar sem permission denied. */
  async function comoRuntime<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE app_runtime');
      await c.query(`SELECT set_config('app.system_context', 'true', true)`);
      const r = await fn(c);
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }

  it('(d) app_runtime faz UPSERT do recibo (INSERT ... ON CONFLICT DO UPDATE), 2x', async () => {
    const j = await vaga();
    const upsert = (c: PoolClient) =>
      c.query(`INSERT INTO prescreening_questionnaire_load (job_posting_id) VALUES ($1)
               ON CONFLICT (job_posting_id) DO UPDATE SET loaded_at = now()`, [j]);
    await comoRuntime(upsert);
    await comoRuntime(upsert);
    expect(await temRecibo(j)).toBe(true);
  });

  it('(e) app_runtime insere pergunta: o trigger apaga o recibo sem permission denied', async () => {
    const j = await vaga();
    await comoRuntime(async (c) => {
      await c.query(`INSERT INTO prescreening_questionnaire_load (job_posting_id) VALUES ($1)`, [j]);
      await c.query(
        `INSERT INTO job_posting_prescreening_questions (job_posting_id, question_order, question, desired_response, weight)
         VALUES ($1, 1, 'pergunta sintetica', 'resposta sintetica', 5)`, [j]);
    });
    expect(await temRecibo(j)).toBe(false);
  });

  it('COMMENT ON TABLE existe', async () => {
    const r = await pool.query(`SELECT obj_description('prescreening_questionnaire_load'::regclass) AS c`);
    expect(r.rows[0].c).toMatch(/^cache: o serviço/);
  });
});
