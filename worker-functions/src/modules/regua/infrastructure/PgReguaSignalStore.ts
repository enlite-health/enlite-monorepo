// Adapter Postgres dos sinais do recrutador (spec 123 DF-14, mig 621). Só persiste e consulta; a regra é do caso de uso.
import type { Pool } from 'pg';
import type { ReguaSignalRow, ReguaSignalStore, SignalResolution } from '../application/signalPorts';
import type { RecruiterSignalKind } from '../domain/types';

type SignalDb = {
  id: string; instance_id: string; worker_id: string; job_posting_id: string | null;
  kind: RecruiterSignalKind; opened_at: Date; resolved_at: Date | null;
};
const COLS = `s.id, s.instance_id, i.worker_id, i.job_posting_id, s.kind, s.opened_at, s.resolved_at`;
// Sinal visível no Kanban da vaga $1: o da instância da vaga, ou o da R02 (por AT, sem vaga) de AT que postulou nela.
const VISIBLE = `(i.job_posting_id = $1
  OR (i.job_posting_id IS NULL AND EXISTS (SELECT 1 FROM worker_job_applications a WHERE a.worker_id = i.worker_id AND a.job_posting_id = $1)))`;
const toRow = (r: SignalDb): ReguaSignalRow => ({
  id: r.id, instanceId: r.instance_id, workerId: r.worker_id, jobPostingId: r.job_posting_id,
  kind: r.kind, openedAt: r.opened_at, resolvedAt: r.resolved_at,
});

export class PgReguaSignalStore implements ReguaSignalStore {
  constructor(private readonly pool: Pick<Pool, 'query'>) {}

  async listOpenForVacancy(jobPostingId: string): Promise<ReguaSignalRow[]> {
    const { rows } = await this.pool.query<SignalDb>(
      `SELECT ${COLS} FROM regua_recruiter_signals s JOIN regua_instances i ON i.id = s.instance_id
        WHERE s.resolved_at IS NULL AND ${VISIBLE} ORDER BY s.opened_at, s.id`,
      [jobPostingId],
    );
    return rows.map(toRow);
  }

  async findForVacancy(signalId: string, jobPostingId: string): Promise<ReguaSignalRow | null> {
    const { rows } = await this.pool.query<SignalDb>(
      `SELECT ${COLS} FROM regua_recruiter_signals s JOIN regua_instances i ON i.id = s.instance_id
        WHERE s.id = $2 AND ${VISIBLE}`,
      [jobPostingId, signalId],
    );
    return rows[0] ? toRow(rows[0]) : null;
  }

  async resolve(signalId: string, resolution: SignalResolution, at: Date): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE regua_recruiter_signals SET resolved_at = $3, resolution = $2 WHERE id = $1 AND resolved_at IS NULL`,
      [signalId, resolution, at],
    );
    return (rowCount ?? 0) > 0;
  }

  async reopen(signalId: string): Promise<void> {
    // Se a máquina já abriu um sinal igual no lugar, o índice parcial (1 aberto por instância×tipo) já cobre a tarefa: não reabre.
    await this.pool.query(
      `UPDATE regua_recruiter_signals s SET resolved_at = NULL, resolution = NULL
        WHERE s.id = $1 AND s.resolved_at IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM regua_recruiter_signals o
                           WHERE o.instance_id = s.instance_id AND o.kind = s.kind AND o.resolved_at IS NULL)`,
      [signalId],
    );
  }
}
