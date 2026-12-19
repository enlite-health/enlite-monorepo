// Adapter Postgres do localizador de respostas da régua (spec 123 DF-11). Só consulta: a decisão é do caso de uso.
import type { Pool } from 'pg';
import { generatePhoneCandidates } from '@shared/utils/phoneNormalization';
import type { ReguaReplyLocator, ReguaStepRef } from '../application/replyPorts';
import type { StepCode } from '../domain/types';

type Row = { step_id: string; instance_id: string; step_code: StepCode };
const toRef = (r: Row): ReguaStepRef => ({ stepId: r.step_id, instanceId: r.instance_id, stepCode: r.step_code });

export class PgReguaReplyLocator implements ReguaReplyLocator {
  constructor(private readonly pool: Pool) {}

  async bySid(twilioSid: string): Promise<ReguaStepRef | null> {
    const { rows } = await this.pool.query<Row>(
      `SELECT s.id AS step_id, s.instance_id, s.step_code
         FROM messaging_outbox o JOIN regua_steps s ON s.outbox_id = o.id
        WHERE o.twilio_sid = $1 LIMIT 1`,
      [twilioSid],
    );
    return rows[0] ? toRef(rows[0]) : null;
  }

  async awaitingByPhone(phone: string): Promise<ReguaStepRef[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT s.id AS step_id, s.instance_id, s.step_code
         FROM workers w
         JOIN regua_instances i ON i.worker_id = w.id
         JOIN regua_steps s ON s.instance_id = i.id AND s.medium = 'WHATSAPP' AND s.status = 'QUEUED'
        WHERE w.phone = ANY($1::text[]) AND w.merged_into_id IS NULL AND w.deleted_at IS NULL -- mesclado/apagado não responde (WorkerRepository)
          -- A R (pergunta do motivo) sai DEPOIS que o declínio fecha a instância, e o dígito digitado chega sem o SID citado:
          -- ela segue aguardando resposta por 48 h, até o motivo ser gravado.
          AND (i.ended_at IS NULL OR (s.step_code = 'R' AND i.ended_at > now() - interval '48 hours' AND NOT EXISTS (
                SELECT 1 FROM invite_decline_reasons r
                  JOIN worker_job_application_stage_history h ON h.id = r.stage_history_id
                  JOIN worker_job_applications a ON a.id = h.application_id
                 WHERE a.worker_id = i.worker_id AND a.job_posting_id = i.job_posting_id)))
        ORDER BY (i.ended_at IS NULL) DESC, i.started_at DESC, s.due_at DESC`,
      [generatePhoneCandidates(phone)], // `workers.phone` é gravado sem '+' (5491…); Twilio e Chatwoot mandam +54…, e o Chatwoot às vezes sem '+'
    );
    return rows.map(toRef);
  }

  async buttonsOf(stepId: string): Promise<{ label: string; payload: string }[]> {
    const { rows } = await this.pool.query<{ label: string; payload: string }>(
      `SELECT b->>'label' AS label, b->>'payload' AS payload
         FROM regua_steps s
         JOIN messaging_outbox o ON o.id = s.outbox_id
         JOIN message_templates t ON t.slug = o.template_slug
        CROSS JOIN LATERAL jsonb_array_elements(t.buttons) b
        WHERE s.id = $1`,
      [stepId],
    );
    return rows;
  }
}
