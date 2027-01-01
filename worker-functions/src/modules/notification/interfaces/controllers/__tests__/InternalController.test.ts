import { Request, Response } from 'express';
import { InternalController } from '../InternalController';
import { DomainEventProcessor } from '@shared/events/DomainEventProcessor';
import { DomainEventBacklogService } from '@shared/events/DomainEventBacklogService';
import { AnaCareMirrorHealthService } from '@shared/events/AnaCareMirrorHealthService';
import { OutboxProcessor } from '../../../infrastructure/OutboxProcessor';
import { BulkDispatchScheduler } from '../../../infrastructure/BulkDispatchScheduler';
import { MessagingRetentionService } from '../../../infrastructure/MessagingRetentionService';
import { logger } from '@shared/logging';

jest.mock('@shared/logging', () => ({
  logger: {
    error: jest.fn(),
    warn: jest.fn(),
    info: jest.fn(),
    child: jest.fn().mockReturnValue({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }),
  },
  reportError: jest.fn(),
}));

function mockRes() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  } as unknown as Response;
}

function mockReq(body: Record<string, unknown> = {}, query: Record<string, unknown> = {}): Request {
  return { body, query } as unknown as Request;
}

/** Helper: build a Pub/Sub push body with base64-encoded data */
function pubsubBody(data: Record<string, unknown>) {
  return {
    message: {
      data: Buffer.from(JSON.stringify(data)).toString('base64'),
      messageId: 'msg-1',
    },
    subscription: 'sub-1',
  };
}

