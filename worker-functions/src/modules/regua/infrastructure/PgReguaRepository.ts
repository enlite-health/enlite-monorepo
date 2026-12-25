// Adapter Postgres da régua (spec 123 §9.2, mig 621). Só persiste e consulta: nenhuma regra da régua mora aqui.
import type { Pool } from 'pg';
import type { ReguaInstanceRow, ReguaRepository, ReguaStepRow, WorkerVacancyRow } from '../application/ports';
import { DECLINE_COOLDOWN_DAYS } from '../domain/canReceive';
import type { DeclineReason } from '../domain/regua01Invite';
import type {
  EndReason, Medium, RecruiterSignalKind, ReguaKind, StepCode, StepSpec, StepStatus, Variant,
} from '../domain/types';

type InstanceDb = {
  id: string; regua: ReguaKind; worker_id: string; job_posting_id: string | null;
  started_at: Date; ended_at: Date | null; end_reason: EndReason | null;
};
type StepDb = {
  id: string; instance_id: string; step_code: StepCode; medium: Medium; variant: Variant;
  due_at: Date; status: StepStatus; skip_reason: string | null; offered_slots: Date[] | null;
};

const INSTANCE_COLS = 'id, regua, worker_id, job_posting_id, started_at, ended_at, end_reason';
const STEP_COLS = 'id, instance_id, step_code, medium, variant, due_at, status, skip_reason, offered_slots';

// Declínio = trilha do funil que foi para REJECTED por WORKER_DECLINED (mig 169:40, 478:30-62).
const DECLINE_FILTER = `h.field_name = 'application_funnel_stage' AND h.new_value = 'REJECTED' AND h.reason_category = 'WORKER_DECLINED'`;

const toInstance = (r: InstanceDb): ReguaInstanceRow => ({
  id: r.id, regua: r.regua, workerId: r.worker_id, jobPostingId: r.job_posting_id,
  startedAt: r.started_at, endedAt: r.ended_at, endReason: r.end_reason,
});
const toStep = (r: StepDb): ReguaStepRow => ({
  id: r.id, instanceId: r.instance_id, stepCode: r.step_code, medium: r.medium, variant: r.variant,
  dueAt: r.due_at, status: r.status, skipReason: r.skip_reason, offeredSlots: r.offered_slots,
});

export class PgReguaRepository implements ReguaRepository {
  constructor(private readonly pool: Pool) {}

  async openInstance(input: { regua: ReguaKind; workerId: string; jobPostingId: string | null; startedAt: Date }): Promise<ReguaInstanceRow | null> {
    // DO NOTHING sem alvo também cobre as EXCLUDE (23P01) de 1 aberta por chave.
    const { rows } = await this.pool.query<InstanceDb>(
      `INSERT INTO regua_instances (regua, worker_id, job_posting_id, started_at)
       VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING ${INSTANCE_COLS}`,
      [input.regua, input.workerId, input.jobPostingId, input.startedAt],
    );
    return rows[0] ? toInstance(rows[0]) : null;
  }

  async findOpenInstances(filter: { workerId: string; regua?: ReguaKind; jobPostingId?: string | null }): Promise<ReguaInstanceRow[]> {
    const { rows } = await this.pool.query<InstanceDb>(
      `SELECT ${INSTANCE_COLS} FROM regua_instances
        WHERE worker_id = $1 AND ended_at IS NULL
          AND ($2::text IS NULL OR regua = $2)
          AND ($3::boolean IS FALSE OR job_posting_id IS NOT DISTINCT FROM $4::uuid)
        ORDER BY started_at`,
      [filter.workerId, filter.regua ?? null, filter.jobPostingId !== undefined, filter.jobPostingId ?? null],
    );
    return rows.map(toInstance);
  }

