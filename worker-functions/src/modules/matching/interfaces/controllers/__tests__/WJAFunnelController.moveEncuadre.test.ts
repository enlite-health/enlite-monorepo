/**
 * WJAFunnelController.moveEncuadre.test.ts
 *
 * Tests for the moveEncuadre endpoint only.
 * Split from WJAFunnelController.test.ts to keep both files ≤400 lines.
 *
 * Renamed from EncuadreFunnelController.moveEncuadre.test.ts in F7.a (migration 194).
 * Migration 230 (2026-06-26): INITIATED → PRE_SCREENING in validStages.
 *
 * - PUT /api/admin/encuadres/:id/move
 */

const mockQuery = jest.fn();

jest.mock('@modules/matching/infrastructure/BlockedApplicationQueryRepository', () => ({
  // helpers de SQL (wjaSupersededByBlockedSql etc.) ficam reais — só a classe é dublê
  ...jest.requireActual('@modules/matching/infrastructure/BlockedApplicationQueryRepository'),
  BlockedApplicationQueryRepository: jest.fn().mockImplementation(() => ({
    listByVacancy: jest.fn().mockResolvedValue([]),
  })),
}));

const mockReportError = jest.fn();
jest.mock('@shared/logging', () => ({
  ...jest.requireActual('@shared/logging'),
  reportError: (...a: unknown[]) => mockReportError(...a),
}));
jest.mock('@shared/database/DatabaseConnection', () => ({
  DatabaseConnection: {
    getInstance: jest.fn().mockReturnValue({
      getPool: jest.fn().mockReturnValue((require('@shared/database/poolMockSupport') as typeof import('@shared/database/poolMockSupport')).poolMockWithConnect(mockQuery)),
    }),
  },
}));

// Spec 067 FR-24: `assertWorkerApto` (limiar de apto, consulta `fn_worker_is_apto`) é dublê aqui — o SQL dele é provado em
// `tests/e2e/mover-apto-067.e2e.test.ts` e em `WorkerApplicationEligibility.apto.test.ts`. Neste arquivo ele delega ao gate de
// hoje (mesma sequência de queries do mock), e o que se prova é QUAIS destinos o chamam.
const mockAssertApto = jest.fn();
jest.mock('../../../domain/WorkerApplicationEligibility', () => {
  const actual = jest.requireActual('../../../domain/WorkerApplicationEligibility');
  return {
    ...actual,
    assertWorkerApto: (...a: unknown[]) => {
      mockAssertApto(...a);
      return actual.assertWorkerCanApply(...a);
    },
  };
});

import { WJAFunnelController } from '../WJAFunnelController';
import { Request, Response } from 'express';

function mockReqRes(params = {}, body = {}): [Request, Response] {
  const req = { params, body, query: {} } as unknown as Request;
  const res = {
    json: jest.fn().mockReturnThis(),
    status: jest.fn().mockReturnThis(),
  } as unknown as Response;
  return [req, res];
}

