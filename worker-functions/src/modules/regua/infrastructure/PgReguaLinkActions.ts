import type { Pool } from 'pg';
import type { LinkAction } from '../domain/actionToken';
import type { DeclineReason } from '../domain/regua01Invite';
import type { LinkActionOutcome, ReguaLinkActions } from '../application/actionPorts';
import type { ReguaRepository } from '../application/ports';
import { RegisterOptOutUseCase } from '../../notification/application/RegisterOptOutUseCase';

/**
 * Efeito do POST do link do e-mail (DF-21). Ligados aqui: baixa (DF-20, mesmo caso de uso do opt-out do WhatsApp,
 * `source='regua_email_link'`), motivo do declínio, `declinar` e `agendar` (o mesmo caso de uso da resposta do WhatsApp,
 * T055/T057). Sem o caso de uso injetado, `declinar` e `agendar` respondem UNAVAILABLE em vez de fingir efeito.
 */
export class PgReguaLinkActions implements ReguaLinkActions {
  private readonly optOut: RegisterOptOutUseCase;

  constructor(
    private readonly pool: Pool,
    private readonly repo: Pick<ReguaRepository, 'recordDeclineReason'>,
    private readonly reply?: {
      declineByStep(stepId: string): Promise<LinkActionOutcome>;
      slotByStep(stepId: string, choice: 1 | 2 | 3): Promise<LinkActionOutcome>;
    },
  ) {
    this.optOut = new RegisterOptOutUseCase(pool);
  }

  async run(stepId: string, action: LinkAction, input: { reason?: DeclineReason; slot?: 1 | 2 | 3 }): Promise<LinkActionOutcome> {
    if (action === 'declinar' && this.reply) return this.reply.declineByStep(stepId);
    if (action === 'agendar' && this.reply && input.slot) return this.reply.slotByStep(stepId, input.slot);
    if (action === 'declinar' || action === 'agendar') return 'UNAVAILABLE';
    const { rows } = await this.pool.query<{ worker_id: string; job_posting_id: string | null }>(
      `SELECT i.worker_id, i.job_posting_id FROM regua_steps s JOIN regua_instances i ON i.id = s.instance_id WHERE s.id = $1`,
      [stepId],
    );
    const inst = rows[0];
    if (!inst) return 'GONE';
    if (action === 'baixa') {
      const { rowCount } = await this.pool.query(
        `SELECT 1 FROM messaging_opt_out WHERE worker_id = $1 AND opted_in_at IS NULL`, [inst.worker_id],
      );
      if (rowCount) return 'ALREADY'; // 2º POST não reescreve opted_out_at/source
      const r = await this.optOut.execute({ workerId: inst.worker_id, reason: 'user_request', source: 'regua_email_link' });
      return r.ok ? 'DONE' : 'GONE';
    }
    if (!inst.job_posting_id || !input.reason) return 'GONE';
    return (await this.repo.recordDeclineReason(inst.worker_id, inst.job_posting_id, input.reason)) ? 'DONE' : 'ALREADY';
  }
}
