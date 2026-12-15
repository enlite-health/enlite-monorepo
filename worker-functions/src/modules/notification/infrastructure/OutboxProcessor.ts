import { Pool } from 'pg';
import { v4 as uuidv4 } from 'uuid';
import { IMessagingService } from '../domain/IMessagingService';
import { KMSEncryptionService } from '@shared/security/KMSEncryptionService';
import { TokenService } from './TokenService';
import { PERISKOPE_PAUSED_ERROR } from './RoutingMessagingService';
import { loggingAls, logger, reportError } from '@shared/logging';
import { optedOutExistsSql } from '@shared/database/messagingOptOutFilter';
import { outboxDueAtSql, staleSendingSql } from '@shared/database/outboxStateSql';
import {
  MAX_PENDING_AGE_DAYS,
  PROVIDER_NO_RESPONSE_ERROR,
  SWEEP_BATCH_SIZE,
  SWEEP_GRACE_MINUTES,
  UNKNOWN_OUTCOME_CRASH,
  UNKNOWN_OUTCOME_NO_RESPONSE,
} from '../domain/outboxOutcome';
import { deliveryPhoneOf } from '@shared/messaging/deliveryPhone';
import { VACANCY_INVITE_CHANNEL, VACANCY_INVITE_TEMPLATE_SLUGS } from '../application/VacancyInviteGuard';

const MAX_ATTEMPTS = 3;
/** Espaço mínimo entre dois envios do sweep (DF-3): 25 × (2 s + envio) cabe no deadline do Scheduler. */
const SWEEP_PACING_MS = 2000;

const OUTBOX_COLUMNS = 'id, worker_id, job_posting_id, template_slug, variables, attempts, trace_id';

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface OutboxRow {
  id: string;
  worker_id: string;
  job_posting_id: string | null;
  template_slug: string;
  variables: Record<string, string>;
  attempts: number;
  trace_id: string | null;
}

/**
 * Processa registros pending em messaging_outbox, enviando via IMessagingService.
 *
 * Dois modos de execução:
 *   - processById(outboxId): processa 1 mensagem (chamado via Pub/Sub push)
 *   - processBatch(): processa batch de pending (safety net via Cloud Scheduler)
 *
 * Estratégia de retry: máximo MAX_ATTEMPTS tentativas por mensagem.
 * Após MAX_ATTEMPTS falhas consecutivas, o registro fica com status='failed'.
 */
export class OutboxProcessor {
  private encryptionService: KMSEncryptionService;
  private tokenService: TokenService;

  constructor(
    private readonly messaging: IMessagingService,
    private readonly db: Pool,
    private readonly sleep: (ms: number) => Promise<void> = defaultSleep,
  ) {
    this.encryptionService = new KMSEncryptionService();
    this.tokenService = new TokenService(db);
  }

  /**
   * Processa uma única mensagem pelo ID (chamado via Pub/Sub push).
   * Retorna silenciosamente se a mensagem não existir ou já foi processada.
   */
  async processById(outboxId: string): Promise<void> {
    // DF-1: reserva atômica pending → sending. O UPDATE ... WHERE status='pending' é atômico por linha:
    // a 2ª entrega (Cloud Tasks é at-least-once) não acha `pending` e não chega ao provedor.
    // TD-024: filtro de idade também aqui — ID de row stale não é processado.
    const result = await this.db.query<OutboxRow>(
      `UPDATE messaging_outbox
       SET status = 'sending', processed_at = NOW()
       WHERE id = $1
         AND status = 'pending'
         AND attempts < $2
         AND created_at > NOW() - ($3::text || ' days')::interval
       RETURNING ${OUTBOX_COLUMNS}`,
      [outboxId, MAX_ATTEMPTS, MAX_PENDING_AGE_DAYS],
    );
    if (result.rows.length === 0) {
      logger.info({ outboxId }, 'outbox.claim.lost');
      return;
    }
    const row = result.rows[0];
    await loggingAls.run(
      { traceId: row.trace_id ?? uuidv4(), workerId: row.worker_id },
      () => this.processOne(row),
    );
  }

