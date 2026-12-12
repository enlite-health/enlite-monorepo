/**
 * OutboxProcessor.test.ts
 *
 * Testa processamento event-driven de mensagens da outbox.
 *
 * Cenários:
 * 1. processById() processa uma mensagem individual com sucesso
 * 2. processById() retorna silenciosamente se mensagem não existe
 * 3. processById() retorna silenciosamente se mensagem já foi enviada (idempotente)
 * 4. processById() marca como failed após MAX_ATTEMPTS
 * 5. processBatch() processa múltiplas mensagens pending
 * 6. processBatch() não faz nada quando não há mensagens pending
 * 7. processOne() marca failed quando worker não encontrado
 * 8. processOne() marca failed quando worker sem telefone
 */

import { OutboxProcessor } from '../OutboxProcessor';
import { PROVIDER_NO_RESPONSE_ERROR } from '../../domain/outboxOutcome';

// Mock KMSEncryptionService
jest.mock('@shared/security/KMSEncryptionService', () => ({
  KMSEncryptionService: jest.fn().mockImplementation(() => ({
    decrypt: jest.fn().mockResolvedValue('+5491100001111'),
  })),
}));

// Mock TokenService
jest.mock('../TokenService', () => ({
  TokenService: jest.fn().mockImplementation(() => ({
    resolveVariables: jest.fn().mockImplementation((vars: Record<string, string>) => Promise.resolve(vars)),
  })),
}));

// Mock loggingAls, logger and reportError
jest.mock('@shared/logging', () => ({
  loggingAls: {
    run: jest.fn().mockImplementation(
      (_ctx: unknown, fn: () => Promise<void>) => fn(),
    ),
  },
  logger: {
    warn: jest.fn(),
    info: jest.fn(),
    error: jest.fn(),
    child: jest.fn().mockReturnThis(),
  },
  reportError: jest.fn(),
}));

import { loggingAls, logger, reportError } from '@shared/logging';