  async findOpenInstancesByVacancy(regua: ReguaKind, jobPostingId: string): Promise<ReguaInstanceRow[]> {
    const { rows } = await this.pool.query<InstanceDb>(
      `SELECT ${INSTANCE_COLS} FROM regua_instances WHERE regua = $1 AND job_posting_id = $2 AND ended_at IS NULL ORDER BY started_at`,
      [regua, jobPostingId],
    );
    return rows.map(toInstance);
  }
  async getInstance(instanceId: string): Promise<ReguaInstanceRow | null> {
    const { rows } = await this.pool.query<InstanceDb>(`SELECT ${INSTANCE_COLS} FROM regua_instances WHERE id = $1`, [instanceId]);
    return rows[0] ? toInstance(rows[0]) : null;
  }

  async endInstance(instanceId: string, reason: EndReason, endedAt: Date): Promise<void> {
    await this.pool.query(
      `UPDATE regua_instances SET ended_at = $3, end_reason = $2 WHERE id = $1 AND ended_at IS NULL`,
      [instanceId, reason, endedAt],
    );
  }

  async scheduleSteps(instanceId: string, steps: StepSpec[]): Promise<ReguaStepRow[]> {
    if (!steps.length) return [];
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const s of steps) {
        // SUP-25: passo que já saiu de SCHEDULED nunca volta; o WHERE faz o conflito não tocar nele.
        await client.query(
          `INSERT INTO regua_steps (instance_id, step_code, medium, variant, due_at, status, skip_reason, offered_slots)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz[])
           ON CONFLICT (instance_id, step_code, medium)
           DO UPDATE SET due_at = EXCLUDED.due_at WHERE regua_steps.status = 'SCHEDULED'`,
          [instanceId, s.stepCode, s.medium, s.variant, s.dueAt, s.skipReason ? 'SKIPPED' : 'SCHEDULED', s.skipReason ?? null, s.offeredSlots ?? null],
        );
      }
      const { rows } = await client.query<StepDb>(
        `SELECT ${STEP_COLS} FROM regua_steps
          WHERE instance_id = $1 AND (step_code, medium) IN (SELECT * FROM unnest($2::text[], $3::text[]))`,
        [instanceId, steps.map((s) => s.stepCode), steps.map((s) => s.medium)],
      );
      await client.query('COMMIT');
      const byKey = new Map(rows.map((r) => [`${r.step_code}|${r.medium}`, toStep(r)]));
      return steps.map((s) => byKey.get(`${s.stepCode}|${s.medium}`)!);
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  async cancelSteps(instanceId: string, codes: StepCode[]): Promise<void> {
    if (!codes.length) return;
    await this.pool.query(
      `UPDATE regua_steps SET status = 'CANCELLED'
        WHERE instance_id = $1 AND step_code = ANY($2::text[]) AND status = 'SCHEDULED'`,
      [instanceId, codes],
    );
  }

  async getStep(stepId: string): Promise<ReguaStepRow | null> {
    const { rows } = await this.pool.query<StepDb>(`SELECT ${STEP_COLS} FROM regua_steps WHERE id = $1`, [stepId]);
    return rows[0] ? toStep(rows[0]) : null;
  }

  async listSteps(instanceId: string): Promise<ReguaStepRow[]> {
    const { rows } = await this.pool.query<StepDb>(
      `SELECT ${STEP_COLS} FROM regua_steps WHERE instance_id = $1 ORDER BY due_at, step_code, medium`,
      [instanceId],
    );
    return rows.map(toStep);
  }

  async markQueued(stepId: string, ref: { outboxId?: string; emailMessageId?: string }): Promise<void> {
    await this.pool.query(
      `UPDATE regua_steps SET status = 'QUEUED', outbox_id = $2, email_message_id = $3
        WHERE id = $1 AND status = 'SCHEDULED'`,
      [stepId, ref.outboxId ?? null, ref.emailMessageId ?? null],
    );
  }

  async markSkipped(stepId: string, skipReason: string): Promise<void> {
    await this.pool.query(
      `UPDATE regua_steps SET status = 'SKIPPED', skip_reason = $2 WHERE id = $1 AND status = 'SCHEDULED'`,
      [stepId, skipReason],
    );
  }