  /** Processa um batch de registros pending (rede de segurança). Pode ser chamado diretamente nos testes. */
  async processBatch(): Promise<void> {
    // TD-023: auto-expire stale pending antes de processar (defesa contra
    // mensagens que ficaram presas por dias/semanas e perderam relevância).
    await this.markStalePendingAsFailed();

    const rows = await this.fetchPending();
    if (rows.length === 0) return;

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (i > 0) await this.sleep(SWEEP_PACING_MS);
      try {
        await loggingAls.run(
          { traceId: row.trace_id ?? uuidv4(), workerId: row.worker_id },
          () => this.processOne(row),
        );
      } catch (err: unknown) {
        // As linhas seguintes do lote já foram reservadas: abortar o laço as deixaria em `sending`.
        // A linha com erro já foi tratada por processOne (solta antes do provedor, ou segue `sending` depois dele).
        logger.warn(
          { outboxId: row.id, errorName: err instanceof Error ? err.name : 'unknown' },
          'outbox.sweep.row_failed',
        );
      }
    }
  }

  /**
   * Marca como 'failed' qualquer outbox row em 'pending' há mais de
   * MAX_PENDING_AGE_DAYS dias. Previne re-envio de mensagens stale quando
   * o sweep roda após período de inatividade do processor.
   */
  private async markStalePendingAsFailed(): Promise<void> {
    const result = await this.db.query<{ id: string }>(
      `UPDATE messaging_outbox
       SET status = 'failed',
           error = 'auto-failed: pending exceeded ' || $1::text || ' days',
           processed_at = NOW()
       WHERE status = 'pending'
         AND created_at < NOW() - ($1::text || ' days')::interval
       RETURNING id`,
      [MAX_PENDING_AGE_DAYS],
    );
    if (result.rowCount && result.rowCount > 0) {
      logger.warn(
        { count: result.rowCount, maxAgeDays: MAX_PENDING_AGE_DAYS },
        'OutboxProcessor: stale pending rows auto-failed',
      );
    }

    // DF-7: `sending` há mais de STALE_SENDING_MINUTES = o processo pode ter morrido entre o provedor e o
    // UPDATE final. Nunca volta a `pending`: o envio pode ter saído.
    const crashed = await this.db.query<{ id: string }>(
      `UPDATE messaging_outbox m
       SET status = 'failed',
           error = $1,
           processed_at = NOW()
       WHERE ${staleSendingSql('m')}
       RETURNING m.id`,
      [UNKNOWN_OUTCOME_CRASH],
    );
    if (crashed.rowCount && crashed.rowCount > 0) {
      logger.warn({ count: crashed.rowCount }, 'OutboxProcessor: stale sending rows auto-failed (unknown outcome)');
    }
  }

  private async fetchPending(): Promise<OutboxRow[]> {
    // DF-2: reserva em lote. SKIP LOCKED: duas varreduras simultâneas não pegam a mesma linha.
    // Só pega `pending` com mais de SWEEP_GRACE_MINUTES: abaixo disso a Cloud Task do automático ainda é a dona.
    // TD-024: nunca processar rows muito velhas, mesmo se markStalePendingAsFailed não rodou.
    const result = await this.db.query<OutboxRow>(
      `UPDATE messaging_outbox
       SET status = 'sending', processed_at = NOW()
       WHERE id IN (
         SELECT mo.id FROM messaging_outbox mo
         WHERE mo.status = 'pending'
           AND mo.attempts < $1
           AND mo.created_at > NOW() - ($3::text || ' days')::interval
           AND ${outboxDueAtSql('mo')} < NOW() - (${SWEEP_GRACE_MINUTES} * INTERVAL '1 minute')
         ORDER BY mo.created_at
         LIMIT $2
         FOR UPDATE SKIP LOCKED
       )
       RETURNING ${OUTBOX_COLUMNS}`,
      [MAX_ATTEMPTS, SWEEP_BATCH_SIZE, MAX_PENDING_AGE_DAYS],
    );
    return result.rows;
  }

  /**
   * Fecha o processamento de uma linha já reservada (`sending`).
   * DF-5: exceção ANTES do provedor devolve a linha (attempts+1; `failed` se for a última) e relança, para a
   * fila re-tentar como antes. Exceção DEPOIS que `sendWhatsApp` foi chamado NUNCA devolve a `pending`:
   * a linha fica `sending` e cai na DF-7 (RF-2) — o provedor pode ter enviado.
   */
  private async processOne(row: OutboxRow): Promise<void> {
    const state = { providerCalled: false };
    try {
      await this.sendClaimed(row, state);
    } catch (err: unknown) {
      if (!state.providerCalled) await this.releaseAfterPreSendError(row, err);
      throw err;
    }
  }

  private async releaseAfterPreSendError(row: OutboxRow, err: unknown): Promise<void> {
    const newAttempts = row.attempts + 1;
    const isFinal = newAttempts >= MAX_ATTEMPTS;
    // Só a CLASSE do erro: a mensagem pode carregar PII (telefone, nome).
    const errorName = err instanceof Error ? err.name : 'unknown';
    try {
      await this.db.query(
        `UPDATE messaging_outbox
         SET attempts = $1,
             status = $2,
             error = $3,
             processed_at = NOW()
         WHERE id = $4 AND status = 'sending'`,
        [newAttempts, isFinal ? 'failed' : 'pending', `pre-send error: ${errorName}`, row.id],
      );
    } catch (releaseErr: unknown) {
      logger.warn(
        { outboxId: row.id, errorName: releaseErr instanceof Error ? releaseErr.name : 'unknown' },
        'outbox.release.failed',
      );
    }
  }

  /** DF-4: pausa/teto do canal não gastam tentativa; a linha volta a `pending`. */
  private async releaseToPending(id: string): Promise<void> {
    await this.db.query(
      `UPDATE messaging_outbox SET status = 'pending' WHERE id = $1 AND status = 'sending'`,
      [id],
    );
  }

  private async sendClaimed(row: OutboxRow, state: { providerCalled: boolean }): Promise<void> {
    // Busca telefone do worker (prefere whatsapp_phone_encrypted, fallback para phone) +
    // messaging_channel do worker CANÔNICO: se este worker foi mesclado
    // (merged_into_id aponta pra outro), o canal que vale é o do worker
    // sobrevivente (w2), nunca o do registro mesclado (w1) — gap apontado
    // pelo Architect: sem o COALESCE, um worker mesclado sempre resolveria
    // como 'twilio' (default da coluna), mesmo que o canônico já tenha
    // passado pelo handover.
    // Busca telefone/canal + flag de opt-out numa query só (evita round-trip extra
    // por mensagem). opted_out = existe supressão ATIVA (opted_in_at IS NULL) pro worker.
    const workerResult = await this.db.query<{
      whatsapp_phone_encrypted: string | null;
      phone: string | null;
      messaging_channel: string | null;
      opted_out: boolean;
      is_test: boolean;
    }>(
      `SELECT w1.whatsapp_phone_encrypted, w1.phone,
              COALESCE(w2.messaging_channel, w1.messaging_channel) AS messaging_channel,
              ${optedOutExistsSql('w1.id')} AS opted_out,
              COALESCE(w1.is_test, false) AS is_test
       FROM workers w1
       LEFT JOIN workers w2 ON w2.id = w1.merged_into_id
       WHERE w1.id = $1
       LIMIT 1`,
      [row.worker_id],
    );

    if (workerResult.rows.length === 0) {
      await this.markFailed(row.id, row.attempts, 'Worker não encontrado');
      return;
    }

    const { whatsapp_phone_encrypted, phone, messaging_channel, opted_out, is_test } = workerResult.rows[0];

    // --- Guard de is_test (mesmo ponto único de defesa, ANTES do opt-out) ---
    // Fixture de teste em produção NÃO pode virar mensagem real. Até aqui `is_test`
    // segregava seleção e matchmaking, mas o envio final — comum a TODAS as campanhas —
    // não olhava a marca: uma vez na `messaging_outbox`, a linha saía e a Twilio cobrava.
    // Mesma classe do furo de opt-out (2026-07-10), um andar acima.
    //
    // Vem ANTES do opt-out de propósito: fixture não deve consumir nem a checagem de
    // supressão. Marca 'suppressed' (não 'failed') para não poluir métrica de entrega
    // nem gastar tentativa de retry — e é o que a regressão do `e2e-prod` afirma para
    // provar o fluxo inteiro SEM enviar nada.
    if (is_test) {
      logger.info(
        { outboxId: row.id, workerId: row.worker_id },
        'OutboxProcessor: worker is_test, envio bloqueado (suppressed)',
      );
      await this.db.query(
        `UPDATE messaging_outbox
         SET status = 'suppressed',
             error = 'suppressed: is_test fixture',
             processed_at = NOW()
         WHERE id = $1`,
        [row.id],
      );
      return;
    }

    // --- Guard de opt-out (ponto ÚNICO de defesa antes de QUALQUER envio) ---
    // Fecha o furo do incidente 2026-07-10: a seleção de algumas campanhas checava
    // opt-out, mas o envio final (comum a TODAS — convite de vaga, lembrete de
    // entrevista, bulk) NÃO checava. Marca 'suppressed' (não 'failed') pra não
    // poluir métrica de falha de entrega nem consumir tentativa de retry.
    if (opted_out) {
      logger.info(
        { outboxId: row.id, workerId: row.worker_id },
        'OutboxProcessor: worker em opt-out, envio bloqueado (suppressed)',
      );
      await this.db.query(
        `UPDATE messaging_outbox
         SET status = 'suppressed',
             error = 'suppressed: worker opted out',
             processed_at = NOW()
         WHERE id = $1`,
        [row.id],
      );
      return;
    }

    // Um dono para "qual número recebe" (spec 106, DF-16): o mesmo que o veredito julga na C2.
    const to = await deliveryPhoneOf({ whatsapp_phone_encrypted, phone }, this.encryptionService);

    if (!to) {
      await this.markFailed(row.id, row.attempts, 'Worker sem telefone cadastrado');
      return;
    }

    // Convite de vaga: SEMPRE API oficial, pelo código, sem ler o campo de canal (Constituição II.10, spec 106 DF-7).
    const channel: 'twilio' | 'periskope' = VACANCY_INVITE_TEMPLATE_SLUGS.includes(row.template_slug)
      ? VACANCY_INVITE_CHANNEL
      : messaging_channel === 'periskope' ? 'periskope' : 'twilio';

    // Guardrail de pacing: teto diário de envios Periskope (parte b/c do parecer).
    // Só consultado quando o canal é periskope — canal twilio nunca paga esse custo extra.
    if (channel === 'periskope' && (await this.isPeriskopeDailyCapReached())) {
      logger.warn(
        { outboxId: row.id, workerId: row.worker_id },
        'OutboxProcessor: teto diário Periskope atingido, mensagem fica pending (retry futuro)',
      );
      await this.releaseToPending(row.id);
      return;
    }

    // Resolve tokens PII (tk_*) para valores reais antes do envio
    const resolvedVariables = await this.tokenService.resolveVariables(row.variables ?? {});

    // A partir daqui o provedor pode ter recebido a mensagem: nenhuma exceção devolve a linha a `pending`.
    state.providerCalled = true;
    const result = await this.messaging.sendWhatsApp({
      to,
      templateSlug: row.template_slug,
      variables: resolvedVariables,
      channel,
    });

    if (result.isFailure) {
      // Canal pausado no kill-switch: falha reprocessável, NÃO consome tentativa
      // nem marca failed — o outbox trata como retry futuro (parecer do Architect).
      if (result.error === PERISKOPE_PAUSED_ERROR) {
        logger.info(
          { outboxId: row.id, workerId: row.worker_id },
          'OutboxProcessor: canal periskope pausado, mensagem fica pending (retry futuro)',
        );
        await this.releaseToPending(row.id);
        return;
      }

      // DF-6: sem resposta do provedor (ou 5xx) = desfecho desconhecido. `failed` direto, sem retry:
      // perder 1 mensagem é melhor que mandar 2. Recusa (4xx) segue a regra de retry de sempre.
      const noResponse = result.error === PROVIDER_NO_RESPONSE_ERROR;
      const errorText = noResponse ? UNKNOWN_OUTCOME_NO_RESPONSE : result.error;
      const newAttempts = row.attempts + 1;
      const isFinal = noResponse || newAttempts >= MAX_ATTEMPTS;
      await this.db.query(
        `UPDATE messaging_outbox
         SET attempts = $1,
             status = $2,
             error = $3,
             processed_at = NOW()
         WHERE id = $4`,
        [newAttempts, isFinal ? 'failed' : 'pending', errorText, row.id],
      );
      if (isFinal) {
        logger.warn({ outboxId: row.id, error: errorText }, 'OutboxProcessor falha definitiva');
        // Log final failure in dispatch audit table — best-effort.
        // phone = NULL sempre (migration 475, mensageria-pii-e-retencao).
        await this.db.query(
          `INSERT INTO whatsapp_bulk_dispatch_logs
             (worker_id, job_posting_id, triggered_by, phone, template_slug, status, error_message, source)
           VALUES ($1, $2, $3, NULL, $4, 'error', $5, 'outbox')`,
          [row.worker_id, row.job_posting_id, `system:outbox:${row.id}`, row.template_slug, errorText],
        ).catch((err: unknown) => {
          const error = err instanceof Error ? err : new Error(String(err));
          logger.warn({ error: error.message, outboxId: row.id }, 'Falha ao gravar log outbox erro');
          reportError(error, { source: 'OutboxProcessor:logFailed', outboxId: row.id });
        });
      }
      return;
    }

    const { externalId } = result.getValue()!;
    await this.db.query(
      `UPDATE messaging_outbox
       SET status = 'sent',
           attempts = $1,
           processed_at = NOW(),
           error = NULL,
           twilio_sid = $2,
           channel = $4
       WHERE id = $3`,
      [row.attempts + 1, externalId, row.id, channel],
    );

    // Log successful dispatch in audit table — best-effort.
    // phone = NULL sempre (migration 475, mensageria-pii-e-retencao).
    await this.db.query(
      `INSERT INTO whatsapp_bulk_dispatch_logs
         (worker_id, job_posting_id, triggered_by, phone, template_slug, status, twilio_sid, source)
       VALUES ($1, $2, $3, NULL, $4, 'sent', $5, 'outbox')`,
      [row.worker_id, row.job_posting_id, `system:outbox:${row.id}`, row.template_slug, externalId],
    ).catch((err: unknown) => {
      const error = err instanceof Error ? err : new Error(String(err));
      logger.warn({ error: error.message, outboxId: row.id }, 'Falha ao gravar log outbox sucesso');
      reportError(error, { source: 'OutboxProcessor:logSent', outboxId: row.id });
    });

    // D200.9: o convite AUTOMÁTICO também é um envio — carimba messaged_at na candidatura,
    // como o manual faz (MessagingController). Sem isto o card dizia "Sin envíos" depois do
    // auto-invite, com o "Reenviar" travado pela janela (que lê o log acima). Best-effort.
    // Os dois eventos abaixo são lidos pelo monitor diário (e2e-prod/smoke/outbox-messaged-at.smoke.ts):
    // `failed` > 0 nas últimas 24 h acende o alerta; `updated` é a evidência de que o serviço rodou.
    if (row.job_posting_id) {
      await this.db.query(
        `UPDATE worker_job_applications
         SET messaged_at = NOW(), updated_at = NOW()
         WHERE worker_id = $1 AND job_posting_id = $2`,
        [row.worker_id, row.job_posting_id],
      ).then(() => {
        logger.info({ outboxId: row.id, workerId: row.worker_id, jobPostingId: row.job_posting_id }, 'outbox.messaged_at.updated');
      }).catch((err: unknown) => {
        const error = err instanceof Error ? err : new Error(String(err));
        logger.warn({ error: error.message, outboxId: row.id, workerId: row.worker_id, jobPostingId: row.job_posting_id }, 'outbox.messaged_at.failed');
        reportError(error, { source: 'OutboxProcessor:messagedAt', outboxId: row.id });
      });
    }
  }

  private async markFailed(id: string, attempts: number, error: string): Promise<void> {
    await this.db.query(
      `UPDATE messaging_outbox
       SET status = 'failed',
           attempts = $1,
           error = $2,
           processed_at = NOW()
       WHERE id = $3`,
      [attempts + 1, error, id],
    );
  }

  /**
   * Guardrail de pacing (parte b/c do parecer do Architect): teto diário de
   * envios via Periskope. env PERISKOPE_DAILY_CAP ausente ou 0/inválido =
   * sem teto (comportamento hoje, feature opt-in). Quando setado, consulta
   * quantas mensagens já foram enviadas HOJE por este canal — usa a coluna
   * messaging_outbox.channel (não workers.messaging_channel) porque o canal
   * do worker é mutável; o histórico do dia precisa refletir o canal
   * efetivamente usado em cada envio passado, não o canal atual do worker.
   */
  private async isPeriskopeDailyCapReached(): Promise<boolean> {
    const capRaw = parseInt(process.env.PERISKOPE_DAILY_CAP ?? '', 10);
    const cap = Number.isFinite(capRaw) && capRaw > 0 ? capRaw : 0;
    if (cap === 0) return false;

    const result = await this.db.query<{ count: string }>(
      `SELECT COUNT(*) AS count
       FROM messaging_outbox
       WHERE status = 'sent'
         AND channel = 'periskope'
         AND processed_at::date = CURRENT_DATE`,
    );
    const count = parseInt(result.rows[0]?.count ?? '0', 10);
    return count >= cap;
  }
}
