/**
 * regua-prescreening.e2e.test.ts @integration — spec 123 T049 (E069–E077), banco REAL + API REAL (stack `regua123`).
 *
 * Os eventos do serviço de pré-screening chegam pela rota `POST /api/internal/prescreening/events` (o push do Pub/Sub) e o
 * consumidor os encaminha à régua: COMPLETED → R03 vira OK (cancela os lembretes) e a R04 abre com o S0; ANALYZED com
 * veredito → QUALIFIED agenda o S2, IN_DOUBT deixa o sinal S1b (VALIDATE_SHIFTS), NOT_QUALIFIED encerra sem mensagem.
 * SUP-20: a vaga sem `assignee_uid` não tem agenda, então o S2 nasce SKIPPED/NO_RECRUITER_CALENDAR e o sinal fica aberto.
 *
 * Outbound: nenhum. Os passos ficam SCHEDULED/SKIPPED (Cloud Tasks desligado em NODE_ENV=test; nada dispara). Massa SINTÉTICA, sem PII.
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { createApiClient, waitForBackend } from './helpers';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const EVENTS = '/api/internal/prescreening/events';
const RUN = Date.now().toString(36);
const internalHeaders = () => ({ 'X-Internal-Secret': process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only' });
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');

type Type = 'COMPLETED' | 'ANALYZED';
const CASES = ['completou', 'qualificado', 'duvida', 'reprovado'] as const;
type Case = (typeof CASES)[number];

describe('prescreening-service → régua de comunicação (spec 123 T049) @integration', () => {
  const api = createApiClient();
  let pool: Pool;
  const wid = {} as Record<Case, string>;
  const jid = {} as Record<Case, string>;
  const sid = {} as Record<Case, string>;
  let minute = 0;
  let firstCompleted: ReturnType<typeof event>;

  const event = (c: Case, type: Type, verdict: string | null = null, eventId = randomUUID()) => ({
    eventId, type, sessionId: sid[c], workerId: wid[c], jobPostingId: jid[c], verdict, score: type === 'ANALYZED' ? 7.5 : null, source: 'engine',
    occurredAt: new Date(Date.UTC(2026, 0, 1, 10, (minute += 1))).toISOString(),
  });
  const post = (e: unknown) => api.post(EVENTS, { message: { data: b64(e), messageId: '1' }, subscription: 'sub' }, { headers: internalHeaders() });
  const deliver = async (e: unknown) => { expect((await post(e)).status).toBe(200); };

  const instances = async (c: Case, regua: string) =>
    (await pool.query<{ id: string; ended_at: Date | null; end_reason: string | null }>(
      `SELECT id, ended_at, end_reason FROM regua_instances WHERE worker_id = $1 AND job_posting_id = $2 AND regua = $3`, [wid[c], jid[c], regua],
    )).rows;
  const steps = async (instanceId: string) =>
    (await pool.query<{ step_code: string; medium: string; status: string; skip_reason: string | null }>(
      `SELECT step_code, medium, status, skip_reason FROM regua_steps WHERE instance_id = $1 ORDER BY step_code, medium`, [instanceId],
    )).rows;
  const openSignals = async (instanceId: string) =>
    (await pool.query<{ kind: string }>(`SELECT kind FROM regua_recruiter_signals WHERE instance_id = $1 AND resolved_at IS NULL`, [instanceId])).rows.map((r) => r.kind);
  const stepsOf = (rows: Array<{ step_code: string; medium: string; status: string; skip_reason: string | null }>, code: string) =>
    rows.filter((s) => s.step_code === code);

  /** A R03 da vaga já aberta pela postulação (T043) com o P_L1 pendente — o COMPLETED tem o que cancelar. */
  const openR03 = async (c: Case): Promise<string> => {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO regua_instances (regua, worker_id, job_posting_id) VALUES ('R03_PRESCREENING', $1, $2) RETURNING id`, [wid[c], jid[c]],
    );
    await pool.query(
      `INSERT INTO regua_steps (instance_id, step_code, medium, variant, due_at, status) VALUES ($1, 'P_L1', 'WHATSAPP', 'NONE', now() + interval '1 day', 'SCHEDULED')`,
      [rows[0].id],
    );
    return rows[0].id;
  };

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    for (const c of CASES) {
      sid[c] = randomUUID();
      wid[c] = (await pool.query(`INSERT INTO workers (auth_uid, email, status) VALUES ($1, $2, 'INCOMPLETE_REGISTER') RETURNING id`, [`regua123p_${RUN}_${c}`, `regua123p.${RUN}.${c}@e2e.local`])).rows[0].id;
      jid[c] = (await pool.query(`INSERT INTO job_postings (title, description, status) VALUES ($1, 'test', 'SEARCHING') RETURNING id`, [`CASO REGUA123 ${RUN} ${c}`])).rows[0].id;
    }
  });

  afterAll(async () => {
    const w = Object.values(wid);
    await pool.query(`DELETE FROM regua_instances WHERE worker_id = ANY($1::uuid[])`, [w]); // passos e sinais caem em CASCADE
    await pool.query(`DELETE FROM prescreening_event_receipt WHERE session_id = ANY($1::uuid[])`, [Object.values(sid)]).catch(() => undefined);
    await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = ANY($1::uuid[])`, [w]);
    await pool.query(`DELETE FROM encuadres WHERE worker_id = ANY($1::uuid[])`, [w]);
    await pool.query(`DELETE FROM domain_events WHERE payload->>'workerId' = ANY($1::text[])`, [w]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [Object.values(jid)]);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [w]);
    await pool.end();
  });

  it('controle: nenhum par começa com instância da R03 ou da R04', async () => {
    for (const c of CASES) {
      expect(await instances(c, 'R03_PRESCREENING')).toHaveLength(0);
      expect(await instances(c, 'R04_ENCUADRE')).toHaveLength(0);
    }
  });

  it('COMPLETED: a R03 vira OK e cancela o lembrete pendente (E069 E071); a R04 abre com o S0 nos 2 meios (E072 E073)', async () => {
    const r03 = await openR03('completou');
    firstCompleted = event('completou', 'COMPLETED');
    await deliver(firstCompleted);

    const p = await steps(r03);
    expect(stepsOf(p, 'P_L1').map((s) => s.status)).toEqual(['CANCELLED']);
    expect(stepsOf(p, 'OK').map((s) => [s.medium, s.status])).toEqual([['EMAIL', 'SCHEDULED'], ['WHATSAPP', 'SCHEDULED']]);

    const r04 = await instances('completou', 'R04_ENCUADRE');
    expect(r04).toHaveLength(1);
    expect(r04[0].ended_at).toBeNull();
    expect(stepsOf(await steps(r04[0].id), 'S0').map((s) => [s.medium, s.status])).toEqual([['EMAIL', 'SCHEDULED'], ['WHATSAPP', 'SCHEDULED']]);
  });

  it('reentrega: o mesmo eventId é DUPLICATE_EVENT e outro COMPLETED da sessão não abre 2ª R04 nem 2º OK', async () => {
    const [r04] = await instances('completou', 'R04_ENCUADRE');
    const antes = await steps(r04.id);
    const same = await post(firstCompleted);
    expect(same.status).toBe(200);
    expect(same.data.outcome).toBe('DUPLICATE_EVENT');
    await deliver(event('completou', 'COMPLETED'));
    expect(await instances('completou', 'R04_ENCUADRE')).toHaveLength(1);
    expect(await steps(r04.id)).toEqual(antes);
    const [r03] = await instances('completou', 'R03_PRESCREENING');
    expect(stepsOf(await steps(r03.id), 'OK')).toHaveLength(2);
  });

  it('QUALIFIED sem recrutador na vaga (SUP-20): S2 nasce SKIPPED/NO_RECRUITER_CALENDAR nos 2 meios e o sinal VALIDATE_SHIFTS fica aberto (E074)', async () => {
    await deliver(event('qualificado', 'COMPLETED'));
    await deliver(event('qualificado', 'ANALYZED', 'QUALIFIED'));

    const [r04] = await instances('qualificado', 'R04_ENCUADRE');
    expect(r04.ended_at).toBeNull();
    expect(stepsOf(await steps(r04.id), 'S2').map((s) => [s.medium, s.status, s.skip_reason])).toEqual([
      ['EMAIL', 'SKIPPED', 'NO_RECRUITER_CALENDAR'], ['WHATSAPP', 'SKIPPED', 'NO_RECRUITER_CALENDAR'],
    ]);
    expect(await openSignals(r04.id)).toEqual(['VALIDATE_SHIFTS']);
  });

  it('IN_DOUBT: nenhum passo novo, só o sinal S1b (VALIDATE_SHIFTS) para o recrutador validar os turnos (E075)', async () => {
    await deliver(event('duvida', 'COMPLETED'));
    await deliver(event('duvida', 'ANALYZED', 'IN_DOUBT'));

    const [r04] = await instances('duvida', 'R04_ENCUADRE');
    expect(r04.ended_at).toBeNull();
    expect((await steps(r04.id)).map((s) => s.step_code)).toEqual(['S0', 'S0']);
    expect(await openSignals(r04.id)).toEqual(['VALIDATE_SHIFTS']);
  });

  it('NOT_QUALIFIED: a R04 encerra sem mensagem nem sinal (E077)', async () => {
    await deliver(event('reprovado', 'COMPLETED'));
    await deliver(event('reprovado', 'ANALYZED', 'NOT_QUALIFIED'));

    const [r04] = await instances('reprovado', 'R04_ENCUADRE');
    expect(r04.ended_at).not.toBeNull();
    expect(r04.end_reason).toBe('STOPPED_BY_EVENT');
    expect((await steps(r04.id)).map((s) => s.step_code)).toEqual(['S0', 'S0']);
    expect(await openSignals(r04.id)).toEqual([]);
  });
});