  async markFired(stepId: string): Promise<void> {
    await this.pool.query(`UPDATE regua_steps SET status = 'FIRED' WHERE id = $1 AND status = 'SCHEDULED'`, [stepId]);
  }

  async currentStep(instanceId: string): Promise<ReguaStepRow | null> {
    const { rows } = await this.pool.query<StepDb>(
      `SELECT ${STEP_COLS} FROM regua_steps WHERE instance_id = $1 AND status = 'SCHEDULED' ORDER BY due_at LIMIT 1`,
      [instanceId],
    );
    return rows[0] ? toStep(rows[0]) : null;
  }

  async openSignal(instanceId: string, kind: RecruiterSignalKind, openedAt: Date): Promise<void> {
    await this.pool.query(
      `INSERT INTO regua_recruiter_signals (instance_id, kind, opened_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [instanceId, kind, openedAt],
    );
  }

  async signalKinds(instanceId: string): Promise<RecruiterSignalKind[]> {
    const { rows } = await this.pool.query<{ kind: RecruiterSignalKind }>(
      `SELECT DISTINCT kind FROM regua_recruiter_signals WHERE instance_id = $1`,
      [instanceId],
    );
    return rows.map((r) => r.kind);
  }

  async listWorkerVacancies(workerId: string): Promise<WorkerVacancyRow[]> {
    const { rows } = await this.pool.query<{ job_posting_id: string; title: string }>(
      `SELECT a.job_posting_id, p.title FROM worker_job_applications a
         JOIN job_postings p ON p.id = a.job_posting_id
        WHERE a.worker_id = $1 ORDER BY a.applied_at, a.id`,
      [workerId],
    );
    return rows.map((r) => ({ jobPostingId: r.job_posting_id, title: r.title }));
  }

  async listPendingPrescreeningVacancies(workerId: string): Promise<WorkerVacancyRow[]> {
    // Postulou = INVITED com source 'manual' (clicou em Postularse antes do Talentum) ou já na pré-seleção.
    // Convite do sistema (INVITED sem 'manual') não é postulação; QUALIFIED/REJECTED/SELECTED já passaram dela.
    const { rows } = await this.pool.query<{ job_posting_id: string; title: string }>(
      `SELECT a.job_posting_id, p.title FROM worker_job_applications a
         JOIN job_postings p ON p.id = a.job_posting_id
        WHERE a.worker_id = $1 AND (a.application_funnel_stage IN ('PRE_SCREENING', 'IN_PROGRESS')
               OR (a.application_funnel_stage = 'INVITED' AND a.source = 'manual'))
        ORDER BY a.applied_at, a.id`,
      [workerId],
    );
    return rows.map((r) => ({ jobPostingId: r.job_posting_id, title: r.title }));
  }

  async lastDeclinedAt(workerId: string, now: Date): Promise<Date | null> {
    const { rows } = await this.pool.query<{ at: Date | null }>(
      `SELECT max(h.created_at) AS at
         FROM worker_job_application_stage_history h
         JOIN worker_job_applications a ON a.id = h.application_id
        WHERE a.worker_id = $1 AND ${DECLINE_FILTER}
          AND h.created_at > $2::timestamptz - make_interval(days => $3)`,
      [workerId, now, DECLINE_COOLDOWN_DAYS],
    );
    return rows[0]?.at ?? null;
  }

  async recordDeclineReason(workerId: string, jobPostingId: string, reason: DeclineReason): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `INSERT INTO invite_decline_reasons (stage_history_id, reason)
       SELECT h.id, $3 FROM worker_job_application_stage_history h
         JOIN worker_job_applications a ON a.id = h.application_id
        WHERE a.worker_id = $1 AND a.job_posting_id = $2 AND ${DECLINE_FILTER}
        ORDER BY h.created_at DESC LIMIT 1
       ON CONFLICT (stage_history_id) DO NOTHING`,
      [workerId, jobPostingId, reason],
    );
    return (rowCount ?? 0) > 0;
  }
}
