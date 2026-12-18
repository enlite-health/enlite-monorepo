/**
 * Spec 123 (régua de comunicação) T091 — retenção DF-23: fn_purge_regua_retention() (mig 621).
 * regua_instances somem 90 d após ended_at (steps e sinais vão por cascata); instância aberta fica;
 * invite_decline_reasons somem 90 d após answered_at. Fixture sintética, sem canal externo.
 */
import { Pool } from 'pg';

const DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';

const TAG = 'regua-retencao-qa';

describe('Régua — retenção DF-23 (fn_purge_regua_retention)', () => {
  let pool: Pool;
  let jobPostingId: string;
  const workerIds: string[] = [];
  const applicationIds: string[] = [];

  async function novoWorker(): Promise<string> {
    const n = `${TAG}-${Date.now()}-${workerIds.length}`;
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, country, timezone, status, occupation)
       VALUES ($1, $2, 'AR', 'America/Argentina/Buenos_Aires', 'REGISTERED', 'AT') RETURNING id`,
      [`uid-${n}`, `${n}@regua-retencao.e2e`],
    );
    workerIds.push(rows[0].id);
    return rows[0].id;
  }

  /** Instância com 1 step e 1 sinal; diasEncerrada = null → aberta. Começou 1 dia antes de encerrar (ou 200 d atrás se aberta). */
  async function instanciaComFilhos(diasEncerrada: number | null): Promise<string> {
    const w = await novoWorker();
    const { rows } = await pool.query<{ id: string }>(
      diasEncerrada === null
        ? `INSERT INTO regua_instances (regua, worker_id, job_posting_id, started_at)
           VALUES ('R01_INVITE', $1, $2, now() - interval '200 days') RETURNING id`
        : `INSERT INTO regua_instances (regua, worker_id, job_posting_id, started_at, ended_at, end_reason)
           VALUES ('R01_INVITE', $1, $2, now() - ($3::int + 1) * interval '1 day', now() - $3::int * interval '1 day', 'SEQUENCE_FINISHED')
           RETURNING id`,
      diasEncerrada === null ? [w, jobPostingId] : [w, jobPostingId, diasEncerrada],
    );
    const id = rows[0].id;
    await pool.query(
      `INSERT INTO regua_steps (instance_id, step_code, medium, variant, due_at, status)
       VALUES ($1, 'C0', 'WHATSAPP', 'NONE', now(), 'SCHEDULED')`,
      [id],
    );
    await pool.query(`INSERT INTO regua_recruiter_signals (instance_id, kind) VALUES ($1, 'CALL_PROFILE')`, [id]);
    return id;
  }

  async function motivo(diasRespondido: number): Promise<string> {
    const w = await novoWorker();
    const a = await pool.query<{ id: string }>(
      `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage) VALUES ($1,$2,'REJECTED') RETURNING id`,
      [w, jobPostingId],
    );
    applicationIds.push(a.rows[0].id);
    const h = await pool.query<{ id: string }>(
      `INSERT INTO worker_job_application_stage_history (application_id, field_name, old_value, new_value, reason_category)
       VALUES ($1,'application_funnel_stage','INVITED','REJECTED','DISTANCE') RETURNING id`,
      [a.rows[0].id],
    );
    await pool.query(
      `INSERT INTO invite_decline_reasons (stage_history_id, reason, answered_at)
       VALUES ($1, 'HORARIO', now() - $2::int * interval '1 day')`,
      [h.rows[0].id, diasRespondido],
    );
    return h.rows[0].id;
  }

  async function contar(sql: string, id: string): Promise<number> {
    const { rows } = await pool.query<{ n: string }>(sql, [id]);
    return Number(rows[0].n);
  }
  const instancias = (id: string) => contar(`SELECT count(*) n FROM regua_instances WHERE id = $1`, id);
  const steps = (id: string) => contar(`SELECT count(*) n FROM regua_steps WHERE instance_id = $1`, id);
  const sinais = (id: string) => contar(`SELECT count(*) n FROM regua_recruiter_signals WHERE instance_id = $1`, id);
  const motivos = (id: string) => contar(`SELECT count(*) n FROM invite_decline_reasons WHERE stage_history_id = $1`, id);

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO job_postings (title, country) VALUES ($1, 'AR') RETURNING id`,
      [`${TAG}-vaga`],
    );
    jobPostingId = rows[0].id;
  });

  afterAll(async () => {
    if (workerIds.length) await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [workerIds]);
    if (jobPostingId) await pool.query(`DELETE FROM job_postings WHERE id = $1`, [jobPostingId]);
    await pool.end();
  });

  it('instância encerrada há 91 d some com steps e sinais; encerrada há 89 d e aberta há 200 d ficam', async () => {
    const velha = await instanciaComFilhos(91);
    const recente = await instanciaComFilhos(89);
    const aberta = await instanciaComFilhos(null);
    // premissa medida: antes da purga os 3 existem com filho e sinal (contagem zero seria "não medi")
    for (const id of [velha, recente, aberta]) {
      expect([await instancias(id), await steps(id), await sinais(id)]).toEqual([1, 1, 1]);
    }

    const { rows } = await pool.query<{ instances_deleted: string }>(`SELECT * FROM fn_purge_regua_retention()`);

    expect(Number(rows[0].instances_deleted)).toBeGreaterThanOrEqual(1);
    expect([await instancias(velha), await steps(velha), await sinais(velha)]).toEqual([0, 0, 0]);
    expect([await instancias(recente), await steps(recente), await sinais(recente)]).toEqual([1, 1, 1]);
    expect([await instancias(aberta), await steps(aberta), await sinais(aberta)]).toEqual([1, 1, 1]);
  });

  it('motivo de declínio respondido há 91 d some; o de 89 d fica', async () => {
    const velho = await motivo(91);
    const recente = await motivo(89);
    expect([await motivos(velho), await motivos(recente)]).toEqual([1, 1]);

    const { rows } = await pool.query<{ reasons_deleted: string }>(`SELECT * FROM fn_purge_regua_retention()`);

    expect(Number(rows[0].reasons_deleted)).toBeGreaterThanOrEqual(1);
    expect([await motivos(velho), await motivos(recente)]).toEqual([0, 1]);
  });
});
