import type { Pool } from 'pg';
import { loggingAls } from '../../../shared/logging';
import type { CloudTasksClient } from '../../../shared/events/CloudTasksClient';
import type { ReportError, ReguaOutbox } from '../application/ports';

const WHATSAPP_PACED_QUEUE = process.env.WHATSAPP_PACED_QUEUE ?? 'whatsapp-paced';

/**
 * Linha em `messaging_outbox` (mesmo INSERT do VacancyAutoInviteHandler). Opt-out e `is_test` são do OutboxProcessor;
 * o slug `regua_*` o faz sair sempre pela Twilio (SUP-15). O nome vai como token, nunca em claro.
 */
export class PgReguaOutbox implements ReguaOutbox {
  constructor(
    private readonly pool: Pool,
    private readonly tasks: Pick<CloudTasksClient, 'schedule'>,
    private readonly reportError: ReportError,
  ) {}

  async enqueue(input: { workerId: string; jobPostingId: string | null; templateSlug: string; variables: Record<string, string> }): Promise<{ outboxId: string }> {
    const { rows: [row] } = await this.pool.query<{ id: string }>(
      `INSERT INTO messaging_outbox (worker_id, job_posting_id, template_slug, variables, status, attempts, trace_id)
       VALUES ($1, $2, $3, $4::jsonb, 'pending', 0, $5) RETURNING id`,
      [input.workerId, input.jobPostingId, input.templateSlug, JSON.stringify(input.variables), loggingAls.getStore()?.traceId ?? null],
    );
    try {
      await this.tasks.schedule({ queue: WHATSAPP_PACED_QUEUE, url: '/api/internal/outbox/process-paced', body: { outboxId: row.id } });
    } catch (err) {
      // A linha já existe: falhar aqui re-tentaria o passo e duplicaria a mensagem. O sweep do outbox (5 min) a envia.
      const failure = new Error('ReguaOutboxScheduleFailed');
      failure.name = err instanceof Error ? err.name : 'Error';
      this.reportError(failure, { source: 'PgReguaOutbox:schedule', outboxId: row.id });
    }
    return { outboxId: row.id };
  }
}