describe('WJAFunnelController — moveEncuadre', () => {
  let controller: WJAFunnelController;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new WJAFunnelController();
  });

  it('retorna 400 quando targetStage está ausente', async () => {
    const [req, res] = mockReqRes({ id: 'e1' }, {});
    await controller.moveEncuadre(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('retorna 400 para targetStage inválido', async () => {
    const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'INVALID_STAGE' });
    await controller.moveEncuadre(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('retorna 400 para INITIATED (migration 230: aposentado, use PRE_SCREENING)', async () => {
    // INITIATED foi renomeado para PRE_SCREENING — não é mais aceito pelo moveEncuadre
    const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'INITIATED' });
    await controller.moveEncuadre(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('aceita PRE_SCREENING como targetStage (migration 230: substitui INITIATED)', async () => {
    mockQuery.mockResolvedValueOnce({
      rowCount: 1,
      rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }],
    });
    mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
    // etapa anterior: INICIADO (1 posição antes de PRE_SCREENING no quadro B) — não é
    // salto (Fase 4, DX-4.5), então não precisa de reasonCategory.
    mockQuery.mockResolvedValueOnce({ rows: [{ application_funnel_stage: 'INVITED', source: 'manual' }] });
    mockQuery.mockResolvedValue({ rowCount: 1, rows: [] });

    const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'PRE_SCREENING' });
    await controller.moveEncuadre(req, res);

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: true, data: expect.objectContaining({ targetStage: 'PRE_SCREENING' }) }),
    );
  });

  it('aceita INVITED como targetStage (coluna Invitados é droppable no kanban — F4)', async () => {
    // Regressão: coluna "Invitados" (stage=INVITED) é destino droppable no front
    // (KanbanBoard DROPPABLE_STAGES), mas INVITED faltava no validStages do backend
    // → todo drop pra Invitados retornava "targetStage must be one of: ...".
    mockQuery.mockResolvedValueOnce({
      rowCount: 1,
      rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }],
    });
    mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
    mockQuery.mockResolvedValueOnce({ rows: [] }); // etapa anterior (PEND-14: evento por etapa)
    mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [] });

    const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'INVITED' });
    await controller.moveEncuadre(req, res);

    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { encuadreId: 'e1', targetStage: 'INVITED' },
    });

    // INVITED não é terminal → não toca resultado do encuadre (só 3 queries)
    expect(mockQuery).toHaveBeenCalledTimes(5); // + etapa anterior + domain_events (PEND-14)
    const upsertCall = mockQuery.mock.calls[3];
    expect(upsertCall[0]).toContain('worker_job_applications');
    // Agendamento ausente → data/hora/meet viajam como null (movimento sem data é válido).
    expect(upsertCall[1]).toEqual(['w-1', 'jp-1', 'INVITED', null, null, null]);
  });

  it('retorna 404 quando encuadre não existe', async () => {
    mockQuery.mockResolvedValueOnce({ rowCount: 0, rows: [] });

    const [req, res] = mockReqRes({ id: 'e-nonexistent' }, { targetStage: 'COMPLETED' });
    await controller.moveEncuadre(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('retorna 400 quando encuadre não tem worker_id', async () => {
    mockQuery.mockResolvedValueOnce({
      rowCount: 1,
      rows: [{ worker_id: null, job_posting_id: 'jp-1' }],
    });

    const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'COMPLETED' });
    await controller.moveEncuadre(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('falha ao publicar o evento no Pub/Sub depois do COMMIT → 200 mesmo assim + reportError (a varredura reprocessa)', async () => {
    mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }] });
    mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
    // etapa anterior: PRE_SCREENING (1 posição antes de COMPLETED) — não é salto (DX-4.5).
    mockQuery.mockResolvedValueOnce({ rows: [{ application_funnel_stage: 'PRE_SCREENING', source: 'talentum' }] });
    mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [] }); // upsert wja
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 'ev-1' }] }); // INSERT domain_events
    (controller as unknown as { pubsub: { publish: jest.Mock } }).pubsub = { publish: jest.fn().mockRejectedValue(new Error('pubsub down')) };

    const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'COMPLETED' });
    await controller.moveEncuadre(req, res);

    expect(res.json).toHaveBeenCalledWith({ success: true, data: { encuadreId: 'e1', targetStage: 'COMPLETED' } });
    expect(mockReportError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ source: 'WJAFunnelController:moveEncuadre:publish' }));
  });

  it('rejeição do Pub/Sub que não é Error vira Error no reportError (nunca engole)', async () => {
    mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }] });
    mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
    // etapa anterior: PRE_SCREENING (1 posição antes de COMPLETED) — não é salto (DX-4.5).
    mockQuery.mockResolvedValueOnce({ rows: [{ application_funnel_stage: 'PRE_SCREENING', source: 'talentum' }] });
    mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [] });
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 'ev-1' }] });
    (controller as unknown as { pubsub: { publish: jest.Mock } }).pubsub = { publish: jest.fn().mockRejectedValue('pubsub string') };

    const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'COMPLETED' });
    await controller.moveEncuadre(req, res);

    expect(res.json).toHaveBeenCalledWith({ success: true, data: { encuadreId: 'e1', targetStage: 'COMPLETED' } });
    const [errArg] = mockReportError.mock.calls[0];
    expect(errArg).toBeInstanceOf(Error);
    expect((errArg as Error).message).toBe('pubsub string');
  });

  it('move para COMPLETED — atualiza application_funnel_stage sem tocar resultado', async () => {
    // Query 1: SELECT encuadre
    mockQuery.mockResolvedValueOnce({
      rowCount: 1,
      rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }],
    });
    // Query 2: SELECT status FROM workers (eligibility check)
    mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
    // etapa anterior: PRE_SCREENING (1 posição antes de COMPLETED) — não é salto (DX-4.5),
    // então não precisa de reasonCategory.
    mockQuery.mockResolvedValueOnce({ rows: [{ application_funnel_stage: 'PRE_SCREENING', source: 'talentum' }] });
    // Query 3: INSERT/UPDATE worker_job_applications
    mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [] });

    const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'COMPLETED' });
    await controller.moveEncuadre(req, res);

    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { encuadreId: 'e1', targetStage: 'COMPLETED' },
    });

    // Deve ter feito exatamente 3 queries (SELECT + eligibility + upsert wja)
    expect(mockQuery).toHaveBeenCalledTimes(5); // + etapa anterior + domain_events (PEND-14)

    // Terceira query: upsert em worker_job_applications com stage COMPLETED
    const upsertCall = mockQuery.mock.calls[3];
    expect(upsertCall[0]).toContain('worker_job_applications');
    expect(upsertCall[1]).toEqual(['w-1', 'jp-1', 'COMPLETED', null, null, null]);
    // O SQL é ESTÁTICO (sempre referencia $4/$5 — interpolar 'NULL' deixando 6 valores no
    // array quebrava TODO movimento sem data: "could not determine data type of parameter
    // $4"). A invariante "mover sem data não apaga agendamento existente" vive no CASE:
    expect(upsertCall[0]).toContain(
      'CASE WHEN $4::date IS NULL THEN worker_job_applications.interview_datetime',
    );
    // Fase 4: sem salto, nenhuma query de motivo é montada (set_config('app.move_reason'
    // NUNCA aparece na lista enviada — nem interceptado, nem de propósito).
    expect(mockQuery.mock.calls.some(([sql]) => typeof sql === 'string' && sql.includes('move_reason'))).toBe(false);
  });

  /**
   * Captura da data da entrevista (change captura-data-entrevista).
   * Até 30/07/2026 o sistema gravava QUE a entrevista foi agendada e nunca QUANDO — por isso
   * lembrete de véspera, lembrete de 5min e no-show automático nunca dispararam.
   */
  describe('agendamento (interviewDate/interviewTime)', () => {
    function mockUpsertPath(): void {
      mockQuery.mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }],
      });
      mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
      // etapa anterior: PRE_SCREENING (1 posição antes de COMPLETED) — não é salto (DX-4.5).
      mockQuery.mockResolvedValueOnce({ rows: [{ application_funnel_stage: 'PRE_SCREENING', source: 'talentum' }] });
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [] });
    }

    it('grava interview_datetime convertendo do fuso da OPERAÇÃO, não do navegador', async () => {
      mockUpsertPath();

      const [req, res] = mockReqRes(
        { id: 'e1' },
        { targetStage: 'COMPLETED', interviewDate: '2026-08-05', interviewTime: '14:30' },
      );
      await controller.moveEncuadre(req, res);

      const upsertCall = mockQuery.mock.calls[3];
      expect(upsertCall[0]).toContain('interview_datetime =');
      expect(upsertCall[0]).toContain("AT TIME ZONE 'America/Argentina/Buenos_Aires'");
      expect(upsertCall[0]).not.toContain("AT TIME ZONE 'UTC'");
      expect(upsertCall[1]).toEqual(['w-1', 'jp-1', 'COMPLETED', '2026-08-05', '14:30', null]);
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        data: { encuadreId: 'e1', targetStage: 'COMPLETED' },
      });
    });

    it('grava no campo ATUAL (wja), nunca no legado da importação', async () => {
      mockUpsertPath();

      const [req, res] = mockReqRes(
        { id: 'e1' },
        { targetStage: 'COMPLETED', interviewDate: '2026-08-05', interviewTime: '09:00' },
      );
      await controller.moveEncuadre(req, res);

      const upsertCall = mockQuery.mock.calls[3];
      expect(upsertCall[0]).toContain('worker_job_applications');
      // encuadres.interview_date é o legado — não recebe escrita nova.
      expect(upsertCall[0]).not.toMatch(/UPDATE\s+encuadres[\s\S]*interview_date\s*=/);
      expect(res.status).not.toHaveBeenCalledWith(400);
    });

    it('aceita o link do Meet junto', async () => {
      mockUpsertPath();

      const [req, res] = mockReqRes(
        { id: 'e1' },
        {
          targetStage: 'COMPLETED',
          interviewDate: '2026-08-05',
          interviewTime: '14:30',
          interviewMeetLink: 'https://meet.google.com/abc-defg-hij',
        },
      );
      await controller.moveEncuadre(req, res);

      const upsertCall = mockQuery.mock.calls[3];
      expect(upsertCall[1][5]).toBe('https://meet.google.com/abc-defg-hij');
      expect(res.status).not.toHaveBeenCalledWith(400);
    });

    it('conclui o movimento sem data ("ainda não sei") — não bloqueia nem inventa horário', async () => {
      mockUpsertPath();

      const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'COMPLETED' });
      await controller.moveEncuadre(req, res);

      expect(res.status).not.toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        data: { encuadreId: 'e1', targetStage: 'COMPLETED' },
      });
    });

    it('400 quando a data vem sem a hora (metade do agendamento não serve a nada)', async () => {
      const [req, res] = mockReqRes(
        { id: 'e1' },
        { targetStage: 'COMPLETED', interviewDate: '2026-08-05' },
      );
      await controller.moveEncuadre(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('400 para data ou hora malformada, sem tocar o banco', async () => {
      for (const body of [
        { targetStage: 'COMPLETED', interviewDate: '05/08/2026', interviewTime: '14:30' },
        { targetStage: 'COMPLETED', interviewDate: '2026-08-05', interviewTime: '25:00' },
        { targetStage: 'COMPLETED', interviewDate: '2026-08-05', interviewTime: 'manhã' },
      ]) {
        mockQuery.mockClear();
        const [req, res] = mockReqRes({ id: 'e1' }, body);
        await controller.moveEncuadre(req, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(mockQuery).not.toHaveBeenCalled();
      }
    });
  });

  it.each(['COMPLETED', 'QUALIFIED', 'IN_DOUBT', 'SELECTED', 'QUICK_RESPONSE_TEAM'])(
    'spec 067 FR-24: destino %s chama assertWorkerApto (limiar de apto) e NÃO o gate de postulação sozinho',
    async (targetStage) => {
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ application_funnel_stage: 'PRE_SCREENING', source: 'talentum' }] });
      mockQuery.mockResolvedValue({ rowCount: 1, rows: [] });
      mockAssertApto.mockClear();

      const [req, res] = mockReqRes({ id: 'e1' }, { targetStage, reasonCategory: 'OTHER' });
      await controller.moveEncuadre(req, res);

      expect(mockAssertApto).toHaveBeenCalledTimes(1);
      expect(mockAssertApto.mock.calls[0][1]).toBe('w-1');
    },
  );

  it.each(['INVITED', 'PRE_SCREENING', 'IN_PROGRESS', 'REJECTED'])(
    'spec 067 FR-24: destino %s fica no limiar de hoje — assertWorkerApto NÃO é chamado',
    async (targetStage) => {
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
      mockQuery.mockResolvedValueOnce({ rows: [] });
      mockQuery.mockResolvedValue({ rowCount: 1, rows: [] });
      mockAssertApto.mockClear();

      const [req, res] = mockReqRes({ id: 'e1' }, { targetStage, reasonCategory: 'OTHER' });
      await controller.moveEncuadre(req, res);

      expect(mockAssertApto).not.toHaveBeenCalled();
    },
  );

  it('retorna 403 quando worker.status = INCOMPLETE_REGISTER', async () => {
    // Query 1: SELECT encuadre
    mockQuery.mockResolvedValueOnce({
      rowCount: 1,
      rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }],
    });
    // Query 2: SELECT status — INCOMPLETE
    mockQuery.mockResolvedValueOnce({ rows: [{ status: 'INCOMPLETE_REGISTER' }] });

    const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'COMPLETED' });
    await controller.moveEncuadre(req, res);

    expect(res.status).toHaveBeenCalledWith(403);
    const body = (res.json as jest.Mock).mock.calls[0][0];
    expect(body.code).toBe('WORKER_NOT_ELIGIBLE');
    expect(body.reason).toBe('registration_incomplete');
    // Não deve ter chamado upsert
    expect(mockQuery).toHaveBeenCalledTimes(2);
  });

  it('retorna 403 quando worker.status = DISABLED', async () => {
    mockQuery.mockResolvedValueOnce({
      rowCount: 1,
      rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }],
    });
    mockQuery.mockResolvedValueOnce({ rows: [{ status: 'DISABLED' }] });

    const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'SELECTED' });
    await controller.moveEncuadre(req, res);

    expect(res.status).toHaveBeenCalledWith(403);
    const body = (res.json as jest.Mock).mock.calls[0][0];
    expect(body.reason).toBe('worker_disabled');
    expect(mockQuery).toHaveBeenCalledTimes(2);
  });

  it('move para SELECTED — atualiza funnel_stage E resultado do encuadre', async () => {
    // Query 1: SELECT encuadre
    mockQuery.mockResolvedValueOnce({
      rowCount: 1,
      rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }],
    });
    // Query 2: eligibility check
    mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
    // etapa anterior: COMPLETED (1 posição antes de SELECTED) — não é salto (DX-4.5).
    mockQuery.mockResolvedValueOnce({ rows: [{ application_funnel_stage: 'COMPLETED', source: 'talentum' }] });
    // Query 3: upsert wja
    mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [] });
    // Query 4: UPDATE encuadre resultado = SELECCIONADO
    mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [] });

    const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'SELECTED' });
    await controller.moveEncuadre(req, res);

    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { encuadreId: 'e1', targetStage: 'SELECTED' },
    });

    // 4 queries: SELECT + eligibility + upsert wja + UPDATE encuadre
    expect(mockQuery).toHaveBeenCalledTimes(6); // + etapa anterior + domain_events (PEND-14)

    // Quarta query: UPDATE resultado = SELECCIONADO
    const updateCall = mockQuery.mock.calls[4];
    expect(updateCall[0]).toContain('SELECCIONADO');
  });

  it('move para REJECTED — atualiza funnel_stage, resultado E rejection_reason_category (Fase 4: exige reasonCategory)', async () => {
    mockQuery.mockResolvedValueOnce({
      rowCount: 1,
      rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }],
    });
    // eligibility
    mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
    // etapa anterior: candidatura nova (nenhuma linha) — entrar em REJECTED SEMPRE exige
    // motivo (ENTER_REJECTED, DX-4.6), por isso o corpo abaixo envia reasonCategory.
    mockQuery.mockResolvedValueOnce({ rows: [] });
    // upsert wja
    mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [] });
    // UPDATE encuadre resultado = RECHAZADO
    mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [] });

    const [req, res] = mockReqRes(
      { id: 'e1' },
      { targetStage: 'REJECTED', reasonCategory: 'DISTANCE' },
    );
    await controller.moveEncuadre(req, res);

    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { encuadreId: 'e1', targetStage: 'REJECTED' },
    });

    // Quarta query: UPDATE resultado = RECHAZADO com category
    const updateCall = mockQuery.mock.calls[4];
    expect(updateCall[0]).toContain('RECHAZADO');
    expect(updateCall[1]).toContain('DISTANCE');
  });

  it('aceita todos os targetStage válidos (migration 230: INITIATED→PRE_SCREENING; F3: NOT_QUALIFIED removido; F7.a: PLACED removido)', async () => {
    // INITIATED removido em migration 230 — renomeado para PRE_SCREENING
    // NOT_QUALIFIED removido em F3 — operador admin não pode mover manualmente para esse stage
    // PLACED removido em F7.a (migration 194 — 0 linhas em prod, sync F6 morta)
    const validStages = [
      'INVITED', 'PRE_SCREENING', 'IN_PROGRESS', 'COMPLETED', 'QUALIFIED', 'IN_DOUBT',
      'SELECTED', 'REJECTED',
    ];

    for (const stage of validStages) {
      jest.clearAllMocks();

      mockQuery.mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }],
      });
      // eligibility OK
      mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
      mockQuery.mockResolvedValueOnce({ rows: [] }); // etapa anterior (PEND-14: evento por etapa)
      mockQuery.mockResolvedValue({ rowCount: 1, rows: [] });

      // 'OTHER' está nas 3 listas de motivo (DX-4.4) — cobre qualquer kind que a origem
      // nula (candidatura nova, DX-4.6) exija para este destino, sem testar a regra em
      // si (isso é moveReason.test.ts); aqui o alvo é só "o targetStage é aceito".
      const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: stage, reasonCategory: 'OTHER' });
      await controller.moveEncuadre(req, res);

      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ success: true }),
      );
    }
  });

  /**
   * Fase 4 (D430/D434, invariante 11) — o motivo do arrasto no quadro B. A regra em si
   * (quem é salto, quem entra/sai de Rejeitados) está em moveReason.test.ts; aqui só
   * o CONTRATO do controller: 422 sem motivo (nada escrito), 422 com motivo inválido,
   * 200 com motivo válido, e o caso QUICK_RESPONSE_TEAM sem evento (DX-4.7).
   *
   * Atenção (poolMockSupport.ts:12-27): `set_config('app.move_reason', …)` casa a
   * regex `TRANSACTION_CONTROL` (contém `set_config(`) e é respondido sozinho pelo
   * wrapper do client — NUNCA chega a `mockQuery`. Por isso as asserções abaixo são
   * sobre a lista de queries que REALMENTE chegam ao mock (upsert aconteceu ou não;
   * nenhuma entrada com "move_reason"), não sobre o efeito do `set_config` em si — a
   * prova de efeito (a trilha grava `reason_category`) é do e2e com banco real (P9/P10).
   */
  describe('Fase 4 — motivo do arrasto (salto, entrar/sair de Rejeitados)', () => {
    it('salto sem motivo → 422 MOVE_REASON_REQUIRED e NADA é escrito (nem upsert, nem evento)', async () => {
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
      // etapa anterior: INVITED (posição 1) → COMPLETED (posição 4) é salto (Q-4.1).
      mockQuery.mockResolvedValueOnce({ rows: [{ application_funnel_stage: 'INVITED', source: 'talentum' }] });

      const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'COMPLETED' });
      await controller.moveEncuadre(req, res);

      expect(res.status).toHaveBeenCalledWith(422);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'move_reason_required',
        code: 'MOVE_REASON_REQUIRED',
        reason: 'JUMP',
      });
      // Exatamente 3 queries (SELECT encuadre + eligibility + etapa anterior) — o
      // upsert (INSERT INTO worker_job_applications) e o INSERT em domain_events NUNCA
      // rodam: a 3ª é só a LEITURA da etapa anterior (contém "worker_job_applications"
      // no SELECT), por isso a prova certa é o COUNT e a ausência de "INSERT".
      expect(mockQuery).toHaveBeenCalledTimes(3);
      expect(mockQuery.mock.calls.some(([sql]) => typeof sql === 'string' && sql.includes('INSERT'))).toBe(false);
    });

    it('salto com motivo válido → segue e escreve (200)', async () => {
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ application_funnel_stage: 'INVITED', source: 'talentum' }] }); // etapa anterior
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [] }); // upsert wja
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'ev-1' }] }); // INSERT domain_events

      const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'COMPLETED', reasonCategory: 'ENCUADRE_ANTECIPADO' });
      await controller.moveEncuadre(req, res);

      expect(res.json).toHaveBeenCalledWith({ success: true, data: { encuadreId: 'e1', targetStage: 'COMPLETED' } });
      // Ver nota da classe sobre poolMockSupport — set_config nunca chega a mockQuery.
      expect(mockQuery.mock.calls.some(([sql]) => typeof sql === 'string' && sql.includes('move_reason'))).toBe(false);
    });

    it('salto com motivo de OUTRO tipo (motivo de saída de Rejeitados usado no salto) → 422 MOVE_REASON_INVALID', async () => {
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ application_funnel_stage: 'INVITED', source: 'talentum' }] });

      const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'COMPLETED', reasonCategory: 'REAVALIACAO' });
      await controller.moveEncuadre(req, res);

      expect(res.status).toHaveBeenCalledWith(422);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'move_reason_invalid',
        code: 'MOVE_REASON_INVALID',
        reason: 'JUMP',
      });
    });

    it('entrar em REJECTED sem motivo → 422 MOVE_REASON_REQUIRED (ENTER_REJECTED)', async () => {
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ application_funnel_stage: 'COMPLETED', source: 'talentum' }] });

      const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'REJECTED' });
      await controller.moveEncuadre(req, res);

      expect(res.status).toHaveBeenCalledWith(422);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'move_reason_required',
        code: 'MOVE_REASON_REQUIRED',
        reason: 'ENTER_REJECTED',
      });
    });

    it('motivo de salto usado para entrar em REJECTED → 422 MOVE_REASON_INVALID (ENTER_REJECTED)', async () => {
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ application_funnel_stage: 'COMPLETED', source: 'talentum' }] });

      const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'REJECTED', reasonCategory: 'ENCUADRE_ANTECIPADO' });
      await controller.moveEncuadre(req, res);

      expect(res.status).toHaveBeenCalledWith(422);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'move_reason_invalid',
        code: 'MOVE_REASON_INVALID',
        reason: 'ENTER_REJECTED',
      });
    });

    it('sair de REJECTED sem motivo → 422 MOVE_REASON_REQUIRED (LEAVE_REJECTED)', async () => {
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ application_funnel_stage: 'REJECTED', source: 'talentum' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ reached: true }] }); // já esteve em Completado nesta vaga

      const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'COMPLETED' });
      await controller.moveEncuadre(req, res);

      expect(res.status).toHaveBeenCalledWith(422);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'move_reason_required',
        code: 'MOVE_REASON_REQUIRED',
        reason: 'LEAVE_REJECTED',
      });
    });

    it('sair de REJECTED com REAVALIACAO → 200', async () => {
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ application_funnel_stage: 'REJECTED', source: 'talentum' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ reached: true }] }); // já esteve em Completado nesta vaga
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [] }); // upsert wja
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'ev-1' }] }); // INSERT domain_events

      const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'COMPLETED', reasonCategory: 'REAVALIACAO' });
      await controller.moveEncuadre(req, res);

      expect(res.json).toHaveBeenCalledWith({ success: true, data: { encuadreId: 'e1', targetStage: 'COMPLETED' } });
    });

    it('sair de REJECTED para COMPLETED sem nunca ter estado em Completado → 422 COMPLETED_NOT_REACHED, nada escrito', async () => {
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ application_funnel_stage: 'REJECTED', source: 'talentum' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ reached: false }] });

      const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'COMPLETED', reasonCategory: 'REJEITADO_POR_ENGANO' });
      await controller.moveEncuadre(req, res);

      expect(res.status).toHaveBeenCalledWith(422);
      expect(res.json).toHaveBeenCalledWith({ success: false, error: 'completed_not_reached', code: 'COMPLETED_NOT_REACHED' });
      expect(mockQuery.mock.calls.some((c) => /INSERT INTO worker_job_applications/.test(String(c[0])))).toBe(false);
    });

    it('vizinho (mesma direção, 1 posição) sem motivo → 200 e nenhuma query de motivo', async () => {
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
      // Completado → Seleccionados: 1 posição à frente, NÃO é salto (Q-4.1, o caso que
      // a fase explicitamente NÃO pede motivo).
      mockQuery.mockResolvedValueOnce({ rows: [{ application_funnel_stage: 'COMPLETED', source: 'talentum' }] });
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [] }); // upsert wja
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'ev-1' }] }); // INSERT domain_events
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [] }); // UPDATE encuadres resultado=SELECCIONADO

      const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'SELECTED' });
      await controller.moveEncuadre(req, res);

      expect(res.json).toHaveBeenCalledWith({ success: true, data: { encuadreId: 'e1', targetStage: 'SELECTED' } });
      expect(mockQuery.mock.calls.some(([sql]) => typeof sql === 'string' && sql.includes('move_reason'))).toBe(false);
    });

    it('SELECTED → QUICK_RESPONSE_TEAM: 1 posição à frente (sem motivo), 200, e NENHUM INSERT em domain_events (DX-4.7 — sem mensagem)', async () => {
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ application_funnel_stage: 'SELECTED', source: 'talentum' }] });
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [] }); // upsert wja

      const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'QUICK_RESPONSE_TEAM' });
      await controller.moveEncuadre(req, res);

      expect(res.json).toHaveBeenCalledWith({ success: true, data: { encuadreId: 'e1', targetStage: 'QUICK_RESPONSE_TEAM' } });
      expect(mockQuery.mock.calls.some(([sql]) => typeof sql === 'string' && sql.includes('domain_events'))).toBe(false);
    });
  });

  /**
   * Fase 5 (DX-5.5/DX-5.6, D432): Compatíveis é coluna DERIVADA (candidato do match nunca
   * mensageado) — nunca um destino de arrasto de verdade. Contrato do controller: 422
   * `COMPATIBLE_READ_ONLY` para entrar (ANTES de qualquer query) e para sair rumo a
   * Invitados sem ter sido mensageado (dentro da transação, com `messaged_at` da origem);
   * as demais saídas de Compatíveis seguem a regra de motivo de sempre (Fase 4).
   */
  describe('Fase 5 — Compatíveis é read-only', () => {
    it('targetStage COMPATIBLE → 422 COMPATIBLE_READ_ONLY (ENTER) e NENHUMA query é enviada', async () => {
      const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'COMPATIBLE' });
      await controller.moveEncuadre(req, res);

      expect(res.status).toHaveBeenCalledWith(422);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'compatible_read_only',
        code: 'COMPATIBLE_READ_ONLY',
        reason: 'ENTER',
      });
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('origem Compatíveis (INVITED/system, messaged_at nulo) → INVITED por arrasto → 422 COMPATIBLE_READ_ONLY (INVITE_BY_SEND), nenhum INSERT', async () => {
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
      mockQuery.mockResolvedValueOnce({
        rows: [{ application_funnel_stage: 'INVITED', source: 'system', messaged_at: null }],
      });

      const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'INVITED' });
      await controller.moveEncuadre(req, res);

      expect(res.status).toHaveBeenCalledWith(422);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'compatible_read_only',
        code: 'COMPATIBLE_READ_ONLY',
        reason: 'INVITE_BY_SEND',
      });
      // Exatamente 3 queries (SELECT encuadre + eligibility + etapa anterior) — nem o
      // upsert em worker_job_applications nem o INSERT em domain_events rodam.
      expect(mockQuery).toHaveBeenCalledTimes(3);
      expect(mockQuery.mock.calls.some(([sql]) => typeof sql === 'string' && sql.includes('INSERT'))).toBe(false);
    });

    /**
     * DX-5.17 (achado 🟡-1 do gate parcial 1): a origem não precisa estar em Compatíveis
     * (INVITED) hoje — mesmo já tendo saído para Rejeitados, um card `source='system'` que
     * nunca foi mensageado ainda é candidato do match; arrastar de volta para Invitados
     * continua exigindo o envio, não o arrasto.
     */
    it('origem REJECTED/system, messaged_at nulo (voltou de Rejeitados sem nunca ter sido mensageado) → INVITED por arrasto → 422 COMPATIBLE_READ_ONLY (INVITE_BY_SEND), nenhum INSERT', async () => {
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
      mockQuery.mockResolvedValueOnce({
        rows: [{ application_funnel_stage: 'REJECTED', source: 'system', messaged_at: null }],
      });

      const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'INVITED' });
      await controller.moveEncuadre(req, res);

      expect(res.status).toHaveBeenCalledWith(422);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'compatible_read_only',
        code: 'COMPATIBLE_READ_ONLY',
        reason: 'INVITE_BY_SEND',
      });
      expect(mockQuery).toHaveBeenCalledTimes(3);
      expect(mockQuery.mock.calls.some(([sql]) => typeof sql === 'string' && sql.includes('INSERT'))).toBe(false);
    });

    it('origem Compatíveis → REJECTED com reasonCategory DISTANCE → 200 (saída para Rejeitados segue a regra de sempre)', async () => {
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
      mockQuery.mockResolvedValueOnce({
        rows: [{ application_funnel_stage: 'INVITED', source: 'system', messaged_at: null }],
      });
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [] }); // upsert wja
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [] }); // UPDATE encuadres resultado=RECHAZADO

      const [req, res] = mockReqRes(
        { id: 'e1' },
        { targetStage: 'REJECTED', reasonCategory: 'DISTANCE' },
      );
      await controller.moveEncuadre(req, res);

      expect(res.json).toHaveBeenCalledWith({
        success: true,
        data: { encuadreId: 'e1', targetStage: 'REJECTED' },
      });
    });

    it('origem Compatíveis → COMPLETED sem motivo → 422 MOVE_REASON_REQUIRED (JUMP) — Compatíveis conta como posição 0', async () => {
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
      mockQuery.mockResolvedValueOnce({
        rows: [{ application_funnel_stage: 'INVITED', source: 'system', messaged_at: null }],
      });

      const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'COMPLETED' });
      await controller.moveEncuadre(req, res);

      expect(res.status).toHaveBeenCalledWith(422);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: 'move_reason_required',
        code: 'MOVE_REASON_REQUIRED',
        reason: 'JUMP',
      });
      expect(mockQuery).toHaveBeenCalledTimes(3);
      expect(mockQuery.mock.calls.some(([sql]) => typeof sql === 'string' && sql.includes('INSERT'))).toBe(false);
    });

    it('origem Invitados de verdade (messaged_at preenchido) → INVITED → 200 como hoje (não é Compatíveis)', async () => {
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ worker_id: 'w-1', job_posting_id: 'jp-1' }] });
      mockQuery.mockResolvedValueOnce({ rows: [{ status: 'REGISTERED' }] });
      mockQuery.mockResolvedValueOnce({
        rows: [{ application_funnel_stage: 'INVITED', source: 'system', messaged_at: '2026-01-05T12:00:00Z' }],
      });
      mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [] }); // upsert wja (mesma etapa: sem evento novo)

      const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'INVITED' });
      await controller.moveEncuadre(req, res);

      expect(res.json).toHaveBeenCalledWith({
        success: true,
        data: { encuadreId: 'e1', targetStage: 'INVITED' },
      });
    });

    it('targetStage XYZ (valor fora do catálogo) → 400, inalterado pela Fase 5', async () => {
      const [req, res] = mockReqRes({ id: 'e1' }, { targetStage: 'XYZ' });
      await controller.moveEncuadre(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(mockQuery).not.toHaveBeenCalled();
    });
  });
});
