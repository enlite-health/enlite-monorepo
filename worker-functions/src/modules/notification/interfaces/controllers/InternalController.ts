import { Request, Response } from 'express';
import { z } from 'zod';
import { DomainEventProcessor } from '@shared/events/DomainEventProcessor';
import { PubSubClient } from '@shared/events/PubSubClient';
import { DomainEventBacklogService } from '@shared/events/DomainEventBacklogService';
import { AnaCareMirrorHealthService } from '@shared/events/AnaCareMirrorHealthService';
import { TherapeuticContactReminderHealthService } from '@shared/events/TherapeuticContactReminderHealthService';
import { ItineraryDailyRunHealthService } from '@shared/events/ItineraryDailyRunHealthService';
import { TalentumWebhookHealthService, TalentumWebhookHealth } from '@shared/events/TalentumWebhookHealthService';
import { OutboxProcessor } from '../../infrastructure/OutboxProcessor';
import { BulkDispatchScheduler } from '../../infrastructure/BulkDispatchScheduler';
import { MessagingRetentionService } from '../../infrastructure/MessagingRetentionService';
import { logger, reportError } from '@shared/logging';
import { sweepChatEvents } from './chatEventsSweep';

const EventsHealthQuerySchema = z.object({
  recentWindowHours: z.coerce.number().int().positive().max(168).optional().default(6),
  stuckThresholdMinutes: z.coerce.number().int().positive().max(1440).optional().default(15),
  /**
   * Espelho Ana Care (estado, não borda). Default 2h: a distribuição saudável
   * medida em prod (2.861 eventos worker.mirror_requested entre 15/07 e 30/07)
   * fecha em p99 = 11min e MÁXIMO = 22,9min ponta a ponta. 2h é ~5x o pior caso
   * observado — margem pra blip transitório do Ana Care sem perder o incidente.
   */
  mirrorStuckThresholdHours: z.coerce.number().int().positive().max(720).optional().default(2),
  /**
   * Acima disto o preso vira backlog CRÔNICO: reportado, não paginado.
   * Default 168h (7d). Volume medido: mediana de 10,4 cadastros/dia, ZERO dias
   * sem cadastro em 44 dias, menor soma móvel de 7 dias = 10. Ou seja, enquanto
   * o espelho estiver quebrado sempre entra gente nova na janela — ela não
   * drena sozinha.
   */
  mirrorRecencyWindowHours: z.coerce.number().int().positive().max(8760).optional().default(168),
});

const SweepSafeQuerySchema = z.object({
  olderThanMinutes: z.coerce.number().int().positive().max(1440).optional().default(5),
  limit: z.coerce.number().int().positive().max(1000).optional().default(100),
});

/**
 * Allowlist explícito de eventos elegíveis para o sweep de durabilidade
 * (POST /api/internal/events/sweep-safe). Cada entrada precisa ter handler
 * idempotente confirmado.
 *
 * `vacancy.created` (go-live do auto-invite): idempotência provada em 3
 * camadas — matchmaking só convida quem não tem candidatura (alreadyApplied),
 * VacancyInviteGuard (opt-out + cooldown 3d + idempotência 7d sobre
 * outbox ∪ bulk logs, compartilhado com o disparo manual) e a queue
 * whatsapp-paced com rate limit 0.5 msg/s. Reprocessar um evento já
 * entregue NÃO re-envia mensagem.
 */
export const SWEEP_SAFE_EVENTS = [
  'worker.mirror_requested',
  'worker.registration_completed',
  'vacancy.created',
  // spec 123 SUP-18: falha transitória do Pub/Sub não pode perder a postulação (a régua não abriria). Idempotente: a
  // instância é única por chave (EXCLUDE do banco) e o passo é upsert.
  'application.created',
  // Tentativa barrada por cadastro incompleto (a R02 só nasce daqui). Idempotente: mesma máquina do application.created.
  'application.blocked',
  // Rejeição à mão: sem o sweep, uma falha do Pub/Sub deixaria os lembretes do questionário (R03) correndo. Idempotente:
  // R03 já encerrada sai da busca de instância aberta e o STOPPED não repete nada.
  'application.rejected',
  // spec 123 SUP-18 (T045): idem — sem o sweep a R01 não recebe o C-E (aviso de vaga encerrada). Idempotente: R01 fechada sai
  // da busca e C-E já disparado é no-op na máquina.
  'vacancy.closed',
] as const;

