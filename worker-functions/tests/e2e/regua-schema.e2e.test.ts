/**
 * Spec 123 (régua de comunicação) T010 — constraints do schema da migration 620.
 * Cada caso espera o SQLSTATE do Postgres, não a mensagem. Fixture sintética, sem canal externo.
 */
import { Pool } from 'pg';

const DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';

const TAG = 'regua-schema-qa';

describe('Régua — constraints do schema (mig 620)', () => {
  let pool: Pool;
  let jobPostingId: string;
  const workerIds: string[] = [];

  async function novoWorker(): Promise<string> {
    const n = `${TAG}-${Date.now()}-${workerIds.length}`;
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, country, timezone, status, occupation)
       VALUES ($1, $2, 'AR', 'America/Argentina/Buenos_Aires', 'REGISTERED', 'AT') RETURNING id`,
      [`uid-${n}`, `${n}@regua-schema.e2e`],
    );
    workerIds.push(rows[0].id);
    return rows[0].id;
  }

  async function instancia(regua: string, workerId: string, vaga: string | null, startedAt = '2026-01-01T00:00:00Z'): Promise<string> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO regua_instances (regua, worker_id, job_posting_id, started_at)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [regua, workerId, vaga, startedAt],
    );
    return rows[0].id;
  }

  async function sqlstate(p: Promise<unknown>): Promise<string> {
    try {
      await p;
    } catch (e) {
      return (e as { code: string }).code;
    }
    return 'NO_ERROR';
  }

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

  it('barra 2ª R02 aberta do mesmo worker (23P01)', async () => {
    const w = await novoWorker();
    await instancia('R02_PENDING_PROFILE', w, null);
    expect(await sqlstate(instancia('R02_PENDING_PROFILE', w, null, '2026-02-01T00:00:00Z'))).toBe('23P01');
  });

  it('barra R01 sobreposta na mesma vaga (23P01)', async () => {
    const w = await novoWorker();
    await instancia('R01_INVITE', w, jobPostingId);
    expect(await sqlstate(instancia('R01_INVITE', w, jobPostingId, '2026-02-01T00:00:00Z'))).toBe('23P01');
  });

  it('barra passo QUEUED de WHATSAPP sem outbox_id (23514)', async () => {
    const w = await novoWorker();
    const i = await instancia('R02_PENDING_PROFILE', w, null);
    expect(
      await sqlstate(
        pool.query(
          `INSERT INTO regua_steps (instance_id, step_code, medium, variant, due_at, status)
           VALUES ($1, 'S1', 'WHATSAPP', 'NONE', now(), 'QUEUED')`,
          [i],
        ),
      ),
    ).toBe('23514');
  });

  it('barra passo QUEUED de EMAIL sem email_message_id (23514)', async () => {
    const w = await novoWorker();
    const i = await instancia('R02_PENDING_PROFILE', w, null);
    expect(
      await sqlstate(
        pool.query(
          `INSERT INTO regua_steps (instance_id, step_code, medium, variant, due_at, status)
           VALUES ($1, 'S1', 'EMAIL', 'NONE', now(), 'QUEUED')`,
          [i],
        ),
      ),
    ).toBe('23514');
  });

  it('barra variant NULL (23502)', async () => {
    const w = await novoWorker();
    const i = await instancia('R02_PENDING_PROFILE', w, null);
    expect(
      await sqlstate(
        pool.query(
          `INSERT INTO regua_steps (instance_id, step_code, medium, variant, due_at, status)
           VALUES ($1, 'S1', 'WHATSAPP', NULL, now(), 'SCHEDULED')`,
          [i],
        ),
      ),
    ).toBe('23502');
  });

  it('barra R01 sem job_posting_id (23514)', async () => {
    const w = await novoWorker();
    expect(await sqlstate(instancia('R01_INVITE', w, null))).toBe('23514');
  });
  it('SUP-22: FIRED só com TIMER; TIMER nunca QUEUED nem SKIPPED (23514)', async () => {
    const w = await novoWorker();
    const i = await instancia('R02_PENDING_PROFILE', w, null);
    const passo = (code: string, medium: string, status: string, skip: string | null = null) =>
      pool.query(
        `INSERT INTO regua_steps (instance_id, step_code, medium, variant, due_at, status, skip_reason)
         VALUES ($1, $2, $3, 'NONE', now(), $4, $5)`,
        [i, code, medium, status, skip],
      );
    await passo('T3', 'TIMER', 'SCHEDULED');
    await passo('P_SIG_24H', 'TIMER', 'FIRED');
    expect(await sqlstate(passo('S2_END', 'TIMER', 'QUEUED'))).toBe('23514');
    expect(await sqlstate(passo('S4B_END', 'TIMER', 'SKIPPED', 'X'))).toBe('23514');
    expect(await sqlstate(passo('T1', 'WHATSAPP', 'FIRED'))).toBe('23514');
  });

  it('SUP-24: offered_slots tem exatamente 3 horários ou é nulo (23514)', async () => {
    const w = await novoWorker();
    const i = await instancia('R04_ENCUADRE', w, jobPostingId);
    const passo = (code: string, slots: string[] | null) =>
      pool.query(
        `INSERT INTO regua_steps (instance_id, step_code, medium, variant, due_at, status, offered_slots)
         VALUES ($1, $2, 'EMAIL', 'NONE', now(), 'SCHEDULED', $3::timestamptz[])`,
        [i, code, slots],
      );
    await passo('S2', ['2026-12-15T13:00:00Z', '2026-12-15T14:00:00Z', '2026-12-15T15:00:00Z']);
    await passo('S4B', null);
    expect(await sqlstate(passo('S2_RE', ['2026-12-15T13:00:00Z', '2026-12-15T14:00:00Z']))).toBe('23514');
  });

  it('concede a app_runtime e app_system só os privilégios que os adapters usam (SUP-19)', async () => {
    const esperado: Record<string, string[]> = {
      regua_instances: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
      regua_steps: ['SELECT', 'INSERT', 'UPDATE'],
      regua_recruiter_signals: ['SELECT', 'INSERT', 'UPDATE'],
      invite_decline_reasons: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
    };
    const todos = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];
    const falhas: string[] = [];
    let checados = 0;
    for (const role of ['app_runtime', 'app_system']) {
      for (const [tabela, privs] of Object.entries(esperado)) {
        for (const priv of todos) {
          const { rows } = await pool.query<{ ok: boolean }>(
            'SELECT has_table_privilege($1, $2, $3) AS ok',
            [role, tabela, priv],
          );
          checados++;
          if (rows[0].ok !== privs.includes(priv)) falhas.push(`${role}.${tabela}.${priv}=${rows[0].ok}`);
        }
      }
    }
    expect(checados).toBe(32);
    expect(falhas).toEqual([]);
  });
});
