import { Pool } from 'pg';
import { v4 as uuidv4 } from 'uuid';
import { IMessagingService } from '../domain/IMessagingService';
import { classifyMessagingFailureReason } from '../domain/messagingFailureReason';
import { logger, reportError } from '@shared/logging';
import { WorkerMessageAuditRepository, isWorkerStatusAtDispatch } from '@shared/messaging/WorkerMessageAuditRepository';
import { vacancyPrescreeningUrl } from '@shared/utils/vacancyUrls';
import { reminderRecipientGuardsSql } from './reminderRecipientGuards';

export const PRESCREENING_REMINDER_SLUG = 'prescreening_incomplete_reminder';
const ACTOR = 'prescreening-service';

export interface SendPrescreeningReminderInput { sessionId: string; workerId: string; jobPostingId: string }
export type SendPrescreeningReminderResult =
  | { skipped: true; reason: 'template_not_approved' | 'is_test' | 'not_eligible' | 'already_sent_today' }
  | { skipped: false; status: 'sent' | 'failed' };

/** Devolve as variáveis do template com o NOME já resolvido (a aplicação não conhece KMS/token). */
export type ReminderNameResolver = (workerId: string) => Promise<{ worker_name: string }>;

/**
 * Lembrete do pré-screening do chat novo (spec 120 §9.3). O serviço decide "incompleta"; aqui se decide "pode receber":
 * guardas únicas com o T9 + trava worker_reminder_state (1 por prestador por dia). Sempre Twilio, sempre template oficial.
 * Nunca loga telefone/nome: só ids.
 */
export class SendPrescreeningReminderUseCase {
  private readonly auditRepo = new WorkerMessageAuditRepository();

  constructor(
    private readonly db: Pool,
    private readonly messaging: IMessagingService,
    private readonly resolveName: ReminderNameResolver,
  ) {}

  async execute(input: SendPrescreeningReminderInput): Promise<SendPrescreeningReminderResult> {
    const { sessionId, workerId, jobPostingId } = input;
    const log = logger.child({ useCase: 'SendPrescreeningReminder', sessionId, workerId, jobPostingId });

    // Motivo distinto só para is_test (a spec prova o lembrete em prd por skipped(is_test)); a guarda segue dona de is_test em reminderRecipientGuardsSql.
    const t = await this.db.query<{ is_test: boolean }>(`SELECT COALESCE(is_test, false) AS is_test FROM workers WHERE id = $1`, [workerId]);
    if (t.rows[0]?.is_test) return { skipped: true, reason: 'is_test' };

    const tpl = await this.db.query<{ content_sid: string | null }>(
      `SELECT content_sid FROM message_templates WHERE slug = $1 AND is_active = true LIMIT 1`,
      [PRESCREENING_REMINDER_SLUG],
    );
    if (!tpl.rows[0]?.content_sid) return { skipped: true, reason: 'template_not_approved' };

    const elig = await this.db.query<{ status: string | null; phone: string }>(
      `SELECT w.status AS status, w.phone AS phone FROM workers w
        WHERE w.id = $1 AND w.phone IS NOT NULL AND w.phone <> ''
          AND ${reminderRecipientGuardsSql()}`,
      [workerId],
    );
    const row = elig.rows[0];
    if (!row) return { skipped: true, reason: 'not_eligible' };

    // Nome ANTES da trava: se KMS/token lançar, nada foi tomado e o retry do Cloud Task envia.
    const vars = await this.resolveName(workerId);

    const batchId = uuidv4();
    const lock = await this.db.query(
      `INSERT INTO worker_reminder_state (worker_id, template_slug, sent_date, status, batch_id)
       VALUES ($1, $2, CURRENT_DATE, 'pending', $3)
       ON CONFLICT (worker_id, template_slug, sent_date) DO NOTHING
       RETURNING worker_id`,
      [workerId, PRESCREENING_REMINDER_SLUG, batchId],
    );
    if (lock.rows.length === 0) return { skipped: true, reason: 'already_sent_today' };

    let sendResult;
    try {
      sendResult = await this.messaging.sendWhatsApp({
        to: row.phone,
        templateSlug: PRESCREENING_REMINDER_SLUG,
        variables: { ...vars, vacancy_link: vacancyPrescreeningUrl(jobPostingId) },
        channel: 'twilio',
      });
    } catch (err) {
      // Lançou depois da trava: remove a linha 'pending' (a guarda barra por qualquer linha do dia) para o retry poder enviar.
      await this.db
        .query(`DELETE FROM worker_reminder_state WHERE worker_id = $1 AND template_slug = $2 AND sent_date = CURRENT_DATE AND batch_id = $3`, [workerId, PRESCREENING_REMINDER_SLUG, batchId])
        .catch(() => undefined);
      throw err;
    }
    const ok = sendResult.isSuccess;
    const status = ok ? 'sent' : 'failed';
    const externalId = ok ? sendResult.getValue()!.externalId : null;
    const errorMsg = sendResult.isFailure ? (sendResult.error ?? null) : null;
    if (!ok) log.warn({ msg: 'Falha ao enviar lembrete de pré-screening' });

    const swallow = (source: string) => (err: unknown) => {
      const e = err instanceof Error ? err : new Error(String(err));
      reportError(e, { source: `SendPrescreeningReminder:${source}`, workerId, batchId });
    };
    await this.db
      .query(`UPDATE worker_reminder_state SET status = $1, updated_at = NOW() WHERE worker_id = $2 AND template_slug = $3 AND sent_date = CURRENT_DATE`, [status, workerId, PRESCREENING_REMINDER_SLUG])
      .catch(swallow('updateState'));
    // phone = NULL sempre (mesma regra do T9, migration 475).
    await this.db
      .query(
        `INSERT INTO whatsapp_bulk_dispatch_logs (worker_id, triggered_by, phone, template_slug, status, twilio_sid, error_message, batch_id, source)
         VALUES ($1, $2, NULL, $3, $4, $5, $6, $7, 'bulk')`,
        [workerId, ACTOR, PRESCREENING_REMINDER_SLUG, ok ? 'sent' : 'error', externalId, errorMsg, batchId],
      )
      .catch(swallow('log'));
    await this.auditRepo.record(this.db, {
      workerId,
      templateSlug: PRESCREENING_REMINDER_SLUG,
      channel: 'twilio',
      source: 'bulk',
      actorUid: ACTOR,
      workerStatusAtDispatch: isWorkerStatusAtDispatch(row.status) ? row.status : null,
      outcome: status,
      skipReason: errorMsg ? classifyMessagingFailureReason(errorMsg) : null, // código estável, nunca o texto cru (pode ter telefone)
    });
    return { skipped: false, status };
  }
}