/**
 * Controller for internal endpoints triggered by Pub/Sub push, Cloud Tasks, and Cloud Scheduler.
 * All endpoints are protected by InternalAuthMiddleware.
 */
/** Sino do ciclo do webhook do Talentum (implementado por `matching/application/TalentumWebhookAlarmNotifier`). */
export interface TalentumWebhookCycleNotifier {
  notifyCycle(health: TalentumWebhookHealth, now: Date): Promise<void>;
}

export class InternalController {
  constructor(
    private readonly eventProcessor: DomainEventProcessor,
    private readonly outboxProcessor: OutboxProcessor,
    private readonly bulkDispatchScheduler: BulkDispatchScheduler,
    private readonly domainEventBacklogService: DomainEventBacklogService,
    private readonly anaCareMirrorHealthService: AnaCareMirrorHealthService,
    private readonly messagingRetentionService: MessagingRetentionService,
    /** spec 048: opcional — sem ele o bloco do PT é omitido (testes antigos do controller não o conhecem). */
    private readonly ptContactReminderHealthService?: TherapeuticContactReminderHealthService,
    /** spec 069 F4: opcional pelo mesmo motivo — sem ele o bloco da rotina diária do itinerário é omitido. */
    private readonly itineraryDailyRunHealthService?: ItineraryDailyRunHealthService,
    /** spec 095 F4: opcional pelo mesmo motivo — sem ele o bloco do webhook do Talentum é omitido. */
    private readonly talentumWebhookHealthService?: TalentumWebhookHealthService,
    /** spec 095 T-095-42: opcional — sem ele só o WARN sai (o sino com dedup é este colaborador; nunca lança). */
    private readonly talentumWebhookAlarmNotifier?: TalentumWebhookCycleNotifier,
  ) {}

