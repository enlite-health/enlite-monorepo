import { Pool } from 'pg';
import { v4 as uuidv4 } from 'uuid';
import { IMessagingService } from '../domain/IMessagingService';
import { classifyMessagingFailureReason } from '../domain/messagingFailureReason';
import { logger, reportError } from '@shared/logging';
import { WorkerMessageAuditRepository, isWorkerStatusAtDispatch } from '@shared/messaging/WorkerMessageAuditRepository';
import { vacancyPrescreeningUrl } from '@shared/utils/vacancyUrls';
import { reminderRecipientGuardsSql } from './reminderRecipientGuards';
import { acquireDailyReminderLock } from './dailyReminderLock';
import type { IReminderPush, ReminderPushOutcome } from '../domain/ReminderPush';

export const PRESCREENING_REMINDER_SLUG = 'prescreening_incomplete_reminder';
const ACTOR = 'prescreening-service';

/** `whatsappAllowed` = aceite do aviso do chat (T615); ausente = false: sem aparelho e sem aceite não há canal. */
export interface SendPrescreeningReminderInput { sessionId: string; workerId: string; jobPostingId: string; whatsappAllowed?: boolean }
export type SendPrescreeningReminderResult =
  | { skipped: true; reason: 'template_not_approved' | 'is_test' | 'not_eligible' | 'already_sent_today' | 'no_channel' }
  | { skipped: false; status: 'sent' | 'failed'; channel: 'push' | 'whatsapp' };

// Texto fixo, es (voseo), sem nome nem dado clínico.
const PUSH_TITLE = 'Tu postulación te espera';
const PUSH_BODY = 'Retomá tu chat para terminar de postularte.';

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
    private readonly push?: IReminderPush,
  ) {}

  async execute(input: SendPrescreeningReminderInput): Promise<SendPrescreeningReminderResult> {
    const { sessionId, workerId, jobPostingId, whatsappAllowed = false } = input;
    const log = logger.child({ useCase: 'SendPrescreeningReminder', sessionId, workerId, jobPostingId });

    // Motivo distinto só para is_test (a spec prova o lembrete em prd por skipped(is_test)); a guarda segue dona de is_test em reminderRecipientGuardsSql.
    const t = await this.db.query<{ is_test: boolean }>(`SELECT COALESCE(is_test, false) AS is_test FROM workers WHERE id = $1`, [workerId]);
    if (t.rows[0]?.is_test) return { skipped: true, reason: 'is_test' };

    const tpl = await this.db.query<{ content_sid: string | null }>(
      `SELECT content_sid FROM message_templates WHERE slug = $1 AND is_active = true LIMIT 1`,
      [PRESCREENING_REMINDER_SLUG],
    );
    const waPossible = whatsappAllowed && !!tpl.rows[0]?.content_sid;

    const elig = await this.db.query<{ status: string | null; phone: string }>(
      `SELECT w.status AS status, w.phone AS phone FROM workers w
        WHERE w.id = $1 AND w.phone IS NOT NULL AND w.phone <> ''
          AND ${reminderRecipientGuardsSql()}`,
      [workerId],
    );
    const row = elig.rows[0];
    if (!row) return { skipped: true, reason: 'not_eligible' };

    // Nome ANTES da trava: se KMS/token lançar, nada foi tomado e o retry do Cloud Task envia.
    const vars = waPossible ? await this.resolveName(workerId) : null;

    const batchId = uuidv4();
    if (!(await acquireDailyReminderLock(this.db, workerId, PRESCREENING_REMINDER_SLUG, batchId))) return { skipped: true, reason: 'already_sent_today' };

    // Push no app primeiro (decisão 10 de 14/12): sem custo de template, não depende do aceite do aviso.
    let pushOutcome: ReminderPushOutcome = 'no_device';
    if (this.push) {
      try {
        pushOutcome = await this.push.sendToActiveDevice(workerId, { title: PUSH_TITLE, body: PUSH_BODY, url: vacancyPrescreeningUrl(jobPostingId) });
      } catch (err) {
        await this.releaseLock(workerId, batchId);
        throw err;
      }
    }
    if (pushOutcome === 'sent' || (pushOutcome === 'failed' && !waPossible)) {
      const status = pushOutcome === 'sent' ? 'sent' : 'failed';
      await this.setState(workerId, status, batchId);
      return { skipped: false, status, channel: 'push' };
    }
    if (!waPossible) {
      // Sem aparelho e sem WhatsApp permitido: nada foi enviado, a trava não pode ficar.
      await this.releaseLock(workerId, batchId);
      // Falha transitória do push e nenhum outro canal: o lembrete do dia se perderia. Erro => 500 => o Cloud Task repete.
      if (pushOutcome === 'transient') throw new Error('reminder_push_transient_failure');
      return { skipped: true, reason: whatsappAllowed ? 'template_not_approved' : 'no_channel' };
    }

    let sendResult;
    try {
      sendResult = await this.messaging.sendWhatsApp({
        to: row.phone,
        templateSlug: PRESCREENING_REMINDER_SLUG,
        variables: { ...vars!, vacancy_link: vacancyPrescreeningUrl(jobPostingId) },
        channel: 'twilio',
      });
    } catch (err) {
      // Lançou depois da trava: remove a linha 'pending' (a guarda barra por qualquer linha do dia) para o retry poder enviar.
      await this.releaseLock(workerId, batchId);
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
    await this.setState(workerId, status, batchId);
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
    return { skipped: false, status, channel: 'whatsapp' };
  }

  private async releaseLock(workerId: string, batchId: string): Promise<void> {
    try {
      await this.db.query(`DELETE FROM worker_reminder_state WHERE worker_id = $1 AND template_slug = $2 AND sent_date = CURRENT_DATE AND batch_id = $3`, [workerId, PRESCREENING_REMINDER_SLUG, batchId]);
    } catch (err) {
      // Linha 'pending' órfã bloquearia o retry do dia: não engolir. Propaga (o Cloud Task repete) depois de reportar.
      reportError(err instanceof Error ? err : new Error(String(err)), { source: 'SendPrescreeningReminder:releaseLock', workerId, batchId });
      throw err;
    }
  }

  private async setState(workerId: string, status: 'sent' | 'failed', batchId: string): Promise<void> {
    await this.db
      .query(`UPDATE worker_reminder_state SET status = $1, updated_at = NOW() WHERE worker_id = $2 AND template_slug = $3 AND sent_date = CURRENT_DATE`, [status, workerId, PRESCREENING_REMINDER_SLUG])
      .catch((err: unknown) => reportError(err instanceof Error ? err : new Error(String(err)), { source: 'SendPrescreeningReminder:updateState', workerId, batchId }));
  }
}
