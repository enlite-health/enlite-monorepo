/**
 * Spec 123 (régua de comunicação) T033 — PgReguaRepository contra Postgres real (mig 621).
 * Fixture sintética (e-mail de teste, sem nome/telefone). Sem canal externo: só Postgres.
 */
import { Pool } from 'pg';
import { PgReguaRepository } from '../../src/modules/regua/infrastructure/PgReguaRepository';
import type { StepSpec } from '../../src/modules/regua/domain/types';

const DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';

const TAG = 'regua-repo-qa';
const DAY = 86_400_000;

describe('PgReguaRepository (mig 621)', () => {
  let pool: Pool;
  let repo: PgReguaRepository;
  const workerIds: string[] = [];
  const postingIds: string[] = [];

  async function novoWorker(): Promise<string> {
    const n = `${TAG}-${Date.now()}-${workerIds.length}`;
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, country, timezone, status, occupation)
       VALUES ($1, $2, 'AR', 'America/Argentina/Buenos_Aires', 'REGISTERED', 'AT') RETURNING id`,
      [`uid-${n}`, `${n}@regua-repo.e2e`],
    );
    workerIds.push(rows[0].id);
    return rows[0].id;
  }

  async function novaVaga(titulo = `${TAG}-vaga`): Promise<string> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO job_postings (title, country) VALUES ($1, 'AR') RETURNING id`,
      [titulo],
    );
    postingIds.push(rows[0].id);
    return rows[0].id;
  }

  async function novaInstancia(regua: 'R01_INVITE' | 'R04_ENCUADRE' = 'R04_ENCUADRE') {
    const w = await novoWorker();
    const v = await novaVaga();
    const inst = await repo.openInstance({ regua, workerId: w, jobPostingId: v, startedAt: new Date(Date.now() - 3_600_000) });
    return { w, v, inst: inst! };
  }

  const step = (stepCode: StepSpec['stepCode'], dueInMin: number, extra: Partial<StepSpec> = {}): StepSpec => ({
    stepCode, medium: 'WHATSAPP', variant: 'NONE', dueAt: new Date(Date.now() + dueInMin * 60_000), ...extra,
  });

  async function statusOf(stepId: string): Promise<string> {
    const { rows } = await pool.query<{ status: string }>(`SELECT status FROM regua_steps WHERE id = $1`, [stepId]);
    return rows[0].status;
  }

  async function declinou(workerId: string, jobPostingId: string, diasAtras: number): Promise<void> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage)
       VALUES ($1, $2, 'REJECTED') RETURNING id`,
      [workerId, jobPostingId],
    );
    await pool.query(
      `INSERT INTO worker_job_application_stage_history
         (application_id, field_name, old_value, new_value, reason_category, created_at)
       VALUES ($1, 'application_funnel_stage', 'INVITED', 'REJECTED', 'WORKER_DECLINED', now() - ($2 || ' days')::interval)`,
      [rows[0].id, String(diasAtras)],
    );
  }

  beforeAll(() => {
    pool = new Pool({ connectionString: DATABASE_URL });
    repo = new PgReguaRepository(pool);
  });

  afterAll(async () => {
    if (workerIds.length) await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [workerIds]);
    if (postingIds.length) await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [postingIds]);
    await pool.end();
  });

  describe('instância', () => {
    it('abre, devolve null na 2ª aberta da mesma chave, lista as abertas e encerra', async () => {
      const { w, v, inst } = await novaInstancia();
      expect(inst).toMatchObject({ regua: 'R04_ENCUADRE', workerId: w, jobPostingId: v, endedAt: null, endReason: null });

      const segunda = await repo.openInstance({ regua: 'R04_ENCUADRE', workerId: w, jobPostingId: v, startedAt: new Date(Date.now() - 60_000) });
      expect(segunda).toBeNull();

      expect((await repo.findOpenInstances({ workerId: w, regua: 'R04_ENCUADRE', jobPostingId: v })).map((i) => i.id)).toEqual([inst.id]);
      expect(await repo.findOpenInstances({ workerId: w, regua: 'R01_INVITE' })).toEqual([]);

      await repo.endInstance(inst.id, 'STOPPED_BY_EVENT', new Date());
      expect(await repo.findOpenInstances({ workerId: w })).toEqual([]);
      // encerrada: a mesma chave pode abrir de novo
      const nova = await repo.openInstance({ regua: 'R04_ENCUADRE', workerId: w, jobPostingId: v, startedAt: new Date() });
      expect(nova).not.toBeNull();
    });

    it('R02 não tem vaga (jobPostingId null) e é única por worker', async () => {
      const w = await novoWorker();
      const a = await repo.openInstance({ regua: 'R02_PENDING_PROFILE', workerId: w, jobPostingId: null, startedAt: new Date(Date.now() - 1000) });
      expect(a).toMatchObject({ regua: 'R02_PENDING_PROFILE', jobPostingId: null });
      expect(await repo.openInstance({ regua: 'R02_PENDING_PROFILE', workerId: w, jobPostingId: null, startedAt: new Date() })).toBeNull();
    });
  });

  describe('passos', () => {
    it('agenda SCHEDULED; skipReason nasce SKIPPED; TIMER e offeredSlots persistem', async () => {
      const { inst } = await novaInstancia();
      const slots = [60, 120, 180].map((m) => new Date(Date.now() + m * 60_000));
      const rows = await repo.scheduleSteps(inst.id, [
        step('S0', 1),
        step('S2', 5, { variant: 'MULTI', offeredSlots: slots }),
        step('S4B', 6, { skipReason: 'NO_RECRUITER_CALENDAR' }),
        { stepCode: 'S2_END', medium: 'TIMER', variant: 'NONE', dueAt: new Date(Date.now() + DAY) },
      ]);
      const by = Object.fromEntries(rows.map((r) => [r.stepCode, r]));
      expect(rows).toHaveLength(4);
      expect(by.S0).toMatchObject({ status: 'SCHEDULED', skipReason: null, offeredSlots: null });
      expect(by.S2.offeredSlots?.map((d) => d.getTime())).toEqual(slots.map((d) => d.getTime()));
      expect(by.S2.variant).toBe('MULTI');
      expect(by.S4B).toMatchObject({ status: 'SKIPPED', skipReason: 'NO_RECRUITER_CALENDAR' });
      expect(by.S2_END).toMatchObject({ medium: 'TIMER', status: 'SCHEDULED' });
    });

    it('SUP-25: reagendar passo SCHEDULED atualiza o due_at', async () => {
      const { inst } = await novaInstancia();
      const [antes] = await repo.scheduleSteps(inst.id, [step('S0', 600)]);
      const novoDue = new Date(Date.now() + 5 * 60_000);
      const [depois] = await repo.scheduleSteps(inst.id, [step('S0', 5)]);
      expect(depois.id).toBe(antes.id);
      expect(Math.abs(depois.dueAt.getTime() - novoDue.getTime())).toBeLessThan(5_000);
      expect(depois.dueAt.getTime()).toBeLessThan(antes.dueAt.getTime());
    });

    it.each(['QUEUED', 'SKIPPED', 'CANCELLED', 'FIRED'] as const)(
      'SUP-25: passo %s nunca volta nem muda o due_at ao reagendar',
      async (alvo) => {
        const { inst } = await novaInstancia();
        const timer = alvo === 'FIRED';
        const spec: StepSpec = timer
          ? { stepCode: 'S2_END', medium: 'TIMER', variant: 'NONE', dueAt: new Date(Date.now() + 600 * 60_000) }
          : step('S0', 600);
        const [r] = await repo.scheduleSteps(inst.id, [spec]);
        if (alvo === 'QUEUED') await repo.markQueued(r.id, { outboxId: '00000000-0000-0000-0000-000000000001' });
        if (alvo === 'SKIPPED') await repo.markSkipped(r.id, 'OPT_OUT');
        if (alvo === 'CANCELLED') await repo.cancelSteps(inst.id, ['S0']);
        if (alvo === 'FIRED') await repo.markFired(r.id);
        expect(await statusOf(r.id)).toBe(alvo);

        const [again] = await repo.scheduleSteps(inst.id, [{ ...spec, dueAt: new Date(Date.now() + 5 * 60_000) }]);
        expect(again.status).toBe(alvo);
        expect(again.dueAt.getTime()).toBe(r.dueAt.getTime());
      },
    );

    it('cancelSteps só cancela SCHEDULED dos códigos pedidos', async () => {
      const { inst } = await novaInstancia();
      const [a, b, c] = await repo.scheduleSteps(inst.id, [step('S0', 10), step('S2', 20), step('S3', 30)]);
      await repo.markSkipped(a.id, 'OPT_OUT');
      await repo.cancelSteps(inst.id, ['S0', 'S2']);
      expect(await statusOf(a.id)).toBe('SKIPPED');
      expect(await statusOf(b.id)).toBe('CANCELLED');
      expect(await statusOf(c.id)).toBe('SCHEDULED');
    });

    it('markQueued grava outbox_id (WHATSAPP) ou email_message_id (EMAIL); getStep lê de volta', async () => {
      const { inst } = await novaInstancia();
      const [w, e] = await repo.scheduleSteps(inst.id, [step('S0', 1), { ...step('C0', 2), medium: 'EMAIL' }]);
      await repo.markQueued(w.id, { outboxId: '00000000-0000-0000-0000-0000000000aa' });
      await repo.markQueued(e.id, { emailMessageId: 'test-sink-abc' });
      expect((await repo.getStep(w.id))?.status).toBe('QUEUED');
      const { rows } = await pool.query(`SELECT outbox_id, email_message_id FROM regua_steps WHERE id = ANY($1::uuid[]) ORDER BY medium`, [[w.id, e.id]]);
      expect(rows).toEqual([
        { outbox_id: null, email_message_id: 'test-sink-abc' },
        { outbox_id: '00000000-0000-0000-0000-0000000000aa', email_message_id: null },
      ]);
      expect(await repo.getStep('00000000-0000-0000-0000-00000000dead')).toBeNull();
    });

    it('markSkipped só age em SCHEDULED (o 2º motivo não sobrescreve)', async () => {
      const { inst } = await novaInstancia();
      const [a] = await repo.scheduleSteps(inst.id, [step('S0', 1)]);
      await repo.markSkipped(a.id, 'OPT_OUT');
      await repo.markSkipped(a.id, 'OUTRO_MOTIVO');
      expect(await repo.getStep(a.id)).toMatchObject({ status: 'SKIPPED', skipReason: 'OPT_OUT' });
    });

    it('currentStep = SCHEDULED de menor due_at; null sem nenhum', async () => {
      const { inst } = await novaInstancia();
      expect(await repo.currentStep(inst.id)).toBeNull();
      const [, b] = await repo.scheduleSteps(inst.id, [step('S0', 50), step('S2', 10), step('S3', 30)]);
      expect((await repo.currentStep(inst.id))?.id).toBe(b.id);
      await repo.cancelSteps(inst.id, ['S2']);
      expect((await repo.currentStep(inst.id))?.stepCode).toBe('S3');
    });
  });

  describe('sinais', () => {
    it('openSignal é idempotente enquanto aberto (1 aberto por instância e tipo)', async () => {
      const { inst } = await novaInstancia();
      await repo.openSignal(inst.id, 'VALIDATE_SHIFTS', new Date());
      await repo.openSignal(inst.id, 'VALIDATE_SHIFTS', new Date());
      await repo.openSignal(inst.id, 'CALL_PROFILE', new Date());
      const { rows } = await pool.query(`SELECT kind FROM regua_recruiter_signals WHERE instance_id = $1 ORDER BY kind`, [inst.id]);
      expect(rows.map((r) => r.kind)).toEqual(['CALL_PROFILE', 'VALIDATE_SHIFTS']);
    });
  });

  describe('derivados', () => {
    it('listWorkerVacancies = vagas das postulações do worker', async () => {
      const w = await novoWorker();
      const v1 = await novaVaga(`${TAG}-v1`);
      const v2 = await novaVaga(`${TAG}-v2`);
      for (const v of [v1, v2]) {
        await pool.query(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage) VALUES ($1,$2,'INVITED')`, [w, v]);
      }
      const out = await repo.listWorkerVacancies(w);
      expect(out.map((r) => r.title).sort()).toEqual([`${TAG}-v1`, `${TAG}-v2`]);
      expect(await repo.listWorkerVacancies(await novoWorker())).toEqual([]);
    });

    it('listPendingPrescreeningVacancies = só postulações com pré-seleção pendente', async () => {
      const w = await novoWorker();
      // [titulo, etapa, source]: INVITED 'manual' = clicou em Postularse; INVITED sem 'manual' = convite do sistema.
      const casos: [string, string, string | null][] = [
        ['convite', 'INVITED', null], ['postulou', 'INVITED', 'manual'], ['pre', 'PRE_SCREENING', null],
        ['andamento', 'IN_PROGRESS', null], ['aprovado', 'QUALIFIED', null], ['rejeitado', 'REJECTED', null],
      ];
      for (const [t, s, src] of casos) {
        const v = await novaVaga(`${TAG}-${t}`);
        await pool.query(
          `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1,$2,$3,$4)`,
          [w, v, s, src],
        );
      }
      const out = await repo.listPendingPrescreeningVacancies(w);
      expect(out.map((r) => r.title).sort()).toEqual([`${TAG}-andamento`, `${TAG}-postulou`, `${TAG}-pre`]);
    });

    it('declinou < 30 d: acha a linha de 29 d e não acha as de 30,5 d e 31 d', async () => {
      const w29 = await novoWorker();
      const wMeio = await novoWorker(); // 30,5 d: dentro de uma janela de 31 d, fora da de 30 (pega janela errada)
      const w31 = await novoWorker();
      await declinou(w29, await novaVaga(), 29);
      await declinou(wMeio, await novaVaga(), 30.5);
      await declinou(w31, await novaVaga(), 31);
      const now = new Date();
      const achou = await repo.lastDeclinedAt(w29, now);
      expect(achou).not.toBeNull();
      expect(Math.round((now.getTime() - achou!.getTime()) / DAY)).toBe(29);
      expect(await repo.lastDeclinedAt(wMeio, now)).toBeNull();
      expect(await repo.lastDeclinedAt(w31, now)).toBeNull();
    });

    it('declinou ignora outro motivo e outro campo (só REJECTED + WORKER_DECLINED em application_funnel_stage)', async () => {
      const w = await novoWorker();
      const v = await novaVaga();
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage) VALUES ($1,$2,'REJECTED') RETURNING id`,
        [w, v],
      );
      await pool.query(
        `INSERT INTO worker_job_application_stage_history (application_id, field_name, old_value, new_value, reason_category)
         VALUES ($1,'application_funnel_stage','INVITED','REJECTED','DISTANCE')`,
        [rows[0].id],
      );
      expect(await repo.lastDeclinedAt(w, new Date())).toBeNull();
    });

    it('recordDeclineReason grava o motivo no declínio do par e é idempotente', async () => {
      const w = await novoWorker();
      const v = await novaVaga();
      expect(await repo.recordDeclineReason(w, v, 'HORARIO')).toBe(false); // sem declínio
      await declinou(w, v, 1);
      expect(await repo.recordDeclineReason(w, v, 'HORARIO')).toBe(true);
      expect(await repo.recordDeclineReason(w, v, 'OUTRO')).toBe(false);
      const { rows } = await pool.query(
        `SELECT r.reason FROM invite_decline_reasons r
           JOIN worker_job_application_stage_history h ON h.id = r.stage_history_id
           JOIN worker_job_applications a ON a.id = h.application_id WHERE a.worker_id = $1`,
        [w],
      );
      expect(rows).toEqual([{ reason: 'HORARIO' }]);
    });
  });
});