describe('OutboxProcessor', () => {
  let mockMessaging: { sendWhatsApp: jest.Mock };
  let mockQuery: jest.Mock;
  let mockDb: { query: jest.Mock };
  let processor: OutboxProcessor;
  let mockSleep: jest.Mock;

  beforeEach(() => {
    mockMessaging = {
      sendWhatsApp: jest.fn().mockResolvedValue({
        isFailure: false,
        getValue: () => ({ externalId: 'twilio-sid-123' }),
      }),
    };
    mockQuery = jest.fn();
    mockDb = { query: mockQuery };
    mockSleep = jest.fn().mockResolvedValue(undefined);
    processor = new OutboxProcessor(mockMessaging as any, mockDb as any, mockSleep);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  // ─── processById ─────────────────────────────────────────────────

  describe('processById', () => {
    it('processa uma mensagem individual com sucesso', async () => {
      const outboxRow = {
        id: 'ob-1',
        worker_id: 'w-1',
        template_slug: 'welcome',
        variables: { name: 'Juan' },
        attempts: 0,
        trace_id: 'trace-abc-123',
      };

      mockQuery
        // SELECT outbox row
        .mockResolvedValueOnce({ rows: [outboxRow] })
        // SELECT worker phone + messaging_channel canônico
        .mockResolvedValueOnce({ rows: [{ whatsapp_phone_encrypted: 'enc-phone', phone: null, messaging_channel: 'twilio' }] })
        // UPDATE outbox status = 'sent'
        .mockResolvedValueOnce({ rows: [] })
        // INSERT whatsapp_bulk_dispatch_logs (source='outbox')
        .mockResolvedValueOnce({ rows: [] });

      await processor.processById('ob-1');

      expect(mockMessaging.sendWhatsApp).toHaveBeenCalledWith({
        to: '+5491100001111',
        templateSlug: 'welcome',
        variables: { name: 'Juan' },
        channel: 'twilio',
      });

      // Verifica UPDATE para 'sent'
      const updateCall = mockQuery.mock.calls[2];
      expect(updateCall[0]).toContain("status = 'sent'");
      expect(updateCall[1]).toContain('ob-1');
      expect(updateCall[1]).toContain('twilio');

      // Verifica INSERT de log com source='outbox'
      const logCall = mockQuery.mock.calls[3];
      expect(logCall[0]).toContain('whatsapp_bulk_dispatch_logs');
      expect(logCall[0]).toContain("'outbox'");
      expect(logCall[1][2]).toBe('system:outbox:ob-1');
      // Sem job_posting_id (mensagem não é de vaga) NÃO carimba messaged_at.
      expect(mockQuery.mock.calls).toHaveLength(4);
    });

    // D200.9: convite automático de vaga carimba messaged_at, como o manual.
    it('mensagem de VAGA enviada → grava messaged_at na candidatura (worker × vaga)', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [{ id: 'ob-2', worker_id: 'w-1', job_posting_id: 'jp-9', template_slug: 'ar_vacancy_match_complete', variables: {}, attempts: 0, trace_id: 't' }] })
        .mockResolvedValueOnce({ rows: [{ whatsapp_phone_encrypted: 'enc-phone', phone: null, messaging_channel: 'twilio' }] })
        .mockResolvedValueOnce({ rows: [] }) // UPDATE outbox sent
        .mockResolvedValueOnce({ rows: [] }) // INSERT log
        .mockResolvedValueOnce({ rows: [] }); // UPDATE messaged_at

      await processor.processById('ob-2');

      const [sql, params] = mockQuery.mock.calls[4];
      expect(sql).toMatch(/UPDATE worker_job_applications/);
      expect(sql).toMatch(/SET messaged_at = NOW\(\)/);
      expect(params).toEqual(['w-1', 'jp-9']);
      // Evento que o monitor diário (e2e-prod) lê como evidência de que o serviço rodou.
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ outboxId: 'ob-2', workerId: 'w-1', jobPostingId: 'jp-9' }),
        'outbox.messaged_at.updated',
      );
    });

    it('falha ao gravar messaged_at é best-effort: a mensagem continua marcada como enviada', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [{ id: 'ob-3', worker_id: 'w-1', job_posting_id: 'jp-9', template_slug: 'ar_vacancy_match_complete', variables: {}, attempts: 0, trace_id: 't' }] })
        .mockResolvedValueOnce({ rows: [{ whatsapp_phone_encrypted: 'enc-phone', phone: null, messaging_channel: 'twilio' }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] })
        .mockRejectedValueOnce(new Error('lock timeout'));

      await expect(processor.processById('ob-3')).resolves.toBeUndefined();
      expect(mockQuery.mock.calls[2][0]).toContain("status = 'sent'");
      // Evento que acende o alerta do monitor diário.
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ outboxId: 'ob-3', error: 'lock timeout' }),
        'outbox.messaged_at.failed',
      );
      expect(logger.info).not.toHaveBeenCalledWith(expect.anything(), 'outbox.messaged_at.updated');
    });

    it('retorna silenciosamente se mensagem não existe', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await processor.processById('ob-nonexistent');

      expect(mockMessaging.sendWhatsApp).not.toHaveBeenCalled();
      expect(mockQuery).toHaveBeenCalledTimes(1);
    });

    it('retorna silenciosamente se mensagem já foi enviada (idempotente)', async () => {
      // Query retorna vazio porque WHERE status = 'pending' não encontra mensagem já enviada
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await processor.processById('ob-already-sent');

      expect(mockMessaging.sendWhatsApp).not.toHaveBeenCalled();
    });

    it('injeta trace_id da row no contexto ALS', async () => {
      const outboxRow = {
        id: 'ob-trace',
        worker_id: 'w-trace',
        template_slug: 'tpl',
        variables: {},
        attempts: 0,
        trace_id: 'my-trace-id-xyz',
      };

      mockQuery
        .mockResolvedValueOnce({ rows: [outboxRow] })
        .mockResolvedValueOnce({ rows: [{ whatsapp_phone_encrypted: null, phone: '+54911' }] })
        .mockResolvedValueOnce({ rows: [] })
        // INSERT log (source='outbox')
        .mockResolvedValueOnce({ rows: [] });

      await processor.processById('ob-trace');

      expect(loggingAls.run).toHaveBeenCalledWith(
        expect.objectContaining({ traceId: 'my-trace-id-xyz', workerId: 'w-trace' }),
        expect.any(Function),
      );
    });

    it('gera traceId UUID quando trace_id é null', async () => {
      const outboxRow = {
        id: 'ob-notrace',
        worker_id: 'w-notrace',
        template_slug: 'tpl',
        variables: {},
        attempts: 0,
        trace_id: null,
      };

      mockQuery
        .mockResolvedValueOnce({ rows: [outboxRow] })
        .mockResolvedValueOnce({ rows: [{ whatsapp_phone_encrypted: null, phone: '+54911' }] })
        .mockResolvedValueOnce({ rows: [] })
        // INSERT log (source='outbox')
        .mockResolvedValueOnce({ rows: [] });

      await processor.processById('ob-notrace');

      expect(loggingAls.run).toHaveBeenCalledWith(
        expect.objectContaining({ workerId: 'w-notrace' }),
        expect.any(Function),
      );
      const ctx = (loggingAls.run as jest.Mock).mock.calls[0][0];
      // Should be a UUID (not null/undefined)
      expect(typeof ctx.traceId).toBe('string');
      expect(ctx.traceId.length).toBeGreaterThan(0);
    });

    it('marca como failed após MAX_ATTEMPTS falhas', async () => {
      const outboxRow = {
        id: 'ob-2',
        worker_id: 'w-2',
        template_slug: 'reminder',
        variables: {},
        attempts: 2, // Já tem 2 tentativas, esta será a 3ª (MAX)
        trace_id: null,
      };

      mockQuery
        .mockResolvedValueOnce({ rows: [outboxRow] })
        .mockResolvedValueOnce({ rows: [{ whatsapp_phone_encrypted: null, phone: '+5491100002222' }] })
        .mockResolvedValueOnce({ rows: [] }) // UPDATE outbox status='failed'
        .mockResolvedValueOnce({ rows: [] }); // INSERT whatsapp_bulk_dispatch_logs status='error'

      mockMessaging.sendWhatsApp.mockResolvedValueOnce({
        isFailure: true,
        error: 'Twilio error',
      });

      await processor.processById('ob-2');

      // Verifica UPDATE com status='failed' (attempts 2+1=3 >= MAX_ATTEMPTS)
      const updateCall = mockQuery.mock.calls[2];
      expect(updateCall[0]).toContain('status = $2');
      expect(updateCall[1][1]).toBe('failed');

      // Verifica INSERT de log com status='error' e source='outbox'
      const logCall = mockQuery.mock.calls[3];
      expect(logCall[0]).toContain('whatsapp_bulk_dispatch_logs');
      expect(logCall[0]).toContain("'error'");
      expect(logCall[0]).toContain("'outbox'");
      expect(logCall[1][2]).toBe('system:outbox:ob-2');
    });

    // Os logs em whatsapp_bulk_dispatch_logs são best-effort: falhar neles NÃO desfaz o estado da mensagem.
    it('INSERT do log de sucesso falha → mensagem continua sent, erro reportado', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [{ id: 'ob-ls', worker_id: 'w-1', job_posting_id: null, template_slug: 'welcome', variables: {}, attempts: 0, trace_id: 't' }] })
        .mockResolvedValueOnce({ rows: [{ whatsapp_phone_encrypted: null, phone: '+54911', messaging_channel: 'twilio' }] })
        .mockResolvedValueOnce({ rows: [] }) // UPDATE sent
        .mockRejectedValueOnce(new Error('log table locked')); // INSERT log

      await expect(processor.processById('ob-ls')).resolves.toBeUndefined();
      expect(mockQuery.mock.calls[2][0]).toContain("status = 'sent'");
      expect(reportError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ source: 'OutboxProcessor:logSent', outboxId: 'ob-ls' }));
    });

    it('INSERT do log de falha definitiva falha → mensagem continua failed, erro reportado', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [{ id: 'ob-lf', worker_id: 'w-2', job_posting_id: null, template_slug: 'reminder', variables: {}, attempts: 2, trace_id: null }] })
        .mockResolvedValueOnce({ rows: [{ whatsapp_phone_encrypted: null, phone: '+54911', messaging_channel: 'twilio' }] })
        .mockResolvedValueOnce({ rows: [] }) // UPDATE failed
        .mockRejectedValueOnce(new Error('log table locked')); // INSERT log error
      mockMessaging.sendWhatsApp.mockResolvedValueOnce({ isFailure: true, error: 'Twilio error' });

      await expect(processor.processById('ob-lf')).resolves.toBeUndefined();
      expect(mockQuery.mock.calls[2][1][1]).toBe('failed');
      expect(reportError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ source: 'OutboxProcessor:logFailed', outboxId: 'ob-lf' }));
    });
  });

  // ─── processBatch ────────────────────────────────────────────────

  describe('processBatch', () => {
    it('processa múltiplas mensagens pending', async () => {
      const rows = [
        { id: 'ob-10', worker_id: 'w-10', template_slug: 'tpl', variables: {}, attempts: 0, trace_id: 'tid-10' },
        { id: 'ob-11', worker_id: 'w-11', template_slug: 'tpl', variables: {}, attempts: 0, trace_id: null },
      ];

      mockQuery
        // markStalePendingAsFailed (TD-023) + ramo `sending` velho (DF-7)
        .mockResolvedValueOnce({ rows: [], rowCount: 0 })
        .mockResolvedValueOnce({ rows: [], rowCount: 0 })
        // fetchPending (reserva em lote, DF-2)
        .mockResolvedValueOnce({ rows })
        // processOne row 1: SELECT worker
        .mockResolvedValueOnce({ rows: [{ whatsapp_phone_encrypted: null, phone: '+5491100003333' }] })
        // processOne row 1: UPDATE sent
        .mockResolvedValueOnce({ rows: [] })
        // processOne row 1: INSERT log (source='outbox')
        .mockResolvedValueOnce({ rows: [] })
        // processOne row 2: SELECT worker
        .mockResolvedValueOnce({ rows: [{ whatsapp_phone_encrypted: null, phone: '+5491100004444' }] })
        // processOne row 2: UPDATE sent
        .mockResolvedValueOnce({ rows: [] })
        // processOne row 2: INSERT log (source='outbox')
        .mockResolvedValueOnce({ rows: [] });

      await processor.processBatch();

      expect(mockMessaging.sendWhatsApp).toHaveBeenCalledTimes(2);
      // DF-3: espaça os envios (n-1 pausas de >= 2 s)
      expect(mockSleep).toHaveBeenCalledTimes(1);
      expect(mockSleep.mock.calls[0][0]).toBeGreaterThanOrEqual(2000);
    });

    it('não faz nada quando não há mensagens pending', async () => {
      mockQuery
        // markStalePendingAsFailed (TD-023) — 0 rows neutralizadas
        .mockResolvedValueOnce({ rows: [], rowCount: 0 })
        .mockResolvedValueOnce({ rows: [], rowCount: 0 })
        // fetchPending — vazio
        .mockResolvedValueOnce({ rows: [] });

      await processor.processBatch();

      expect(mockMessaging.sendWhatsApp).not.toHaveBeenCalled();
      expect(mockQuery).toHaveBeenCalledTimes(3);
    });

    it('TD-023: loga warn quando markStalePendingAsFailed neutraliza rows velhas', async () => {
      mockQuery
        // markStalePendingAsFailed neutraliza 3 rows
        .mockResolvedValueOnce({ rows: [{ id: 'old-1' }, { id: 'old-2' }, { id: 'old-3' }], rowCount: 3 })
        .mockResolvedValueOnce({ rows: [], rowCount: 0 })
        // fetchPending — vazio (todas as velhas foram marcadas)
        .mockResolvedValueOnce({ rows: [] });

      await processor.processBatch();

      expect(mockMessaging.sendWhatsApp).not.toHaveBeenCalled();
      // Confirma que primeira query é o UPDATE de markStale, segunda é o SELECT de pending
      const calls = mockQuery.mock.calls;
      expect(calls[0][0]).toContain("auto-failed: pending exceeded");
      expect(calls[1][0]).toContain("status = 'sending'");
      expect(calls[2][0]).toContain("FROM messaging_outbox");
    });
  });

  // ─── processOne edge cases ───────────────────────────────────────

  describe('processOne edge cases', () => {
    it('marca failed quando worker não encontrado', async () => {
      const outboxRow = {
        id: 'ob-3',
        worker_id: 'w-gone',
        template_slug: 'tpl',
        variables: {},
        attempts: 0,
        trace_id: null,
      };

      mockQuery
        .mockResolvedValueOnce({ rows: [outboxRow] })
        // Worker não encontrado
        .mockResolvedValueOnce({ rows: [] })
        // markFailed
        .mockResolvedValueOnce({ rows: [] });

      await processor.processById('ob-3');

      expect(mockMessaging.sendWhatsApp).not.toHaveBeenCalled();
      const failCall = mockQuery.mock.calls[2];
      expect(failCall[0]).toContain("status = 'failed'");
      expect(failCall[1][1]).toBe('Worker não encontrado');
    });

    it('marca failed quando worker sem telefone', async () => {
      const outboxRow = {
        id: 'ob-4',
        worker_id: 'w-nophone',
        template_slug: 'tpl',
        variables: {},
        attempts: 0,
        trace_id: null,
      };

      mockQuery
        .mockResolvedValueOnce({ rows: [outboxRow] })
        // Worker sem telefone
        .mockResolvedValueOnce({ rows: [{ whatsapp_phone_encrypted: null, phone: null }] })
        // markFailed
        .mockResolvedValueOnce({ rows: [] });

      await processor.processById('ob-4');

      expect(mockMessaging.sendWhatsApp).not.toHaveBeenCalled();
      const failCall = mockQuery.mock.calls[2];
      expect(failCall[0]).toContain("status = 'failed'");
      expect(failCall[1][1]).toBe('Worker sem telefone cadastrado');
    });

    it('worker em opt-out → NÃO envia e marca suppressed (guard do incidente 2026-07-10)', async () => {
      const outboxRow = {
        id: 'ob-optout',
        worker_id: 'w-optout',
        template_slug: 'ar_vacancy_match_complete',
        variables: {},
        attempts: 0,
        trace_id: null,
      };

      mockQuery
        .mockResolvedValueOnce({ rows: [outboxRow] })
        // Worker COM telefone válido, mas opted_out=true
        .mockResolvedValueOnce({
          rows: [{ whatsapp_phone_encrypted: 'enc', phone: '+5491100002222', messaging_channel: 'twilio', opted_out: true }],
        })
        // UPDATE status='suppressed'
        .mockResolvedValueOnce({ rows: [] });

      await processor.processById('ob-optout');

      // O ponto central: mesmo com telefone válido, NÃO envia.
      expect(mockMessaging.sendWhatsApp).not.toHaveBeenCalled();
      const call = mockQuery.mock.calls[2];
      expect(call[0]).toContain("status = 'suppressed'");
      expect(call[1]).toContain('ob-optout');
    });

    it('worker is_test → NÃO envia e marca suppressed (fixture de prod nunca vira mensagem real)', async () => {
      const outboxRow = {
        id: 'ob-istest',
        worker_id: 'w-istest',
        template_slug: 'qualified_worker_request',
        variables: {},
        attempts: 0,
        trace_id: null,
      };

      mockQuery
        .mockResolvedValueOnce({ rows: [outboxRow] })
        // Worker COM telefone válido e SEM opt-out — só a marca de teste bloqueia.
        .mockResolvedValueOnce({
          rows: [{ whatsapp_phone_encrypted: 'enc', phone: '+5491100003333', messaging_channel: 'twilio', opted_out: false, is_test: true }],
        })
        .mockResolvedValueOnce({ rows: [] });

      await processor.processById('ob-istest');

      expect(mockMessaging.sendWhatsApp).not.toHaveBeenCalled();
      const call = mockQuery.mock.calls[2];
      expect(call[0]).toContain("status = 'suppressed'");
      expect(call[0]).toContain('is_test fixture');
      expect(call[1]).toContain('ob-istest');
    });

    it('CONTROLE POSITIVO: worker NÃO-is_test com telefone válido CONTINUA enviando', async () => {
      const outboxRow = {
        id: 'ob-real',
        worker_id: 'w-real',
        template_slug: 'qualified_worker_request',
        variables: {},
        attempts: 0,
        trace_id: null,
      };

      mockQuery
        .mockResolvedValueOnce({ rows: [outboxRow] })
        .mockResolvedValueOnce({
          rows: [{ whatsapp_phone_encrypted: 'enc', phone: '+5491100004444', messaging_channel: 'twilio', opted_out: false, is_test: false }],
        })
        .mockResolvedValue({ rows: [] });

      await processor.processById('ob-real');

      // Sem este teste, o guard acima "passaria" mesmo se eu tivesse bloqueado TODO envio.
      expect(mockMessaging.sendWhatsApp).toHaveBeenCalledTimes(1);
    });

    it('is_test tem precedência sobre opt-out: fixture não consome nem a checagem de supressão', async () => {
      const outboxRow = {
        id: 'ob-ambos',
        worker_id: 'w-ambos',
        template_slug: 'qualified_worker_request',
        variables: {},
        attempts: 0,
        trace_id: null,
      };

      mockQuery
        .mockResolvedValueOnce({ rows: [outboxRow] })
        .mockResolvedValueOnce({
          rows: [{ whatsapp_phone_encrypted: 'enc', phone: '+5491100005555', messaging_channel: 'twilio', opted_out: true, is_test: true }],
        })
        .mockResolvedValueOnce({ rows: [] });

      await processor.processById('ob-ambos');

      expect(mockMessaging.sendWhatsApp).not.toHaveBeenCalled();
      // A razão registrada é a de TESTE, não a de opt-out — o guard de is_test vem antes.
      expect(mockQuery.mock.calls[2][0]).toContain('is_test fixture');
    });
  });

  // ─── Reserva e soltura (spec 103) ─────────────────────────────────

  describe('reserva (claim) e soltura', () => {
    const row = { id: 'ob-c', worker_id: 'w-c', job_posting_id: null, template_slug: 'tpl', variables: {}, attempts: 0, trace_id: null };
    const workerOk = { rows: [{ whatsapp_phone_encrypted: null, phone: '+5491100005555', messaging_channel: 'twilio', opted_out: false, is_test: false }] };

    it('DF-1: processById reserva com UPDATE ... WHERE status = pending ... RETURNING', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });
      await processor.processById('ob-c');
      const [sql] = mockQuery.mock.calls[0];
      expect(sql).toContain("SET status = 'sending'");
      expect(sql).toContain("status = 'pending'");
      expect(sql).toContain('RETURNING');
    });

    it('claim perdido → loga outbox.claim.lost só com o id e não envia', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });
      await processor.processById('ob-lost');
      expect(logger.info).toHaveBeenCalledWith({ outboxId: 'ob-lost' }, 'outbox.claim.lost');
      expect(mockMessaging.sendWhatsApp).not.toHaveBeenCalled();
    });

    it('DF-2: fetchPending reserva com SKIP LOCKED, carência de 15 min e limite de 25', async () => {
      mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });
      await processor.processBatch();
      const claim = mockQuery.mock.calls[2];
      expect(claim[0]).toContain('FOR UPDATE SKIP LOCKED');
      expect(claim[0]).toContain("15 * INTERVAL '1 minute'");
      expect(claim[0]).not.toContain('undefined');
      expect(claim[1][1]).toBe(25);
    });

    it('DF-7: o ramo sending velho usa 10 min e marca failed com unknown outcome: crash', async () => {
      mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });
      await processor.processBatch();
      const [sql, params] = mockQuery.mock.calls[1];
      expect(sql).toContain("10 * INTERVAL '1 minute'");
      expect(sql).not.toContain('undefined');
      expect(params).toEqual(['unknown outcome: crash during send']);
    });

    it('DF-5: exceção ANTES do provedor devolve a pending (attempts+1), grava só o nome da classe e relança', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [row] })
        .mockRejectedValueOnce(Object.assign(new TypeError('segredo +5491100005555'), {}))
        .mockResolvedValueOnce({ rows: [] }); // release

      await expect(processor.processById('ob-c')).rejects.toThrow(TypeError);

      expect(mockMessaging.sendWhatsApp).not.toHaveBeenCalled();
      const [sql, params] = mockQuery.mock.calls[2];
      expect(sql).toContain("status = 'sending'");
      expect(params).toEqual([1, 'pending', 'pre-send error: TypeError', 'ob-c']);
      expect(JSON.stringify(params)).not.toContain('5491100005555');
    });

    it('DF-5: exceção antes do provedor na ÚLTIMA tentativa → failed', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [{ ...row, attempts: 2 }] })
        .mockRejectedValueOnce(new Error('kms'))
        .mockResolvedValueOnce({ rows: [] });
      await expect(processor.processById('ob-c')).rejects.toThrow();
      expect(mockQuery.mock.calls[2][1]).toEqual([3, 'failed', 'pre-send error: Error', 'ob-c']);
    });

    it('CA-11 (unit): exceção DEPOIS do provedor NÃO devolve a pending — nenhuma query de soltura', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [row] })
        .mockResolvedValueOnce(workerOk)
        .mockRejectedValueOnce(new Error('db caiu no UPDATE sent'));

      await expect(processor.processById('ob-c')).rejects.toThrow('db caiu');

      expect(mockMessaging.sendWhatsApp).toHaveBeenCalledTimes(1);
      expect(mockQuery).toHaveBeenCalledTimes(3);
      const sqls = mockQuery.mock.calls.map((c) => String(c[0]));
      expect(sqls.some((q) => q.includes("SET status = 'pending'"))).toBe(false);
    });

    it('DF-6: PROVIDER_NO_RESPONSE_ERROR → failed direto (sem retry), unknown outcome, mesmo na 1ª tentativa', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [row] })
        .mockResolvedValueOnce(workerOk)
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });
      mockMessaging.sendWhatsApp.mockResolvedValueOnce({ isFailure: true, error: PROVIDER_NO_RESPONSE_ERROR });

      await processor.processById('ob-c');

      expect(mockQuery.mock.calls[2][1]).toEqual([1, 'failed', 'unknown outcome: provider no response', 'ob-c']);
      expect(mockQuery.mock.calls[3][1][4]).toBe('unknown outcome: provider no response');
    });

    it('recusa comum (4xx) na 1ª tentativa continua voltando a pending com attempts+1', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [row] })
        .mockResolvedValueOnce(workerOk)
        .mockResolvedValueOnce({ rows: [] });
      mockMessaging.sendWhatsApp.mockResolvedValueOnce({ isFailure: true, error: 'Twilio error: x' });

      await processor.processById('ob-c');

      expect(mockQuery.mock.calls[2][1]).toEqual([1, 'pending', 'Twilio error: x', 'ob-c']);
    });

    it('erro numa linha do sweep não aborta as demais já reservadas', async () => {
      const r2 = { ...row, id: 'ob-d' };
      mockQuery
        .mockResolvedValueOnce({ rows: [], rowCount: 0 })
        .mockResolvedValueOnce({ rows: [], rowCount: 0 })
        .mockResolvedValueOnce({ rows: [row, r2] })
        .mockRejectedValueOnce(new Error('x')) // worker select da 1ª
        .mockResolvedValueOnce({ rows: [] }) // release da 1ª
        .mockResolvedValueOnce(workerOk) // 2ª
        .mockResolvedValue({ rows: [] });

      await processor.processBatch();

      expect(mockMessaging.sendWhatsApp).toHaveBeenCalledTimes(1);
    });
  });

  // ─── Verifica que não existem mais start/stop/timer ───────────────

  describe('API surface', () => {
    it('não expõe mais start() nem stop()', () => {
      expect((processor as any).start).toBeUndefined();
      expect((processor as any).stop).toBeUndefined();
      expect((processor as any).timer).toBeUndefined();
    });
  });

  // ─── Roteamento por canal (fundação messaging_channel) ────────────

  describe('canal por worker (roteamento)', () => {
    const baseRow = {
      id: 'ob-ch-1',
      worker_id: 'w-ch-1',
      template_slug: 'tpl',
      variables: {},
      attempts: 0,
      trace_id: null,
    };

    afterEach(() => {
      delete process.env.PERISKOPE_DAILY_CAP;
    });

    it('resolve messaging_channel canônico via LEFT JOIN merged_into_id (SQL)', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [baseRow] })
        .mockResolvedValueOnce({ rows: [{ whatsapp_phone_encrypted: null, phone: '+5491100005555', messaging_channel: 'twilio' }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });

      await processor.processById('ob-ch-1');

      const workerSelectCall = mockQuery.mock.calls[1];
      expect(workerSelectCall[0]).toContain('LEFT JOIN workers w2');
      expect(workerSelectCall[0]).toContain('w2.id = w1.merged_into_id');
      expect(workerSelectCall[0]).toContain('COALESCE(w2.messaging_channel, w1.messaging_channel)');
    });

    it('worker canônico está em periskope (via merge) → sendWhatsApp recebe channel=periskope', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [baseRow] })
        .mockResolvedValueOnce({ rows: [{ whatsapp_phone_encrypted: null, phone: '+5491100005555', messaging_channel: 'periskope' }] })
        // COUNT do teto diário (canal periskope)
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });

      await processor.processById('ob-ch-1');

      expect(mockMessaging.sendWhatsApp).toHaveBeenCalledWith(
        expect.objectContaining({ channel: 'periskope' }),
      );
    });

    it('CA-6: convite de vaga sai SEMPRE pela Twilio, mesmo com o canal do prestador em periskope; outro template segue o canal', async () => {
      for (const [slug, expected] of [
        ['ar_vacancy_match_complete', 'twilio'],
        ['ar_vacancy_match_incomplete', 'twilio'],
        ['tpl', 'periskope'], // controle: a força vale SÓ para convite
      ] as const) {
        mockMessaging.sendWhatsApp.mockClear();
        mockQuery.mockReset();
        mockQuery
          .mockResolvedValueOnce({ rows: [{ ...baseRow, template_slug: slug }] })
          .mockResolvedValueOnce({ rows: [{ whatsapp_phone_encrypted: null, phone: '+5491100005555', messaging_channel: 'periskope' }] })
          .mockResolvedValueOnce({ rows: [{ count: '0' }] }) // teto Periskope (só consultado no canal periskope)
          .mockResolvedValueOnce({ rows: [] })
          .mockResolvedValueOnce({ rows: [] });
        await processor.processById('ob-ch-1');
        expect(mockMessaging.sendWhatsApp).toHaveBeenCalledWith(expect.objectContaining({ channel: expected }));
      }
    });

    it('grava channel resolvido na UPDATE de sucesso', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [baseRow] })
        .mockResolvedValueOnce({ rows: [{ whatsapp_phone_encrypted: null, phone: '+5491100005555', messaging_channel: 'twilio' }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });

      await processor.processById('ob-ch-1');

      const updateCall = mockQuery.mock.calls[2];
      expect(updateCall[0]).toContain('channel');
      expect(updateCall[1]).toContain('twilio');
    });

    it('teto diário Periskope atingido → NÃO envia, NÃO incrementa attempts (fica pending)', async () => {
      process.env.PERISKOPE_DAILY_CAP = '5';
      mockQuery
        .mockResolvedValueOnce({ rows: [baseRow] })
        .mockResolvedValueOnce({ rows: [{ whatsapp_phone_encrypted: null, phone: '+5491100005555', messaging_channel: 'periskope' }] })
        // COUNT >= cap
        .mockResolvedValueOnce({ rows: [{ count: '5' }] })
        .mockResolvedValueOnce({ rows: [] }); // devolve a pending (DF-4)

      await processor.processById('ob-ch-1');

      expect(mockMessaging.sendWhatsApp).not.toHaveBeenCalled();
      // Só a devolução `sending -> pending`; `attempts` não é tocado
      expect(mockQuery).toHaveBeenCalledTimes(4);
      const [sql] = mockQuery.mock.calls[3];
      expect(sql).toContain("SET status = 'pending'");
      expect(sql).not.toContain('attempts');
    });

    it('teto diário ausente (env não setada) → NÃO verifica cap, envia normalmente', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [baseRow] })
        .mockResolvedValueOnce({ rows: [{ whatsapp_phone_encrypted: null, phone: '+5491100005555', messaging_channel: 'periskope' }] })
        .mockResolvedValueOnce({ rows: [] }) // UPDATE sent
        .mockResolvedValueOnce({ rows: [] }); // INSERT log

      await processor.processById('ob-ch-1');

      expect(mockMessaging.sendWhatsApp).toHaveBeenCalledTimes(1);
      // 4 queries: outbox select, worker select, UPDATE sent, INSERT log — sem COUNT de cap
      expect(mockQuery).toHaveBeenCalledTimes(4);
    });

    it('canal twilio nunca consulta o teto diário do Periskope', async () => {
      process.env.PERISKOPE_DAILY_CAP = '5';
      mockQuery
        .mockResolvedValueOnce({ rows: [baseRow] })
        .mockResolvedValueOnce({ rows: [{ whatsapp_phone_encrypted: null, phone: '+5491100005555', messaging_channel: 'twilio' }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });

      await processor.processById('ob-ch-1');

      expect(mockQuery).toHaveBeenCalledTimes(4);
    });

    it('canal periskope pausado (Result.fail reprocessável) → NÃO incrementa attempts nem marca failed', async () => {
      process.env.PERISKOPE_DAILY_CAP = '5';
      mockQuery
        .mockResolvedValueOnce({ rows: [baseRow] })
        .mockResolvedValueOnce({ rows: [{ whatsapp_phone_encrypted: null, phone: '+5491100005555', messaging_channel: 'periskope' }] })
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })
        .mockResolvedValueOnce({ rows: [] }); // devolve a pending (DF-4)

      mockMessaging.sendWhatsApp.mockResolvedValueOnce({
        isFailure: true,
        error: 'periskope channel paused',
      });

      await processor.processById('ob-ch-1');

      // CA-4: claim, worker, COUNT cap, devolução a pending — sem attempts+1, sem failed, sem INSERT de log
      expect(mockQuery).toHaveBeenCalledTimes(4);
      const [sql, params] = mockQuery.mock.calls[3];
      expect(sql).toContain("SET status = 'pending'");
      expect(sql).not.toContain('attempts');
      expect(params).toEqual(['ob-ch-1']);
    });
  });
});