  /**
   * POST /api/internal/events/process
   * Trigger: Pub/Sub push (topic: talentum-prescreening-qualified)
   */
  async processEvent(req: Request, res: Response): Promise<void> {
    try {
      const data = PubSubClient.decodePushMessage<{ eventId: string }>(req.body);
      if (!data?.eventId) {
        res.status(400).json({ error: 'Missing eventId in Pub/Sub message' });
        return;
      }

      const result = await this.eventProcessor.processEvent(data.eventId);
      res.status(200).json(result);
    } catch (err) {
      console.error('[InternalController] processEvent error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  /**
   * POST /api/internal/outbox/process
   * Trigger: Pub/Sub push (topic: outbox-enqueued)
   */
  async processOutbox(req: Request, res: Response): Promise<void> {
    try {
      const data = PubSubClient.decodePushMessage<{ outboxId: string }>(req.body);
      if (!data?.outboxId) {
        res.status(400).json({ error: 'Missing outboxId in Pub/Sub message' });
        return;
      }

      await this.outboxProcessor.processById(data.outboxId);
      res.status(200).json({ status: 'ok' });
    } catch (err) {
      console.error('[InternalController] processOutbox error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  /**
   * POST /api/internal/outbox/process-paced
   * Trigger: Cloud Tasks (queue: whatsapp-paced)
   * Body: { outboxId } — direto, sem envelope Pub/Sub
   *
   * Endpoint dedicado pra Cloud Tasks com rate limit no nível da queue
   * (0.5 msg/s). Auto-invite usa este caminho pra evitar burst que
   * Meta classificaria como spam.
   */
  async processOutboxPaced(req: Request, res: Response): Promise<void> {
    try {
      const { outboxId } = req.body as { outboxId?: string };
      if (!outboxId) {
        res.status(400).json({ error: 'Missing outboxId' });
        return;
      }

      await this.outboxProcessor.processById(outboxId);
      res.status(200).json({ success: true, outboxId });
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      logger.error({ error: error.message }, 'processOutboxPaced error');
      reportError(error, { source: 'InternalController:processOutboxPaced' });
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  }

  /**
   * POST /api/internal/outbox/sweep
   * Trigger: Cloud Scheduler (every 5min) — safety net for orphaned outbox messages.
   */
  async sweepOutbox(req: Request, res: Response): Promise<void> {
    try {
      await this.outboxProcessor.processBatch();
      res.status(200).json({ status: 'ok' });
    } catch (err) {
      console.error('[InternalController] sweepOutbox error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  /**
   * POST /api/internal/messaging/retention
   * Trigger: Cloud Scheduler (semanal) — mesmo padrão dos demais sweeps deste
   * controller. Chama as duas funções de retenção que existem no banco desde a
   * migration 087 e nunca tinham dono de execução (`archive_old_messages`,
   * `cleanup_expired_tokens`) — ver MessagingRetentionService para o porquê.
   */
  async sweepMessagingRetention(_req: Request, res: Response): Promise<void> {
    try {
      const result = await this.messagingRetentionService.run();
      logger.info({ msg: '[messaging/retention] done', ...result });
      res.status(200).json({ status: 'ok', ...result });
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      logger.error({ msg: '[messaging/retention] error', error: error.message });
      reportError(error, { source: 'InternalController:sweepMessagingRetention' });
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  /**
   * POST /api/internal/events/sweep
   * Trigger: Cloud Scheduler — safety net for orphaned domain events.
   */
  async sweepEvents(req: Request, res: Response): Promise<void> {
    try {
      const processed = await this.eventProcessor.sweepPendingEvents();
      res.status(200).json({ status: 'ok', processed });
    } catch (err) {
      console.error('[InternalController] sweepEvents error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  /**
   * POST /api/internal/events/sweep-safe
   * Trigger: Cloud Scheduler / manual incident response — safety net escopado
   * a um ALLOWLIST explícito de eventos (`SWEEP_SAFE_EVENTS`), nunca "todos os
   * pendentes" (só entra evento com idempotência provada — ver o comentário
   * do allowlist).
   *
   * Flow: (1) apaga eventos `worker.mirror_requested` provadamente redundantes
   * (mirror-only — usa `ana_care_synced_at`, que só existe para esse evento),
   * (2) itera SWEEP_SAFE_EVENTS chamando `sweepPendingByEvent` UMA VEZ por
   * evento (nunca um sweep genérico) e soma os resultados.
   */
  async sweepSafeEvents(req: Request, res: Response): Promise<void> {
    try {
      const parsed = SweepSafeQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.errors.map(e => e.message).join('; '),
        });
        return;
      }

      const { olderThanMinutes, limit } = parsed.data;

      const deleted = await this.eventProcessor.deleteRedundantMirrorEvents();

      let processed = 0;
      let total = 0;
      const byEvent: Record<string, { processed: number; total: number }> = {};

      for (const eventName of SWEEP_SAFE_EVENTS) {
        const result = await this.eventProcessor.sweepPendingByEvent(eventName, olderThanMinutes, limit);
        byEvent[eventName] = result;
        processed += result.processed;
        total += result.total;
      }

      logger.info({ msg: '[sweep-safe] done', deleted, processed, total, byEvent });
      res.status(200).json({ deleted, processed, total, byEvent });
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      logger.error({ msg: '[sweep-safe] error', error: error.message });
      reportError(error, { source: 'InternalController:sweepSafeEvents' });
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  /**
   * POST /api/internal/events/sweep-chat (spec 148, DF-8)
   * Trigger: Cloud Scheduler, every 10 minutes. Delivers the chat events and nothing else (see `chatEventsSweep`).
   */
  async sweepChatEvents(_req: Request, res: Response): Promise<void> {
    try {
      const result = await sweepChatEvents(this.eventProcessor);
      logger.info({ msg: '[sweep-chat] done', ...result });
      res.status(200).json(result);
    } catch (err) {
      reportError(err instanceof Error ? err : new Error(String(err)), { source: 'InternalController:sweepChatEvents' });
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  /**
   * GET /api/internal/events/health
   *
   * Read-only diagnostic: reporta backlog + idade do outbox `domain_events`
   * POR TIPO DE EVENTO, pra identificar rápido qual pipeline parou de consumir.
   * Loga um WARN estruturado por grupo stuck (o alerta depende dos campos exatos).
   *
   * Query params:
   *   recentWindowHours?     default 6  — janela que define pending "recente"
   *   stuckThresholdMinutes? default 15 — idade acima da qual um grupo é stuck
   */
  async getEventsHealth(req: Request, res: Response): Promise<void> {
    try {
      const parsed = EventsHealthQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.errors.map(e => e.message).join('; '),
        });
        return;
      }

      const {
        recentWindowHours,
        stuckThresholdMinutes,
        mirrorStuckThresholdHours,
        mirrorRecencyWindowHours,
      } = parsed.data;
      const summary = await this.domainEventBacklogService.getBacklogSummary(
        recentWindowHours,
        stuckThresholdMinutes,
      );

      /**
       * Espelho Ana Care: checagem de ESTADO, complementar ao backlog acima.
       *
       * O backlog de outbox só enxerga `status='pending'`. Quando a chave da
       * API do Ana Care foi invalidada (30/07/2026 16:58 UTC), os eventos
       * ficaram `status='failed'` com `error` = 'Invalid API key' — invisíveis
       * pro backlog — e o alerta de borda mandou ~201 pares ALERT/RESOLVED
       * enquanto 58 prestadores ficavam de fora do Ana Care por 11 dias.
       *
       * Este bloco reemite o WARN a CADA ciclo do cron enquanto existir alguém
       * preso. É o heartbeat que impede o auto-resolve.
       */
      const mirror = await this.anaCareMirrorHealthService.getMirrorHealth(
        mirrorStuckThresholdHours,
        mirrorRecencyWindowHours,
      );

      if (mirror.stuck) {
        logger.warn({
          msg: '[mirror/health] anacare mirror stuck',
          stuckRecent: mirror.stuckRecent,
          oldestStuckAgeHours: mirror.oldestStuckAgeHours,
          chronicTotal: mirror.chronicTotal,
          thresholdHours: mirrorStuckThresholdHours,
        });
      } else {
        logger.info({
          msg: '[mirror/health] ok',
          chronicTotal: mirror.chronicTotal,
        });
      }

      /**
       * spec 048 — lembretes de contato pendente do PT: checagem de ESTADO (vencido há > 1 dia sem envio/cancelamento).
       * Reemite o WARN a cada ciclo enquanto houver atraso (heartbeat, não auto-resolve); cobre o modo mais provável:
       * o job novo do Scheduler ainda não aplicado.
       */
      const ptContactReminders = this.ptContactReminderHealthService
        ? await this.ptContactReminderHealthService.getHealth(24)
        : null;
      if (ptContactReminders) {
        if (ptContactReminders.overdue > 0) {
          logger.warn({
            msg: '[pt-contact-reminders/health] overdue',
            overdue: ptContactReminders.overdue,
            oldestOverdueHours: ptContactReminders.oldestOverdueHours,
          });
        } else {
          logger.info({ msg: '[pt-contact-reminders/health] ok' });
        }
      }

      /**
       * spec 069 F4 — rotina diária do itinerário: "país sem rodada TERMINADA no dia de operação depois das 08:00 locais". Reemite a cada
       * ciclo (heartbeat) enquanto faltar; a métrica de log + a política de alerta do terraform leem `itinerary_daily_run_missing`. Sem PII.
       */
      const itineraryDailyRun = this.itineraryDailyRunHealthService ? await this.itineraryDailyRunHealthService.getHealth() : null;
      for (const m of itineraryDailyRun?.missing ?? []) {
        logger.warn({ msg: 'itinerary_daily_run_missing', country: m.country, operationDate: m.operationDate });
      }
      // D2: a rotina TERMINOU, mas com falhas isoladas (ex.: e-mail/in-app que não saiu) — sem isto o `failures` só vivia na linha do banco.
      for (const f of itineraryDailyRun?.failed ?? []) {
        logger.warn({ msg: 'itinerary_daily_run_failures', country: f.country, operationDate: f.operationDate, failures: f.failures });
      }

      /**
       * spec 095 F4 — webhook do Talentum: predicado de ESTADO; reemite 1 WARN por alarme com contagem > 0 a CADA ciclo (heartbeat).
       * Sem PII (só enum + inteiro). Falha do detector NÃO derruba o health dos outros blocos.
       */
      let talentumWebhook: TalentumWebhookHealth | null = null;
      if (this.talentumWebhookHealthService) {
        try {
          const now = new Date();
          talentumWebhook = await this.talentumWebhookHealthService.getHealth(now);
          for (const [alarme, quantidade] of Object.entries(talentumWebhook)) {
            if (quantidade > 0) logger.warn({ msg: 'talentum_webhook_alarm', alarme, quantidade });
          }
          // Sino (dedup 24 h em talentum_webhook_alarm_state). A falha vira WARN `sino_falhou` dentro do notificador; o catch abaixo
          // é só rede de segurança para o health dos outros blocos não cair.
          if (this.talentumWebhookAlarmNotifier) await this.talentumWebhookAlarmNotifier.notifyCycle(talentumWebhook, now);
        } catch (e) {
          talentumWebhook = null;
          logger.error({ msg: '[talentum-webhook/health] error', error: e instanceof Error ? e.message : String(e) });
          // Detector cego: sem este WARN a falha só aparece como ERROR e a alert policy (filtra `talentum_webhook_alarm`) não dispara.
          // Sem a mensagem do erro (o pg pode ecoar dado): só o enum.
          logger.warn({ msg: 'talentum_webhook_alarm', alarme: 'detector_falhou' });
        }
      }

      const stuckRows = summary.filter(row => row.stuck);

      for (const row of stuckRows) {
        logger.warn({
          msg: '[events/health] backlog stuck',
          event: row.event,
          pendingRecent: row.pendingRecent,
          pendingTotal: row.pendingTotal,
          oldestRecentAgeMinutes: row.oldestRecentAgeMinutes,
        });
      }

      if (stuckRows.length === 0) {
        logger.info({ msg: '[events/health] ok', stuckCount: 0 });
      }

      const worstOldestRecentAgeMinutes = summary.reduce(
        (max, row) => Math.max(max, row.oldestRecentAgeMinutes),
        0,
      );

      res.status(200).json({
        summary,
        stuckCount: stuckRows.length,
        worstOldestRecentAgeMinutes,
        anaCareMirror: mirror,
        ...(ptContactReminders ? { ptContactReminders } : {}),
        ...(itineraryDailyRun ? { itineraryDailyRun } : {}),
        ...(talentumWebhook ? { talentumWebhook } : {}),
      });
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      logger.error({ msg: '[events/health] error', error: error.message });
      reportError(error, { source: 'InternalController:getEventsHealth' });
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  /**
   * POST /api/internal/bulk-dispatch/process
   * Trigger: Cloud Scheduler (daily at 10h BRT)
   */
  async processBulkDispatch(req: Request, res: Response): Promise<void> {
    try {
      const body = (req.body ?? {}) as { dryRun?: boolean; limit?: number };
      const result = await this.bulkDispatchScheduler.run({ dryRun: body.dryRun, limit: body.limit });
      res.status(200).json({ success: true, ...result });
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      logger.error({ error: error.message }, 'processBulkDispatch error');
      reportError(error, { source: 'InternalController:processBulkDispatch' });
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  }
}