describe('InternalController', () => {
  let eventProcessor: jest.Mocked<DomainEventProcessor>;
  let outboxProcessor: jest.Mocked<OutboxProcessor>;
  let bulkDispatchScheduler: jest.Mocked<BulkDispatchScheduler>;
  let domainEventBacklogService: jest.Mocked<DomainEventBacklogService>;
  let anaCareMirrorHealthService: jest.Mocked<AnaCareMirrorHealthService>;
  let messagingRetentionService: jest.Mocked<MessagingRetentionService>;
  let controller: InternalController;

  beforeEach(() => {
    eventProcessor = {
      processEvent: jest.fn().mockResolvedValue({ status: 'processed', event: 'test' }),
      sweepPendingEvents: jest.fn().mockResolvedValue(3),
      sweepPendingByEvent: jest.fn().mockResolvedValue({ processed: 2, total: 3 }),
      deleteRedundantMirrorEvents: jest.fn().mockResolvedValue(1),
      expireFailedByEvent: jest.fn().mockResolvedValue([]),
      registerHandler: jest.fn(),
    } as unknown as jest.Mocked<DomainEventProcessor>;

    outboxProcessor = {
      processById: jest.fn().mockResolvedValue(undefined),
      processBatch: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<OutboxProcessor>;

    bulkDispatchScheduler = {
      run: jest.fn().mockResolvedValue({ total: 10, sent: 8, errors: 2 }),
    } as unknown as jest.Mocked<BulkDispatchScheduler>;

    domainEventBacklogService = {
      getBacklogSummary: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<DomainEventBacklogService>;

    anaCareMirrorHealthService = {
      getMirrorHealth: jest.fn().mockResolvedValue({
        stuckRecent: 0,
        oldestStuckAgeHours: 0,
        chronicTotal: 0,
        stuck: false,
      }),
    } as unknown as jest.Mocked<AnaCareMirrorHealthService>;

    messagingRetentionService = {
      run: jest.fn().mockResolvedValue({ outboxDeleted: 0, bulkDeleted: 0, tokensDeleted: 0 }),
    } as unknown as jest.Mocked<MessagingRetentionService>;

    controller = new InternalController(
      eventProcessor,
      outboxProcessor,
      bulkDispatchScheduler,
      domainEventBacklogService,
      anaCareMirrorHealthService,
      messagingRetentionService,
    );
  });

  // ─── processEvent ──────────────────────────────────────────────────

  describe('processEvent', () => {
    it('decodes Pub/Sub body and dispatches to DomainEventProcessor', async () => {
      const req = mockReq(pubsubBody({ eventId: 'evt-1' }));
      const res = mockRes();

      await controller.processEvent(req, res);

      expect(eventProcessor.processEvent).toHaveBeenCalledWith('evt-1');
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('returns 400 when eventId is missing', async () => {
      const req = mockReq(pubsubBody({ wrong: 'field' }));
      const res = mockRes();

      await controller.processEvent(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: 'Missing eventId in Pub/Sub message' });
    });

    it('returns 400 for empty body (no Pub/Sub message)', async () => {
      const req = mockReq({});
      const res = mockRes();

      await controller.processEvent(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('returns 500 on unexpected error', async () => {
      eventProcessor.processEvent.mockRejectedValue(new Error('db down'));
      const req = mockReq(pubsubBody({ eventId: 'evt-1' }));
      const res = mockRes();

      await controller.processEvent(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
    });
  });

  // ─── processOutbox ─────────────────────────────────────────────────

  describe('processOutbox', () => {
    it('decodes Pub/Sub body and calls processById', async () => {
      const req = mockReq(pubsubBody({ outboxId: 'ob-1' }));
      const res = mockRes();

      await controller.processOutbox(req, res);

      expect(outboxProcessor.processById).toHaveBeenCalledWith('ob-1');
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('returns 400 when outboxId is missing', async () => {
      const req = mockReq(pubsubBody({ wrong: 'field' }));
      const res = mockRes();

      await controller.processOutbox(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('returns 500 on unexpected error', async () => {
      outboxProcessor.processById.mockRejectedValue(new Error('fail'));
      const req = mockReq(pubsubBody({ outboxId: 'ob-1' }));
      const res = mockRes();

      await controller.processOutbox(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
    });
  });

  // ─── sweepOutbox ───────────────────────────────────────────────────

  describe('sweepOutbox', () => {
    it('calls processBatch and returns 200', async () => {
      const res = mockRes();
      await controller.sweepOutbox(mockReq(), res);

      expect(outboxProcessor.processBatch).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('returns 500 on error', async () => {
      outboxProcessor.processBatch.mockRejectedValue(new Error('fail'));
      const res = mockRes();
      await controller.sweepOutbox(mockReq(), res);

      expect(res.status).toHaveBeenCalledWith(500);
    });
  });

  // ─── sweepMessagingRetention ─────────────────────────────────────

  describe('sweepMessagingRetention', () => {
    it('calls MessagingRetentionService.run and returns the counts', async () => {
      messagingRetentionService.run.mockResolvedValue({
        outboxDeleted: 226,
        bulkDeleted: 40,
        tokensDeleted: 1501,
        talentumInboxPayloadsCleared: 3,
        talentumInboxDeleted: 2,
        rateLimitCountersDeleted: 5,
        reguaInstancesDeleted: 7,
        reguaDeclineReasonsDeleted: 3,
      });
      const res = mockRes();
      await controller.sweepMessagingRetention(mockReq(), res);

      expect(messagingRetentionService.run).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        status: 'ok',
        outboxDeleted: 226,
        bulkDeleted: 40,
        tokensDeleted: 1501,
        talentumInboxPayloadsCleared: 3,
        talentumInboxDeleted: 2,
        rateLimitCountersDeleted: 5,
        reguaInstancesDeleted: 7,
        reguaDeclineReasonsDeleted: 3,
      });
    });

    it('returns 500 on error', async () => {
      messagingRetentionService.run.mockRejectedValue(new Error('fail'));
      const res = mockRes();
      await controller.sweepMessagingRetention(mockReq(), res);

      expect(res.status).toHaveBeenCalledWith(500);
    });
  });

  // ─── sweepEvents ──────────────────────────────────────────────────

  describe('sweepEvents', () => {
    it('calls sweepPendingEvents and returns count', async () => {
      const res = mockRes();
      await controller.sweepEvents(mockReq(), res);

      expect(eventProcessor.sweepPendingEvents).toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith({ status: 'ok', processed: 3 });
    });

    it('returns 500 on error', async () => {
      eventProcessor.sweepPendingEvents.mockRejectedValue(new Error('fail'));
      const res = mockRes();
      await controller.sweepEvents(mockReq(), res);

      expect(res.status).toHaveBeenCalledWith(500);
    });
  });

  // ─── sweepChatEvents (spec 148, DF-8) ──────────────────────────────

  describe('sweepChatEvents', () => {
    it('sweeps only the chat events, 50 each, older than 1 minute; only the revocation retries failed ones for 24h', async () => {
      const res = mockRes();

      await controller.sweepChatEvents(mockReq(), res);

      expect(eventProcessor.sweepPendingByEvent.mock.calls).toEqual([
        ['patient_chat.sync_requested', 1, 50, 0],
        ['chat_access.revoke_requested', 1, 50, 24],
      ]);
      expect(eventProcessor.sweepPendingEvents).not.toHaveBeenCalled();
      expect(eventProcessor.deleteRedundantMirrorEvents).not.toHaveBeenCalled();
      expect(eventProcessor.expireFailedByEvent.mock.calls).toEqual([['chat_access.revoke_requested', 24]]);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        processed: 4,
        total: 6,
        expired: 0,
        byEvent: {
          'patient_chat.sync_requested': { processed: 2, total: 3 },
          'chat_access.revoke_requested': { processed: 2, total: 3 },
        },
      });
    });

    it('logs one error with the event id for each revocation past the 24h window', async () => {
      eventProcessor.expireFailedByEvent.mockResolvedValue(['evt-old-1', 'evt-old-2']);
      jest.mocked(logger.error).mockClear();

      await controller.sweepChatEvents(mockReq(), mockRes());

      expect(jest.mocked(logger.error).mock.calls.map((c) => (c[0] as { eventId: string }).eventId)).toEqual(['evt-old-1', 'evt-old-2']);
    });

    it('returns 500 when the sweep throws', async () => {
      eventProcessor.sweepPendingByEvent.mockRejectedValue(new Error('db down'));
      const res = mockRes();

      await controller.sweepChatEvents(mockReq(), res);

      expect(res.status).toHaveBeenCalledWith(500);
    });
  });

  // ─── sweepSafeEvents ───────────────────────────────────────────────

  describe('sweepSafeEvents', () => {
    beforeEach(() => {
      // Event-aware mock: returns a distinct {processed,total} per event name,
      // so the test can prove BOTH allowlist entries were swept (not just one).
      eventProcessor.sweepPendingByEvent.mockImplementation(async (eventName: string) => {
        if (eventName === 'worker.mirror_requested') return { processed: 2, total: 3 };
        if (eventName === 'worker.registration_completed') return { processed: 1, total: 1 };
        if (eventName === 'vacancy.created') return { processed: 4, total: 5 };
        if (eventName === 'application.created') return { processed: 6, total: 6 };
        if (eventName === 'application.blocked') return { processed: 1, total: 1 };
        if (eventName === 'application.rejected') return { processed: 1, total: 2 };
        if (eventName === 'vacancy.closed') return { processed: 2, total: 3 };
        throw new Error(`unexpected event in sweep-safe: ${eventName}`);
      });
    });

    it('deletes redundant mirror events, then sweeps EACH allowlist event and sums the totals', async () => {
      const req = mockReq({}, {});
      const res = mockRes();

      await controller.sweepSafeEvents(req, res);

      expect(eventProcessor.deleteRedundantMirrorEvents).toHaveBeenCalled();
      expect(eventProcessor.sweepPendingByEvent).toHaveBeenCalledWith('worker.mirror_requested', 5, 100);
      expect(eventProcessor.sweepPendingByEvent).toHaveBeenCalledWith(
        'worker.registration_completed',
        5,
        100,
      );
      expect(eventProcessor.sweepPendingByEvent).toHaveBeenCalledWith('vacancy.created', 5, 100);
      // spec 123 SUP-18: sem o sweep, falha do Pub/Sub perderia a postulação e a régua não abriria.
      expect(eventProcessor.sweepPendingByEvent).toHaveBeenCalledWith('application.created', 5, 100);
      // cadastro incompleto barra a candidatura: sem o sweep a falha do Pub/Sub deixaria a R02 sem abrir.
      expect(eventProcessor.sweepPendingByEvent).toHaveBeenCalledWith('application.blocked', 5, 100);
      // spec 123 SUP-18 (T045): idem para o fechamento da vaga — sem o sweep a R01 não receberia o C-E.
      expect(eventProcessor.sweepPendingByEvent).toHaveBeenCalledWith('vacancy.closed', 5, 100);
      // rejeição à mão: sem o sweep, a falha do Pub/Sub deixaria os lembretes do questionário (R03) correndo.
      expect(eventProcessor.sweepPendingByEvent).toHaveBeenCalledWith('application.rejected', 5, 100);
      expect(eventProcessor.sweepPendingByEvent).toHaveBeenCalledTimes(7);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        deleted: 1,
        processed: 17, // 2 + 1 + 4 + 6 + 1 + 1 + 2
        total: 21, // 3 + 1 + 5 + 6 + 1 + 2 + 3
        byEvent: {
          'worker.mirror_requested': { processed: 2, total: 3 },
          'worker.registration_completed': { processed: 1, total: 1 },
          'vacancy.created': { processed: 4, total: 5 },
          'application.created': { processed: 6, total: 6 },
          'application.blocked': { processed: 1, total: 1 },
          'application.rejected': { processed: 1, total: 2 },
          'vacancy.closed': { processed: 2, total: 3 },
        },
      });
    });

    it('never calls sweepPendingByEvent for an event outside the allowlist (e.g. funnel_stage.qualified)', async () => {
      const res = mockRes();
      await controller.sweepSafeEvents(mockReq(), res);

      const calledEvents = eventProcessor.sweepPendingByEvent.mock.calls.map(c => c[0]);
      expect(calledEvents).not.toContain('funnel_stage.qualified');
      expect(calledEvents.sort()).toEqual(['worker.mirror_requested', 'worker.registration_completed', 'vacancy.created', 'application.created', 'application.blocked', 'application.rejected', 'vacancy.closed'].sort());
    });

    it('parses olderThanMinutes/limit from query and forwards to every allowlist event', async () => {
      const req = mockReq({}, { olderThanMinutes: '10', limit: '25' });
      const res = mockRes();

      await controller.sweepSafeEvents(req, res);

      expect(eventProcessor.sweepPendingByEvent).toHaveBeenCalledWith('worker.mirror_requested', 10, 25);
      expect(eventProcessor.sweepPendingByEvent).toHaveBeenCalledWith('worker.registration_completed', 10, 25);
    });

    it('returns 400 for invalid query params', async () => {
      const req = mockReq({}, { olderThanMinutes: 'not-a-number' });
      const res = mockRes();

      await controller.sweepSafeEvents(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(eventProcessor.deleteRedundantMirrorEvents).not.toHaveBeenCalled();
      expect(eventProcessor.sweepPendingByEvent).not.toHaveBeenCalled();
    });

    it('returns 500 on unexpected error', async () => {
      eventProcessor.deleteRedundantMirrorEvents.mockRejectedValue(new Error('db down'));
      const res = mockRes();

      await controller.sweepSafeEvents(mockReq(), res);

      expect(res.status).toHaveBeenCalledWith(500);
    });
  });

  // ─── getEventsHealth ───────────────────────────────────────────────

  describe('getEventsHealth', () => {
    it('returns summary + stuckCount + worstOldestRecentAgeMinutes with default params', async () => {
      domainEventBacklogService.getBacklogSummary.mockResolvedValue([
        {
          event: 'worker.qualified',
          pendingTotal: 2,
          pendingRecent: 2,
          oldestRecentAgeMinutes: 5,
          failedTotal: 0,
          stuck: false,
        },
      ]);
      const req = mockReq({}, {});
      const res = mockRes();

      await controller.getEventsHealth(req, res);

      expect(domainEventBacklogService.getBacklogSummary).toHaveBeenCalledWith(6, 15);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        summary: [
          {
            event: 'worker.qualified',
            pendingTotal: 2,
            pendingRecent: 2,
            oldestRecentAgeMinutes: 5,
            failedTotal: 0,
            stuck: false,
          },
        ],
        stuckCount: 0,
        worstOldestRecentAgeMinutes: 5,
        anaCareMirror: {
          stuckRecent: 0,
          oldestStuckAgeHours: 0,
          chronicTotal: 0,
          stuck: false,
        },
      });
    });

    /**
     * Regressão do incidente de 30/07/2026 (chave do Ana Care invalidada,
     * 58 prestadores presos por 11 dias sem ninguém ver).
     *
     * O alerta antigo era de BORDA: contava falhas numa janela de 5min, zerava
     * quando a rajada passava e mandava "[RESOLVED] Alert recovered" com o
     * sistema quebrado. Os testes abaixo travam a propriedade que conserta
     * isso: o WARN é função do ESTADO (existe alguém preso?), não de ter
     * havido falha nova nesta janela — logo o cron o reemite a cada ciclo e a
     * métrica não zera sozinha.
     */
    describe('espelho Ana Care (estado)', () => {
      const { logger } = jest.requireMock('@shared/logging');

      // o mock de módulo do logger é compartilhado entre os testes do arquivo
      beforeEach(() => {
        logger.warn.mockClear();
        logger.info.mockClear();
      });

      it('emite o WARN de estado quando existe preso — sem nenhuma falha nova', async () => {
        anaCareMirrorHealthService.getMirrorHealth.mockResolvedValue({
          stuckRecent: 20,
          oldestStuckAgeHours: 168.4,
          chronicTotal: 39,
          stuck: true,
        });

        await controller.getEventsHealth(mockReq({}, {}), mockRes());

        expect(logger.warn).toHaveBeenCalledWith(
          expect.objectContaining({
            msg: '[mirror/health] anacare mirror stuck',
            stuckRecent: 20,
            oldestStuckAgeHours: 168.4,
            chronicTotal: 39,
          }),
        );
      });

      it('reemite o MESMO WARN a cada ciclo do cron enquanto o estado durar', async () => {
        anaCareMirrorHealthService.getMirrorHealth.mockResolvedValue({
          stuckRecent: 20,
          oldestStuckAgeHours: 168.4,
          chronicTotal: 39,
          stuck: true,
        });

        // três ciclos consecutivos do scheduler de 5min
        await controller.getEventsHealth(mockReq({}, {}), mockRes());
        await controller.getEventsHealth(mockReq({}, {}), mockRes());
        await controller.getEventsHealth(mockReq({}, {}), mockRes());

        const warns = logger.warn.mock.calls.filter(
          (c: [{ msg: string }]) => c[0].msg === '[mirror/health] anacare mirror stuck',
        );
        expect(warns).toHaveLength(3);
      });

      it('cala só quando o backlog recente zera de verdade', async () => {
        anaCareMirrorHealthService.getMirrorHealth.mockResolvedValue({
          stuckRecent: 0,
          oldestStuckAgeHours: 0,
          chronicTotal: 39, // crônico continua, mas NÃO pagina
          stuck: false,
        });

        await controller.getEventsHealth(mockReq({}, {}), mockRes());

        const warns = logger.warn.mock.calls.filter(
          (c: [{ msg: string }]) => c[0].msg === '[mirror/health] anacare mirror stuck',
        );
        expect(warns).toHaveLength(0);
        expect(logger.info).toHaveBeenCalledWith(
          expect.objectContaining({ msg: '[mirror/health] ok', chronicTotal: 39 }),
        );
      });

      it('usa os defaults medidos (2h de limite, janela de recência de 7d)', async () => {
        await controller.getEventsHealth(mockReq({}, {}), mockRes());
        expect(anaCareMirrorHealthService.getMirrorHealth).toHaveBeenCalledWith(2, 168);
      });
    });

    describe('spec 048 — alarme de ESTADO dos lembretes de contato pendente do PT', () => {
      const { logger } = jest.requireMock('@shared/logging');
      beforeEach(() => {
        logger.warn.mockClear();
        logger.info.mockClear();
      });
      const comPt = (getHealth: jest.Mock) =>
        new InternalController(
          eventProcessor, outboxProcessor, bulkDispatchScheduler,
          domainEventBacklogService, anaCareMirrorHealthService, messagingRetentionService, { getHealth } as never,
        );

      it('com lembrete vencido há > 1 dia: WARN com o msg literal que a métrica filtra, a CADA ciclo, e o bloco sobe no JSON', async () => {
        const getHealth = jest.fn().mockResolvedValue({ overdue: 3, oldestOverdueHours: 49 });
        const c = comPt(getHealth);
        const res = mockRes();
        await c.getEventsHealth(mockReq({}, {}), res);
        await c.getEventsHealth(mockReq({}, {}), mockRes());

        expect(getHealth).toHaveBeenCalledWith(24);
        const warns = logger.warn.mock.calls.filter((x: [{ msg: string }]) => x[0].msg === '[pt-contact-reminders/health] overdue');
        expect(warns).toHaveLength(2);
        expect(warns[0][0]).toEqual({ msg: '[pt-contact-reminders/health] overdue', overdue: 3, oldestOverdueHours: 49 });
        expect((res.json as jest.Mock).mock.calls[0][0].ptContactReminders).toEqual({ overdue: 3, oldestOverdueHours: 49 });
      });

      it('sem atraso: info ok, nenhum WARN do PT', async () => {
        const c = comPt(jest.fn().mockResolvedValue({ overdue: 0, oldestOverdueHours: 0 }));
        await c.getEventsHealth(mockReq({}, {}), mockRes());
        expect(logger.warn.mock.calls.filter((x: [{ msg: string }]) => x[0].msg.startsWith('[pt-contact-reminders/health]'))).toHaveLength(0);
        expect(logger.info).toHaveBeenCalledWith({ msg: '[pt-contact-reminders/health] ok' });
      });

      it('sem o serviço injetado (testes antigos) o bloco é omitido e nada quebra', async () => {
        const res = mockRes();
        await controller.getEventsHealth(mockReq({}, {}), res);
        expect((res.json as jest.Mock).mock.calls[0][0]).not.toHaveProperty('ptContactReminders');
      });
    });

    describe('spec 069 F4 — alarme "a rotina diária do itinerário não rodou"', () => {
      const { logger } = jest.requireMock('@shared/logging');
      beforeEach(() => logger.warn.mockClear());
      const comItinerario = (getHealth: jest.Mock) =>
        new InternalController(
          eventProcessor, outboxProcessor, bulkDispatchScheduler,
          domainEventBacklogService, anaCareMirrorHealthService, messagingRetentionService, undefined, { getHealth } as never,
        );

      it('país sem rodada terminada: WARN com o msg literal que a métrica filtra (sem PII), a CADA ciclo, e o bloco sobe no JSON', async () => {
        const getHealth = jest.fn().mockResolvedValue({ missing: [{ country: 'AR', operationDate: '2026-11-02' }] });
        const c = comItinerario(getHealth);
        const res = mockRes();
        await c.getEventsHealth(mockReq({}, {}), res);
        await c.getEventsHealth(mockReq({}, {}), mockRes());
        const warns = logger.warn.mock.calls.filter((x: [{ msg: string }]) => x[0].msg === 'itinerary_daily_run_missing');
        expect(warns).toHaveLength(2);
        expect(warns[0][0]).toEqual({ msg: 'itinerary_daily_run_missing', country: 'AR', operationDate: '2026-11-02' });
        expect((res.json as jest.Mock).mock.calls[0][0].itineraryDailyRun).toEqual({ missing: [{ country: 'AR', operationDate: '2026-11-02' }] });
      });

      it('D2a: rotina terminada COM falhas → WARN itinerary_daily_run_failures (country, operationDate, failures — sem PII) a cada ciclo; sem falhas não emite', async () => {
        const getHealth = jest.fn().mockResolvedValue({ missing: [], failed: [{ country: 'AR', operationDate: '2026-11-02', failures: 2 }] });
        await comItinerario(getHealth).getEventsHealth(mockReq({}, {}), mockRes());
        const warns = logger.warn.mock.calls.filter((x: [{ msg: string }]) => x[0].msg === 'itinerary_daily_run_failures');
        expect(warns).toHaveLength(1);
        expect(warns[0][0]).toEqual({ msg: 'itinerary_daily_run_failures', country: 'AR', operationDate: '2026-11-02', failures: 2 });
        logger.warn.mockClear();
        await comItinerario(jest.fn().mockResolvedValue({ missing: [], failed: [] })).getEventsHealth(mockReq({}, {}), mockRes());
        expect(logger.warn.mock.calls.filter((x: [{ msg: string }]) => x[0].msg === 'itinerary_daily_run_failures')).toHaveLength(0);
      });

      it('tudo rodou: nenhum WARN; sem o serviço injetado o bloco é omitido', async () => {
        await comItinerario(jest.fn().mockResolvedValue({ missing: [] })).getEventsHealth(mockReq({}, {}), mockRes());
        expect(logger.warn.mock.calls.filter((x: [{ msg: string }]) => x[0].msg === 'itinerary_daily_run_missing')).toHaveLength(0);
        const res = mockRes();
        await controller.getEventsHealth(mockReq({}, {}), res);
        expect((res.json as jest.Mock).mock.calls[0][0]).not.toHaveProperty('itineraryDailyRun');
      });
    });

    describe('spec 095 F4 — alarmes do webhook do Talentum', () => {
      const { logger } = jest.requireMock('@shared/logging');
      beforeEach(() => logger.warn.mockClear());
      const comTalentum = (getHealth: jest.Mock) =>
        new InternalController(
          eventProcessor, outboxProcessor, bulkDispatchScheduler,
          domainEventBacklogService, anaCareMirrorHealthService, messagingRetentionService, undefined, undefined, { getHealth } as never,
        );
      const alarmes = () => logger.warn.mock.calls.filter((x: [{ msg: string }]) => x[0].msg === 'talentum_webhook_alarm');

      it('inbox_falha = 2 → WARN talentum_webhook_alarm {alarme, quantidade}; só o alarme > 0; bloco sobe no JSON', async () => {
        const h = { inbox_falha: 2, inbox_pendente: 0, veredito_ausente: 0, silencio: 0 };
        const res = mockRes();
        await comTalentum(jest.fn().mockResolvedValue(h)).getEventsHealth(mockReq({}, {}), res);
        expect(alarmes()).toHaveLength(1);
        expect(alarmes()[0][0]).toEqual({ msg: 'talentum_webhook_alarm', alarme: 'inbox_falha', quantidade: 2 });
        expect((res.json as jest.Mock).mock.calls[0][0].talentumWebhook).toEqual(h);
      });

      it('o laço do health chama o sino do ciclo com a contagem e o MESMO relógio (depois do WARN)', async () => {
        const h = { inbox_falha: 2, inbox_pendente: 0, veredito_ausente: 0, silencio: 0 };
        const notifyCycle = jest.fn().mockResolvedValue(undefined);
        const getHealth = jest.fn().mockResolvedValue(h);
        const c = new InternalController(
          eventProcessor, outboxProcessor, bulkDispatchScheduler,
          domainEventBacklogService, anaCareMirrorHealthService, messagingRetentionService, undefined, undefined, { getHealth } as never, { notifyCycle },
        );
        await c.getEventsHealth(mockReq({}, {}), mockRes());
        expect(notifyCycle).toHaveBeenCalledTimes(1);
        expect(notifyCycle).toHaveBeenCalledWith(h, getHealth.mock.calls[0][0]);
      });

      it('detector que lança (getHealth) → WARN talentum_webhook_alarm {alarme: detector_falhou} sem a mensagem do erro; health segue 200', async () => {
        const res = mockRes();
        await comTalentum(jest.fn().mockRejectedValue(new Error('linha com dado sensivel'))).getEventsHealth(mockReq({}, {}), res);
        expect(alarmes()).toHaveLength(1);
        expect(alarmes()[0][0]).toEqual({ msg: 'talentum_webhook_alarm', alarme: 'detector_falhou' });
        expect(JSON.stringify(alarmes())).not.toContain('sensivel');
        expect(res.status).toHaveBeenCalledWith(200);
      });

      it('tudo 0 → nenhum WARN; detector que falha não derruba o health (200); sem o serviço o bloco é omitido', async () => {
        await comTalentum(jest.fn().mockResolvedValue({ inbox_falha: 0, inbox_pendente: 0, veredito_ausente: 0, silencio: 0 })).getEventsHealth(mockReq({}, {}), mockRes());
        expect(alarmes()).toHaveLength(0);
        const res = mockRes();
        await comTalentum(jest.fn().mockRejectedValue(new Error('boom'))).getEventsHealth(mockReq({}, {}), res);
        expect(res.status).toHaveBeenCalledWith(200);
        expect((res.json as jest.Mock).mock.calls[0][0]).not.toHaveProperty('talentumWebhook');
        const res2 = mockRes();
        await controller.getEventsHealth(mockReq({}, {}), res2);
        expect((res2.json as jest.Mock).mock.calls[0][0]).not.toHaveProperty('talentumWebhook');
      });
    });

    it('parses recentWindowHours/stuckThresholdMinutes from query', async () => {
      const req = mockReq({}, { recentWindowHours: '12', stuckThresholdMinutes: '30' });
      const res = mockRes();

      await controller.getEventsHealth(req, res);

      expect(domainEventBacklogService.getBacklogSummary).toHaveBeenCalledWith(12, 30);
    });

    it('returns 400 for invalid query params', async () => {
      const req = mockReq({}, { recentWindowHours: 'not-a-number' });
      const res = mockRes();

      await controller.getEventsHealth(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(domainEventBacklogService.getBacklogSummary).not.toHaveBeenCalled();
    });

    it('computes stuckCount from rows with stuck=true', async () => {
      domainEventBacklogService.getBacklogSummary.mockResolvedValue([
        { event: 'a', pendingTotal: 1, pendingRecent: 1, oldestRecentAgeMinutes: 20, failedTotal: 0, stuck: true },
        { event: 'b', pendingTotal: 1, pendingRecent: 1, oldestRecentAgeMinutes: 2, failedTotal: 0, stuck: false },
      ]);
      const res = mockRes();

      await controller.getEventsHealth(mockReq(), res);

      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ stuckCount: 1, worstOldestRecentAgeMinutes: 20 }),
      );
    });

    it('returns 500 on unexpected error', async () => {
      domainEventBacklogService.getBacklogSummary.mockRejectedValue(new Error('db down'));
      const res = mockRes();

      await controller.getEventsHealth(mockReq(), res);

      expect(res.status).toHaveBeenCalledWith(500);
    });
  });

  // ─── processBulkDispatch ───────────────────────────────────────────

  describe('processBulkDispatch', () => {
    it('delegates to bulkDispatchScheduler.run() and returns result', async () => {
      const res = mockRes();
      await controller.processBulkDispatch(mockReq(), res);

      expect(bulkDispatchScheduler.run).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ success: true, total: 10, sent: 8, errors: 2 });
    });

    it('returns 500 on error', async () => {
      bulkDispatchScheduler.run.mockRejectedValue(new Error('dispatch failed'));
      const res = mockRes();
      await controller.processBulkDispatch(mockReq(), res);

      expect(res.status).toHaveBeenCalledWith(500);
    });
  });
});
