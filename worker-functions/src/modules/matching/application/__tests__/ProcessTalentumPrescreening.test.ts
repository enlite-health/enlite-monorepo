/**
 * ProcessTalentumPrescreening.test.ts
 *
 * Testa:
 * - Emissão de domain events no fluxo QUALIFIED / NOT_QUALIFIED
 * - Auto-criação de worker quando não encontrado
 * - Auto-criação de encuadre para visibilidade no Kanban
 * - Progressão de application_funnel_stage a cada status do Talentum
 * - Proteção do sync contra regressão de stages do Talentum
 */

import { ProcessTalentumPrescreening, IWorkerLookup, IJobPostingLookup } from '../ProcessTalentumPrescreening';
import { TalentumPrescreeningResponseParsed } from '@modules/integration';
import { TalentumPrescreeningStatus } from '../../domain/TalentumPrescreening';
import { reportError, logger } from '@shared/logging';
import { matchScoreOf } from '../../domain/prescreeningEventContract';

jest.mock('@shared/logging', () => ({
  ...jest.requireActual('@shared/logging'),
  reportError: jest.fn(),
}));

function buildPayload(overrides: {
  prescreeningId?: string;
  status?: 'INITIATED' | 'IN_PROGRESS' | 'COMPLETED' | 'ANALYZED';
  statusLabel?: 'QUALIFIED' | 'NOT_QUALIFIED' | 'PENDING' | 'IN_DOUBT';
  score?: number;
  profileId?: string;
  email?: string;
  phoneNumber?: string;
} = {}): TalentumPrescreeningResponseParsed {
  return {
    action: 'PRESCREENING_RESPONSE',
    subtype: overrides.status ?? 'ANALYZED',
    data: {
      prescreening: {
        id: overrides.prescreeningId ?? 'tp-1',
        name: 'Case Test',
      },
      profile: {
        id: overrides.profileId ?? 'prof-1',
        firstName: 'Juan',
        lastName: 'Perez',
        email: overrides.email ?? 'juan@test.com',
        phoneNumber: overrides.phoneNumber ?? '+5491100001111',
        registerQuestions: [],
      },
      response: {
        id: 'resp-1',
        state: [],
        score: overrides.score ?? 8.5,
        statusLabel: overrides.statusLabel ?? 'QUALIFIED',
      },
    },
  };
}

describe('ProcessTalentumPrescreening', () => {
  let mockPrescreeningRepo: any;
  let mockWorkerLookup: jest.Mocked<IWorkerLookup>;
  let mockJobPostingLookup: jest.Mocked<IJobPostingLookup>;
  let mockPoolClient: any;
  let mockPool: any;
  let mockPubsub: any;
  let useCase: ProcessTalentumPrescreening;

  beforeEach(() => {
    // Mock prescreening repo — upsertPrescreening passes through workerId/jobPostingId from input
    mockPrescreeningRepo = {
      upsertPrescreening: jest.fn().mockImplementation((dto: any) => Promise.resolve({
        prescreening: {
          id: 'ps-1',
          talentumPrescreeningId: dto.talentumPrescreeningId || 'tp-1',
          workerId: dto.workerId === undefined ? 'w-1' : dto.workerId,
          jobPostingId: dto.jobPostingId === undefined ? 'jp-1' : dto.jobPostingId,
        },
        created: true,
      })),
      insertDivergence: jest.fn().mockResolvedValue(undefined),
      upsertWorkerJobApplicationFromTalentum: jest.fn().mockImplementation(async (dto: { applicationFunnelStage: string }) => ({
        previousStage: null, // default: new application (no previous stage)
        currentStage: dto.applicationFunnelStage, // card created at the requested stage
      })),
      upsertQuestion: jest.fn().mockResolvedValue({
        question: { id: 'q-1' },
        created: true,
      }),
      upsertResponse: jest.fn().mockResolvedValue({
        response: { id: 'r-1' },
        created: true,
      }),
    };

    // Mock worker lookup — always finds worker
    mockWorkerLookup = {
      findByEmailNormalized: jest.fn().mockResolvedValue({ getValue: () => ({ id: 'w-1' }) }),
      findByPhoneCandidates: jest.fn().mockResolvedValue({ getValue: () => null }),
      findByCuit: jest.fn().mockResolvedValue({ getValue: () => null }),
    };

    // Mock job posting lookup
    mockJobPostingLookup = {
      findByTalentumPrescreeningId: jest.fn().mockResolvedValue(null),
      findByTitleILike: jest.fn().mockResolvedValue({ id: 'jp-1' }),
    };

    // Mock pool client (transaction)
    mockPoolClient = {
      query: jest.fn().mockImplementation((sql: string) => {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
          return Promise.resolve();
        }
        if (sql.includes('domain_events')) {
          return Promise.resolve({ rows: [{ id: 'evt-uuid-123' }] });
        }
        return Promise.resolve({ rows: [] });
      }),
      release: jest.fn(),
    };

    // Mock pool — query usado por autoCreateWorker, autoCreateEncuadre e pela
    // resolução da cadeia de merge (resolveCanonicalWorkerId).
    mockPool = {
      connect: jest.fn().mockResolvedValue(mockPoolClient),
      query: jest.fn().mockImplementation((sql: string, params?: unknown[]) => {
        // Cadeia de merge (resolveCanonicalWorkerId): por padrão o worker está
        // vivo → linha mais profunda é ele mesmo, com merged_into_id null.
        // Os testes de merge sobrescrevem este mock.
        if (sql.includes('WITH RECURSIVE chain')) {
          return Promise.resolve({ rows: [{ id: params?.[0], depth: 0, merged_into_id: null }] });
        }
        if (sql.includes('INSERT INTO workers')) {
          return Promise.resolve({ rows: [{ id: 'w-auto' }] });
        }
        if (sql.includes('SELECT id FROM workers')) {
          return Promise.resolve({ rows: [{ id: 'w-auto' }] });
        }
        if (sql.includes('INSERT INTO encuadres')) {
          return Promise.resolve({ rows: [] });
        }
        return Promise.resolve({ rows: [] });
      }),
    };

    // Mock PubSub
    mockPubsub = {
      publish: jest.fn().mockResolvedValue('msg-id-1'),
    };

    useCase = new ProcessTalentumPrescreening(
      mockPrescreeningRepo,
      mockWorkerLookup,
      mockJobPostingLookup,
      mockPool,
      mockPubsub,
    );
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  // ─── 1. Insere domain_event ao transitar para QUALIFIED ───────────

  it('insere domain_event na transação ao transitar para QUALIFIED', async () => {
    const payload = buildPayload({ statusLabel: 'QUALIFIED' });
    mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mockResolvedValue({
      previousStage: 'SCREENED', // transitou de SCREENED → QUALIFIED
      currentStage: 'QUALIFIED',
    });

    await useCase.execute(payload);

    // Verifica transação: BEGIN, upsert (via repo), INSERT domain_events, COMMIT
    expect(mockPoolClient.query).toHaveBeenCalledWith('BEGIN');
    expect(mockPoolClient.query).toHaveBeenCalledWith('COMMIT');

    // Verifica INSERT em domain_events
    const domainEventCall = mockPoolClient.query.mock.calls.find(
      (call: any[]) => typeof call[0] === 'string' && call[0].includes('domain_events'),
    );
    expect(domainEventCall).toBeDefined();
    expect(domainEventCall[0]).toContain('funnel_stage.qualified');
    // payload leva a ORIGEM (só medição — o handler loga `source`, B1 do gate 30/08)
    expect(JSON.parse(domainEventCall[1][0])).toEqual({ workerId: 'w-1', jobPostingId: 'jp-1', source: 'talentum' });

    // Client released
    expect(mockPoolClient.release).toHaveBeenCalled();
  });

  // ─── 2. Não insere se já era QUALIFIED (deduplicação) ─────────────

  it('não insere domain_event se previousStage já era QUALIFIED', async () => {
    const payload = buildPayload({ statusLabel: 'QUALIFIED' });
    mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mockResolvedValue({
      previousStage: 'QUALIFIED', // já era QUALIFIED — sem transição
      currentStage: 'QUALIFIED',
    });

    await useCase.execute(payload);

    // Não deve ter INSERT em domain_events
    const domainEventCall = mockPoolClient.query.mock.calls.find(
      (call: any[]) => typeof call[0] === 'string' && call[0].includes('domain_events'),
    );
    expect(domainEventCall).toBeUndefined();

    // Pub/Sub não deve ser chamado
    expect(mockPubsub.publish).not.toHaveBeenCalled();
  });

  // ─── 3. NOT_QUALIFIED: auto-rejeição + domain event ────────────────

  it('auto-rejeita encuadre e emite domain_event ao transitar para NOT_QUALIFIED', async () => {
    const payload = buildPayload({ statusLabel: 'NOT_QUALIFIED' });
    mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mockResolvedValue({
      previousStage: null, // primeira vez → transição
      currentStage: 'REJECTED',
    });

    await useCase.execute(payload);

    // Verifica UPDATE encuadres com RECHAZADO + TALENTUM_NOT_QUALIFIED + WHERE resultado IS NULL
    const updateEncuadreCall = mockPoolClient.query.mock.calls.find(
      (call: any[]) => typeof call[0] === 'string' && call[0].includes('UPDATE encuadres'),
    );
    expect(updateEncuadreCall).toBeDefined();
    expect(updateEncuadreCall[0]).toContain('RECHAZADO');
    expect(updateEncuadreCall[0]).toContain('TALENTUM_NOT_QUALIFIED');
    expect(updateEncuadreCall[0]).toContain('resultado IS NULL');
    expect(updateEncuadreCall[1]).toEqual(['w-1', 'jp-1']);

    // Verifica INSERT em domain_events com funnel_stage.not_qualified (auditoria da classificação)
    const notQualifiedEventCall = mockPoolClient.query.mock.calls.find(
      (call: any[]) => typeof call[0] === 'string' && call[0].includes('funnel_stage.not_qualified'),
    );
    expect(notQualifiedEventCall).toBeDefined();

    // Verifica UPDATE em worker_job_applications SET application_funnel_stage='REJECTED' (auto-reject)
    const updateWjaCall = mockPoolClient.query.mock.calls.find(
      (call: any[]) =>
        typeof call[0] === 'string' &&
        call[0].includes('UPDATE worker_job_applications') &&
        call[0].includes("'REJECTED'"),
    );
    expect(updateWjaCall).toBeDefined();
    expect(updateWjaCall[0]).toContain('application_funnel_stage');
    expect(updateWjaCall[1]).toEqual(['w-1', 'jp-1']);

    // Verifica INSERT em domain_events com funnel_stage.rejected (rastreabilidade do auto-reject)
    const rejectedEventCall = mockPoolClient.query.mock.calls.find(
      (call: any[]) => typeof call[0] === 'string' && call[0].includes('funnel_stage.rejected'),
    );
    expect(rejectedEventCall).toBeDefined();
    const rejectedPayload = JSON.parse(rejectedEventCall[1][0]);
    expect(rejectedPayload.source).toBe('auto_not_qualified');
    expect(rejectedPayload.workerId).toBe('w-1');
    expect(rejectedPayload.jobPostingId).toBe('jp-1');

    // Tudo na mesma transação
    expect(mockPoolClient.query).toHaveBeenCalledWith('BEGIN');
    expect(mockPoolClient.query).toHaveBeenCalledWith('COMMIT');

    // NOT_QUALIFIED não publica no Pub/Sub (só QUALIFIED tem tópico dedicado)
    expect(mockPubsub.publish).not.toHaveBeenCalled();
  });

  it('auto-rejeição sem prescreeningId (upsert não devolveu id) → domain_event grava prescreeningId=null, não undefined', async () => {
    const payload = buildPayload({ statusLabel: 'NOT_QUALIFIED' });
    mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mockResolvedValue({
      previousStage: null,
    });
    // Simula upsertPrescreening sem `id` no retorno — o `?? null` do domain_event
    // precisa cobrir esse caminho (senão JSON.stringify grava `undefined` implícito).
    mockPrescreeningRepo.upsertPrescreening.mockResolvedValueOnce({
      prescreening: { id: undefined, talentumPrescreeningId: 'tp-1', workerId: 'w-1', jobPostingId: 'jp-1' },
      created: true,
    });

    await useCase.execute(payload);

    const rejectedEventCall = mockPoolClient.query.mock.calls.find(
      (call: any[]) => typeof call[0] === 'string' && call[0].includes('funnel_stage.rejected'),
    );
    expect(rejectedEventCall).toBeDefined();
    const rejectedPayload = JSON.parse(rejectedEventCall[1][0]);
    expect(rejectedPayload.prescreeningId).toBeNull();
  });

  it('QUALIFIED sobre REJECTED automático (trilha sem changed_by + evento auto_not_qualified): desfaz WJA e encuadre na transação', async () => {
    mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mockResolvedValue({ previousStage: 'REJECTED', currentStage: 'REJECTED' });
    mockPoolClient.query.mockImplementation((sql: string) => {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return Promise.resolve();
      if (sql.includes('worker_job_application_stage_history')) return Promise.resolve({ rows: [{ new_value: 'REJECTED', changed_by: null }] });
      if (sql.includes("'auto_not_qualified'")) return Promise.resolve({ rows: [{ x: 1 }] });
      if (sql.includes('INSERT INTO domain_events')) return Promise.resolve({ rows: [{ id: 'evt-1' }] });
      return Promise.resolve({ rows: [] });
    });

    await useCase.execute(buildPayload({ statusLabel: 'QUALIFIED' }));

    const sqls: string[] = mockPoolClient.query.mock.calls.map((c: any[]) => c[0]);
    expect(sqls.some((q) => q.includes('UPDATE worker_job_applications') && q.includes('application_funnel_stage = $3'))).toBe(true);
    expect(sqls.some((q) => q.includes("rejection_reason_category IN ('TALENTUM_NOT_QUALIFIED', 'TALENTUM_EXPIRED')") && q.includes('resultado = NULL'))).toBe(true);
  });

  it('QUALIFIED sobre REJECTED HUMANO (changed_by preenchido): não escreve a reversão', async () => {
    mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mockResolvedValue({ previousStage: 'REJECTED', currentStage: 'REJECTED' });
    mockPoolClient.query.mockImplementation((sql: string) => {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return Promise.resolve();
      if (sql.includes('worker_job_application_stage_history')) return Promise.resolve({ rows: [{ new_value: 'REJECTED', changed_by: 'uid-humano' }] });
      if (sql.includes("'auto_not_qualified'")) return Promise.resolve({ rows: [{ x: 1 }] });
      if (sql.includes('INSERT INTO domain_events')) return Promise.resolve({ rows: [{ id: 'evt-1' }] });
      return Promise.resolve({ rows: [] });
    });

    await useCase.execute(buildPayload({ statusLabel: 'QUALIFIED' }));

    const sqls: string[] = mockPoolClient.query.mock.calls.map((c: any[]) => c[0]);
    expect(sqls.some((q) => q.includes('UPDATE worker_job_applications'))).toBe(false);
    expect(sqls.some((q) => q.includes('rejection_reverted'))).toBe(false);
  });

  it('não re-executa auto-rejeição se previousStage já era REJECTED (deduplicação — webhook duplicado)', async () => {
    const payload = buildPayload({ statusLabel: 'NOT_QUALIFIED' });
    mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mockResolvedValue({
      previousStage: 'REJECTED', // já foi auto-rejeitado — não re-executa
    });

    await useCase.execute(payload);

    const updateCall = mockPoolClient.query.mock.calls.find(
      (call: any[]) => typeof call[0] === 'string' && call[0].includes('UPDATE encuadres'),
    );
    expect(updateCall).toBeUndefined();

    const domainEventCall = mockPoolClient.query.mock.calls.find(
      (call: any[]) => typeof call[0] === 'string' && call[0].includes('domain_events'),
    );
    expect(domainEventCall).toBeUndefined();

    expect(mockPubsub.publish).not.toHaveBeenCalled();
  });

  it('faz rollback se UPDATE encuadres falhar no fluxo NOT_QUALIFIED', async () => {
    const payload = buildPayload({ statusLabel: 'NOT_QUALIFIED' });
    mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mockResolvedValue({
      previousStage: null,
    });

    mockPoolClient.query.mockImplementation((sql: string) => {
      if (sql === 'BEGIN') return Promise.resolve();
      if (sql === 'COMMIT') return Promise.resolve();
      if (sql === 'ROLLBACK') return Promise.resolve();
      if (sql.includes('UPDATE encuadres')) {
        return Promise.reject(new Error('FK violation'));
      }
      return Promise.resolve({ rows: [] });
    });

    await expect(useCase.execute(payload)).rejects.toThrow('FK violation');

    expect(mockPoolClient.query).toHaveBeenCalledWith('ROLLBACK');
    expect(mockPubsub.publish).not.toHaveBeenCalled();
    expect(mockPoolClient.release).toHaveBeenCalled();
  });

  // ─── 3b. PENDING: pula WJA upsert (Talentum ainda analisando) ────

  it('ANALYZED + PENDING → NÃO faz upsert de WJA (mantém stage atual)', async () => {
    const payload = buildPayload({ statusLabel: 'PENDING' });

    await useCase.execute(payload);

    expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).not.toHaveBeenCalled();
    expect(mockPubsub.publish).not.toHaveBeenCalled();
  });

  it('ANALYZED + PENDING → persiste status PENDING no prescreening', async () => {
    const payload = buildPayload({ statusLabel: 'PENDING' });

    await useCase.execute(payload);

    expect(mockPrescreeningRepo.upsertPrescreening).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'PENDING' }),
      expect.anything(), // client da transação (card + divergência)
    );
  });

  // ─── 4. Não insere em dryRun ───────────────────────────────────────

  it('não insere domain_event nem faz upsert em dryRun', async () => {
    const payload = buildPayload({ statusLabel: 'QUALIFIED' });

    const result = await useCase.execute(payload, { dryRun: true });

    expect(result.prescreeningId).toBe('tp-1');
    expect(mockPool.connect).not.toHaveBeenCalled();
    expect(mockPubsub.publish).not.toHaveBeenCalled();
    expect(mockPrescreeningRepo.upsertPrescreening).not.toHaveBeenCalled();
  });

  // ─── 5. Publica no Pub/Sub após commit ─────────────────────────────

  it('publica no Pub/Sub com eventId após commit', async () => {
    const payload = buildPayload({ statusLabel: 'QUALIFIED' });
    mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mockResolvedValue({
      previousStage: null, // nova application → transição para QUALIFIED
      currentStage: 'QUALIFIED',
    });

    await useCase.execute(payload);

    expect(mockPubsub.publish).toHaveBeenCalledWith('talentum-prescreening-qualified', {
      eventId: 'evt-uuid-123',
    });

    // Pub/Sub publish é chamado APÓS commit
    const commitIndex = mockPoolClient.query.mock.calls.findIndex(
      (call: any[]) => call[0] === 'COMMIT',
    );
    expect(commitIndex).toBeGreaterThan(-1);
    // publish é chamado fora do client.query — verificamos apenas que foi chamado
    expect(mockPubsub.publish).toHaveBeenCalledTimes(1);
  });

  // ─── 5b. Pub/Sub falha é não-fatal ─────────────────────────────────

  it('Pub/Sub publish failure é não-fatal (não lança erro)', async () => {
    const payload = buildPayload({ statusLabel: 'QUALIFIED' });
    mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mockResolvedValue({
      previousStage: null,
      currentStage: 'QUALIFIED',
    });
    mockPubsub.publish.mockRejectedValue(new Error('Pub/Sub unavailable'));

    const result = await useCase.execute(payload);

    expect(result.prescreeningId).toBe('ps-1');
    expect(mockPubsub.publish).toHaveBeenCalled();
  });

  it('Pub/Sub failure sem .message (valor não-Error) é não-fatal', async () => {
    const payload = buildPayload({ statusLabel: 'QUALIFIED' });
    mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mockResolvedValue({
      previousStage: null,
      currentStage: 'QUALIFIED',
    });
    mockPubsub.publish.mockRejectedValue('raw string rejection');

    const result = await useCase.execute(payload);
    expect(result.prescreeningId).toBe('ps-1');
  });

  // ─── 5c. score undefined → default 0 ────────────────────────────────

  it('score undefined → usa 0 como matchScore no WJA upsert', async () => {
    const payload = buildPayload({ statusLabel: 'QUALIFIED' });
    (payload.data.response as any).score = undefined;
    mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mockResolvedValue({
      previousStage: null,
    });

    await useCase.execute(payload);

    expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).toHaveBeenCalledWith(
      expect.objectContaining({ matchScore: 0 }),
      mockPoolClient,
    );
  });

  // ─── 5d. paridade de escala entre escritores (spec 120, escala-nota.md §6 item 3) ───────────
  // O serviço novo (E1) grava `matchScoreOf(nota)`; o webhook legado (E2) grava a nota crua. Mesma nota → mesmo `match_score`.
  // Morre se um dos dois voltar a multiplicar (o outro lado é o unitário de `matchScoreOf` e o e2e do serviço).

  it('paridade: nota 7,5 no webhook (E2) chega ao upsert igual ao matchScoreOf do serviço (E1)', async () => {
    await useCase.execute(buildPayload({ statusLabel: 'QUALIFIED', score: 7.5 }));

    const [dto] = mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mock.calls[0];
    expect(dto.matchScore).toBe(7.5);
    expect(dto.matchScore).toBe(matchScoreOf(7.5));
  });

  // ─── 6. Rollback se INSERT domain_events falhar ────────────────────

  it('faz rollback se INSERT em domain_events falhar', async () => {
    const payload = buildPayload({ statusLabel: 'QUALIFIED' });
    mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mockResolvedValue({
      previousStage: null,
      currentStage: 'QUALIFIED',
    });

    // Faz o INSERT em domain_events falhar
    mockPoolClient.query.mockImplementation((sql: string) => {
      if (sql === 'BEGIN') return Promise.resolve();
      if (sql === 'COMMIT') return Promise.resolve();
      if (sql === 'ROLLBACK') return Promise.resolve();
      if (sql.includes('domain_events')) {
        return Promise.reject(new Error('DB constraint violation'));
      }
      return Promise.resolve({ rows: [] });
    });

    await expect(useCase.execute(payload)).rejects.toThrow('DB constraint violation');

    expect(mockPoolClient.query).toHaveBeenCalledWith('ROLLBACK');
    expect(mockPubsub.publish).not.toHaveBeenCalled();
    expect(mockPoolClient.release).toHaveBeenCalled();
  });

  // ─── 7. Status não-ANALYZED: upsert application com prescreening.status, sem domain event ──

  it('faz upsert em worker_job_applications com status IN_PROGRESS mas não emite domain event', async () => {
    const payload = buildPayload({ status: 'IN_PROGRESS' });
    (payload.data.response as any).statusLabel = undefined;

    await useCase.execute(payload);

    // Deve chamar upsert com o status do prescreening como funnel stage
    expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).toHaveBeenCalledWith(
      expect.objectContaining({ applicationFunnelStage: 'IN_PROGRESS' }),
      mockPoolClient,
    );

    // Não deve emitir domain event (não é QUALIFIED)
    const domainEventCall = mockPoolClient.query.mock.calls.find(
      (call: any[]) => typeof call[0] === 'string' && call[0].includes('domain_events'),
    );
    expect(domainEventCall).toBeUndefined();
    expect(mockPubsub.publish).not.toHaveBeenCalled();
  });

  // ─── 8. previousStage null = primeira application → transição ──────

  it('trata previousStage null como transição (primeira application)', async () => {
    const payload = buildPayload({ statusLabel: 'QUALIFIED' });
    mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mockResolvedValue({
      previousStage: null, // primeira vez — null !== 'QUALIFIED'
      currentStage: 'QUALIFIED',
    });

    await useCase.execute(payload);

    // Deve emitir evento
    expect(mockPubsub.publish).toHaveBeenCalledWith('talentum-prescreening-qualified', {
      eventId: 'evt-uuid-123',
    });
  });

  // ─── 9. upsertQuestions para registerQuestions e response.state ────

  it('faz upsert de registerQuestions e response.state', async () => {
    const payload = buildPayload({ status: 'IN_PROGRESS' });
    (payload.data.response as any).statusLabel = undefined;
    payload.data.profile.registerQuestions = [
      { questionId: 'q1', question: 'Experiência?', answer: 'Sim', responseType: 'text' },
    ];
    payload.data.response.state = [
      { questionId: 'q2', question: 'Disponibilidade?', answer: 'Manhã' },
    ];

    await useCase.execute(payload);

    // upsertQuestion chamado 2x (1 register + 1 prescreening)
    expect(mockPrescreeningRepo.upsertQuestion).toHaveBeenCalledTimes(2);
    expect(mockPrescreeningRepo.upsertResponse).toHaveBeenCalledTimes(2);

    // Verifica source='register' para registerQuestions
    expect(mockPrescreeningRepo.upsertResponse).toHaveBeenCalledWith(
      expect.objectContaining({ responseSource: 'register' }),
    );
    // Verifica source='prescreening' para response.state
    expect(mockPrescreeningRepo.upsertResponse).toHaveBeenCalledWith(
      expect.objectContaining({ responseSource: 'prescreening' }),
    );
  });

  // ─── 10. resolveWorkerId — fallback phone → cuil ───────────────────

  it('resolve worker por phone quando email não encontra', async () => {
    mockWorkerLookup.findByEmailNormalized.mockResolvedValue({ getValue: () => null });
    mockWorkerLookup.findByPhoneCandidates.mockResolvedValue({ getValue: () => ({ id: 'w-phone' }) });

    const payload = buildPayload({ status: 'IN_PROGRESS' });
    (payload.data.response as any).statusLabel = undefined;

    const result = await useCase.execute(payload);
    expect(result.workerId).toBe('w-phone');
  });

  it('resolve worker por cuil quando email e phone não encontram', async () => {
    mockWorkerLookup.findByEmailNormalized.mockResolvedValue({ getValue: () => null });
    mockWorkerLookup.findByPhoneCandidates.mockResolvedValue({ getValue: () => null });
    mockWorkerLookup.findByCuit.mockResolvedValue({ getValue: () => ({ id: 'w-cuil' }) });

    const payload = buildPayload({ status: 'IN_PROGRESS' });
    (payload.data.response as any).statusLabel = undefined;
    payload.data.profile.cuil = '20-12345678-9';

    const result = await useCase.execute(payload);
    expect(result.workerId).toBe('w-cuil');
  });

  it('auto-cria worker se nenhum lookup encontra (e retorna workerId do auto-criado)', async () => {
    mockWorkerLookup.findByEmailNormalized.mockResolvedValue({ getValue: () => null });
    mockWorkerLookup.findByPhoneCandidates.mockResolvedValue({ getValue: () => null });

    const payload = buildPayload({ status: 'IN_PROGRESS' });
    (payload.data.response as any).statusLabel = undefined;

    const result = await useCase.execute(payload);
    // Worker auto-criado pelo pool.query INSERT INTO workers
    expect(result.workerId).toBe('w-auto');

    // Verifica que INSERT INTO workers foi chamado com auth_uid sintético
    const workerInsertCall = mockPool.query.mock.calls.find(
      (call: any[]) => typeof call[0] === 'string' && call[0].includes('INSERT INTO workers'),
    );
    expect(workerInsertCall).toBeDefined();
    expect(workerInsertCall[1][0]).toBe('talentum_prof-1'); // auth_uid = talentum_<profileId>
    expect(workerInsertCall[1][1]).toBe('juan@test.com');   // email
  });

  // ─── 11. extractId com isSuccess=false ──────────────────────────────

  it('extractId retorna null quando isSuccess=false — e auto-cria worker', async () => {
    mockWorkerLookup.findByEmailNormalized.mockResolvedValue({
      isSuccess: false,
      getValue: () => ({ id: 'should-not-use' }),
    });
    mockWorkerLookup.findByPhoneCandidates.mockResolvedValue({ getValue: () => null });

    const payload = buildPayload({ status: 'IN_PROGRESS' });
    (payload.data.response as any).statusLabel = undefined;

    const result = await useCase.execute(payload);
    // Email retornou isSuccess=false, phone retornou null → autoCreateWorker
    expect(result.workerId).toBe('w-auto');
  });

  // ─── 12. resolveJobPostingId retorna null em exceção ───────────────

  it('resolveJobPostingId retorna null quando lookup lança exceção', async () => {
    mockJobPostingLookup.findByTitleILike.mockRejectedValue(new Error('DB error'));

    const payload = buildPayload({ status: 'IN_PROGRESS' });
    (payload.data.response as any).statusLabel = undefined;

    const result = await useCase.execute(payload);
    // jobPostingId came from the mock prescreening repo passthrough (null from failed lookup)
    expect(result.jobPostingId).toBeNull();
  });

  // ─── 12.5. resolveJobPostingId extrai "CASO XXX" de nomes expandidos ──

  it('extrai "CASO XXX" de nome expandido do Talentum antes do lookup', async () => {
    const payload = buildPayload({ status: 'IN_PROGRESS' });
    (payload.data.response as any).statusLabel = undefined;
    payload.data.prescreening.name = 'CASO 182, AT, para pacientes con Depresión (F32) - Avellaneda';

    await useCase.execute(payload);

    expect(mockJobPostingLookup.findByTitleILike).toHaveBeenCalledWith('CASO 182');
  });

  it('usa nome original quando não contém padrão "CASO XXX"', async () => {
    const payload = buildPayload({ status: 'IN_PROGRESS' });
    (payload.data.response as any).statusLabel = undefined;
    payload.data.prescreening.name = 'Some Other Name';

    await useCase.execute(payload);

    expect(mockJobPostingLookup.findByTitleILike).toHaveBeenCalledWith('Some Other Name');
  });

  // ─── 12.6. spec 028 (caso-en-em-todo-lugar, D422, 24/09/2026) ──────────
  // Achado #6 (spec 027) fechado: religa ao parser COMPARTILHADO
  // (`parseCaseTitleReference`) em vez da regex própria (linha ~201, antiga
  // `/CASO\s+\d+/i`, que exigia dígito logo após "CASO " e não casava "CASO
  // EN1041-5597").
  //
  // O searchTerm passado a `findByTitleILike` é remontado via
  // `formatCaseNumber(caseNumber)` — NUNCA copiado cru do texto recebido —
  // porque precisa bater, via ILIKE, contra o título REAL gravado no
  // job_posting (`formatCaseTitle`, `caseNumberFormat.ts`): "CASO EN{n}-…"
  // para caso nativo (≥1000), "CASO {n}-…" para legado (<1000, D412 — a
  // sequence do ClickUp está CONGELADA em 828, então não existe (nem vai
  // existir) job_posting <1000 com título "CASO EN…"). A migration 472
  // reescreve TODAS as linhas nativas existentes (vivas e apagadas, SUP-5) —
  // então não sobra job_posting nativo com título sem EN para procurar; usar
  // o número cru do texto recebido (em vez de reformatar) NÃO bateria contra
  // o título real de um caso nativo.
  //   - CONTROLE: caso LEGADO (828, <1000) — searchTerm sempre "CASO 828",
  //     texto recebido com ou sem variação não muda o formato (sem prefixo).
  //   - novo: caso NATIVO (1041, ≥1000) — texto recebido pode chegar em
  //     qualquer estilo ("CASO 1041-…" ou "CASO EN1041-…", o Talentum pode
  //     mandar título desatualizado); o searchTerm SEMPRE sai "CASO EN1041",
  //     porque é isso que o job_posting real tem gravado. Essa era
  //     exatamente a hipótese de conserto marcada como NÃO CONFIRMADA na F0
  //     (`f0-medicao.md` §(b), "Não feito/desvio") — medida agora pela
  //     mecânica real do ILIKE (substring), a hipótese original ("mesmo
  //     searchTerm cru 'CASO 1041' pros dois") estava ERRADA; corrigida aqui.

  it('CONTROLE — caso legado (828, <1000): searchTerm sai sem prefixo, com ou sem "EN" no texto recebido', async () => {
    const payload = buildPayload({ status: 'IN_PROGRESS' });
    (payload.data.response as any).statusLabel = undefined;
    payload.data.prescreening.name = 'CASO 828-5597, AT, para pacientes con Depresión (F32) - Avellaneda';

    await useCase.execute(payload);

    expect(mockJobPostingLookup.findByTitleILike).toHaveBeenCalledWith('CASO 828');
  });

  it('"CASO 1041-5597" (nativo, texto do Talentum sem EN) → searchTerm reformatado "CASO EN1041", bate contra o título real', async () => {
    const payload = buildPayload({ status: 'IN_PROGRESS' });
    (payload.data.response as any).statusLabel = undefined;
    payload.data.prescreening.name = 'CASO 1041-5597, AT, para pacientes con Depresión (F32) - Avellaneda';

    await useCase.execute(payload);

    expect(mockJobPostingLookup.findByTitleILike).toHaveBeenCalledWith('CASO EN1041');
  });

  it('"CASO EN1041-5597" (nativo, texto já no formato D422) → searchTerm "CASO EN1041"', async () => {
    const payload = buildPayload({ status: 'IN_PROGRESS' });
    (payload.data.response as any).statusLabel = undefined;
    payload.data.prescreening.name = 'CASO EN1041-5597, AT, para pacientes con Depresión (F32) - Avellaneda';

    await useCase.execute(payload);

    expect(mockJobPostingLookup.findByTitleILike).toHaveBeenCalledWith('CASO EN1041');
  });

  // Achado CI #515 (24/09/2026, pós-D422): `formatCaseNumberTitle` decide o prefixo
  // "EN" pela FAIXA NUMÉRICA do `caseNumber` (≥1000), não pelo texto real do título
  // — então um número ≥1000 cujo título gravado ainda NÃO tem o prefixo (número
  // sintético de teste, ou título legado nunca reescrito por engano) não bate via
  // ILIKE contra o searchTerm formatado, e o job posting deixa de ser encontrado
  // mesmo existindo. Fallback restaura o comportamento pré-D422: se o searchTerm
  // formatado não achar, tenta o texto livre inteiro (`caseName`) antes de desistir.
  it('fallback: searchTerm formatado ("CASO EN{n}") não bate → tenta o texto livre inteiro antes de desistir', async () => {
    const payload = buildPayload({ status: 'IN_PROGRESS' });
    (payload.data.response as any).statusLabel = undefined;
    payload.data.prescreening.name = 'CASO 99950 WFF E2E';
    mockJobPostingLookup.findByTitleILike.mockImplementation((term: string) =>
      Promise.resolve(term === 'CASO 99950 WFF E2E' ? { id: 'jp-fallback' } : null),
    );

    const result = await useCase.execute(payload);

    expect(mockJobPostingLookup.findByTitleILike).toHaveBeenNthCalledWith(1, 'CASO EN99950');
    expect(mockJobPostingLookup.findByTitleILike).toHaveBeenNthCalledWith(2, 'CASO 99950 WFF E2E');
    expect(result.jobPostingId).toBe('jp-fallback');
  });

  // ─── 12.7. resolução pelo id do projeto Talentum (rascunho × oficial com o mesmo número de paciente) ──

  it('resolve pela vaga do prescreening.id (talentum_prescreening_id) e NÃO cai no título', async () => {
    mockJobPostingLookup.findByTalentumPrescreeningId.mockResolvedValue({ id: 'jp-oficial' });
    const payload = buildPayload({ status: 'IN_PROGRESS' });
    (payload.data.response as any).statusLabel = undefined;
    payload.data.prescreening.name = 'CASO 616-1, AT, rascunho e oficial compartilham o paciente';

    const result = await useCase.execute(payload);

    expect(mockJobPostingLookup.findByTalentumPrescreeningId).toHaveBeenCalledWith(payload.data.prescreening.id);
    expect(mockJobPostingLookup.findByTitleILike).not.toHaveBeenCalled();
    expect(result.jobPostingId).toBe('jp-oficial');
  });

  it('prescreening sem vaga oficial viva (null) → cai no fallback por título', async () => {
    mockJobPostingLookup.findByTalentumPrescreeningId.mockResolvedValue(null);
    mockJobPostingLookup.findByTitleILike.mockResolvedValue({ id: 'jp-titulo' });
    const payload = buildPayload({ status: 'IN_PROGRESS' });
    (payload.data.response as any).statusLabel = undefined;
    payload.data.prescreening.name = 'CASO 616-1';

    const result = await useCase.execute(payload);

    expect(mockJobPostingLookup.findByTitleILike).toHaveBeenCalledWith('CASO 616');
    expect(result.jobPostingId).toBe('jp-titulo');
  });

  it('o log diz o caminho que resolveu (por_prescreening_id | por_titulo_unico | nao_resolvido), sem texto livre', async () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const run = async () => {
      log.mockClear();
      const payload = buildPayload({ status: 'IN_PROGRESS' });
      (payload.data.response as any).statusLabel = undefined;
      payload.data.prescreening.name = 'CASO 616-1';
      await useCase.execute(payload);
      return log.mock.calls.flat().join(' | ');
    };
    mockJobPostingLookup.findByTalentumPrescreeningId.mockResolvedValue({ id: 'jp-o' });
    expect(await run()).toContain('caminho=por_prescreening_id');
    mockJobPostingLookup.findByTalentumPrescreeningId.mockResolvedValue(null);
    mockJobPostingLookup.findByTitleILike.mockResolvedValue({ id: 'jp-t' });
    expect(await run()).toContain('caminho=por_titulo_unico');
    mockJobPostingLookup.findByTitleILike.mockResolvedValue(null);
    expect(await run()).toContain('caminho=nao_resolvido');
    log.mockRestore();
  });

  // ─── 13. upsertQuestions com responseType vazio ─────────────────────

  it('usa responseType vazio quando não informado', async () => {
    const payload = buildPayload({ status: 'IN_PROGRESS' });
    (payload.data.response as any).statusLabel = undefined;
    payload.data.profile.registerQuestions = [
      { questionId: 'q1', question: 'Test?', answer: 'Yes' }, // no responseType
    ];

    await useCase.execute(payload);

    expect(mockPrescreeningRepo.upsertQuestion).toHaveBeenCalledWith({
      questionId: 'q1',
      question: 'Test?',
      responseType: '', // defaults to ''
    });
  });

  // ─── 14. upsertQuestions com answer vazia ───────────────────────────

  it('passa null para answer vazia', async () => {
    const payload = buildPayload({ status: 'IN_PROGRESS' });
    (payload.data.response as any).statusLabel = undefined;
    payload.data.response.state = [
      { questionId: 'q2', question: 'Disponibilidade?', answer: '' }, // empty answer
    ];

    await useCase.execute(payload);

    expect(mockPrescreeningRepo.upsertResponse).toHaveBeenCalledWith(
      expect.objectContaining({ answer: null }),
    );
  });

  // ═══════════════════════════════════════════════════════════════════
  // Auto-criação de Worker (Step 1.5)
  // ═══════════════════════════════════════════════════════════════════

  describe('auto-criação de worker (Step 1.5)', () => {
    beforeEach(() => {
      // Nenhum lookup encontra o worker
      mockWorkerLookup.findByEmailNormalized.mockResolvedValue({ getValue: () => null });
      mockWorkerLookup.findByPhoneCandidates.mockResolvedValue({ getValue: () => null });
    });

    it('cria worker com auth_uid sintético e phone normalizado', async () => {
      const payload = buildPayload({ status: 'INITIATED', phoneNumber: '1151265663' });
      (payload.data.response as any).statusLabel = undefined;

      await useCase.execute(payload);

      const insertCall = mockPool.query.mock.calls.find(
        (call: any[]) => typeof call[0] === 'string' && call[0].includes('INSERT INTO workers'),
      );
      expect(insertCall).toBeDefined();
      expect(insertCall[1][0]).toBe('talentum_prof-1');  // auth_uid
      expect(insertCall[1][1]).toBe('juan@test.com');    // email
      expect(insertCall[1][2]).toBe('5491151265663');    // phone normalizado (10 dígitos → 549...)
    });

    it('não auto-cria worker em dryRun', async () => {
      const payload = buildPayload({ status: 'INITIATED' });
      (payload.data.response as any).statusLabel = undefined;

      await useCase.execute(payload, { dryRun: true });

      const insertCall = mockPool.query.mock.calls.find(
        (call: any[]) => typeof call[0] === 'string' && call[0].includes('INSERT INTO workers'),
      );
      expect(insertCall).toBeUndefined();
    });

    it('normalizePhoneAR retorna vazio → phone salvo como null', async () => {
      const payload = buildPayload({ status: 'INITIATED', phoneNumber: '' });
      (payload.data.response as any).statusLabel = undefined;

      await useCase.execute(payload);

      const insertCall = mockPool.query.mock.calls.find(
        (call: any[]) => typeof call[0] === 'string' && call[0].includes('INSERT INTO workers'),
      );
      expect(insertCall).toBeDefined();
      expect(insertCall[1][2]).toBeNull(); // phone = null
    });

    it('recupera null quando 23505 mas nenhum row encontrado na SELECT de recovery', async () => {
      const uniqueError: any = new Error('duplicate key');
      uniqueError.code = '23505';

      mockPool.query.mockImplementation((sql: string) => {
        if (sql.includes('INSERT INTO workers')) return Promise.reject(uniqueError);
        if (sql.includes('SELECT id FROM workers')) return Promise.resolve({ rows: [] }); // no rows
        if (sql.includes('INSERT INTO encuadres')) return Promise.resolve({ rows: [] });
        return Promise.resolve({ rows: [] });
      });

      const payload = buildPayload({ status: 'IN_PROGRESS' });
      (payload.data.response as any).statusLabel = undefined;

      const result = await useCase.execute(payload);
      expect(result.workerId).toBeNull();
    });

    it('recupera worker existente em caso de unique constraint violation (email)', async () => {
      const uniqueError: any = new Error('duplicate key');
      uniqueError.code = '23505';

      mockPool.query.mockImplementation((sql: string) => {
        if (sql.includes('INSERT INTO workers')) return Promise.reject(uniqueError);
        if (sql.includes('SELECT id FROM workers')) {
          return Promise.resolve({ rows: [{ id: 'w-existing' }] });
        }
        if (sql.includes('INSERT INTO encuadres')) return Promise.resolve({ rows: [] });
        return Promise.resolve({ rows: [] });
      });

      const payload = buildPayload({ status: 'IN_PROGRESS' });
      (payload.data.response as any).statusLabel = undefined;

      const result = await useCase.execute(payload);
      expect(result.workerId).toBe('w-existing');
    });

    it('retorna null se auto-criação falha com erro não-constraint (não-fatal)', async () => {
      mockPool.query.mockImplementation((sql: string) => {
        if (sql.includes('INSERT INTO workers')) {
          return Promise.reject(new Error('connection timeout'));
        }
        if (sql.includes('INSERT INTO encuadres')) return Promise.resolve({ rows: [] });
        return Promise.resolve({ rows: [] });
      });

      const payload = buildPayload({ status: 'IN_PROGRESS' });
      (payload.data.response as any).statusLabel = undefined;

      // Não deve lançar — auto-criação é não-fatal
      const result = await useCase.execute(payload);
      expect(result.workerId).toBeNull();
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // Auto-criação de Encuadre (Step 3.6)
  // ═══════════════════════════════════════════════════════════════════

  describe('auto-criação de encuadre (Step 3.6)', () => {
    it('cria encuadre com import_source_audit=Talentum e dedup_hash baseado no prescreeningId', async () => {
      const payload = buildPayload({ status: 'IN_PROGRESS', prescreeningId: 'tp-abc' });
      (payload.data.response as any).statusLabel = undefined;

      await useCase.execute(payload);

      const encuadreCall = mockPool.query.mock.calls.find(
        (call: any[]) => typeof call[0] === 'string' && call[0].includes('INSERT INTO encuadres'),
      );
      expect(encuadreCall).toBeDefined();
      // Params: [workerId, jobPostingId, workerName, phone, dedupHash]
      expect(encuadreCall[1][0]).toBe('w-1');                          // worker_id
      expect(encuadreCall[1][1]).toBe('jp-1');                         // job_posting_id
      expect(encuadreCall[1][2]).toBe('Juan Perez');                   // worker_raw_name
      expect(encuadreCall[1][4]).toMatch(/^[a-f0-9]{32}$/);           // dedup_hash (md5 hex)
    });

    it('não cria encuadre se workerId é null', async () => {
      mockWorkerLookup.findByEmailNormalized.mockResolvedValue({ getValue: () => null });
      mockWorkerLookup.findByPhoneCandidates.mockResolvedValue({ getValue: () => null });

      // Faz auto-criação do worker falhar
      mockPool.query.mockImplementation((sql: string) => {
        if (sql.includes('INSERT INTO workers')) return Promise.reject(new Error('fail'));
        if (sql.includes('INSERT INTO encuadres')) return Promise.resolve({ rows: [] });
        return Promise.resolve({ rows: [] });
      });

      const payload = buildPayload({ status: 'IN_PROGRESS' });
      (payload.data.response as any).statusLabel = undefined;

      await useCase.execute(payload);

      const encuadreCall = mockPool.query.mock.calls.find(
        (call: any[]) => typeof call[0] === 'string' && call[0].includes('INSERT INTO encuadres'),
      );
      expect(encuadreCall).toBeUndefined();
    });

    it('não cria encuadre se jobPostingId é null', async () => {
      mockJobPostingLookup.findByTitleILike.mockResolvedValue(null);

      const payload = buildPayload({ status: 'IN_PROGRESS' });
      (payload.data.response as any).statusLabel = undefined;

      await useCase.execute(payload);

      const encuadreCall = mockPool.query.mock.calls.find(
        (call: any[]) => typeof call[0] === 'string' && call[0].includes('INSERT INTO encuadres'),
      );
      expect(encuadreCall).toBeUndefined();
    });

    it('falha de encuadre é não-fatal (não lança erro)', async () => {
      mockPool.query.mockImplementation((sql: string) => {
        if (sql.includes('INSERT INTO encuadres')) return Promise.reject(new Error('DB error'));
        return Promise.resolve({ rows: [] });
      });

      const payload = buildPayload({ status: 'IN_PROGRESS' });
      (payload.data.response as any).statusLabel = undefined;

      // Não deve lançar
      await expect(useCase.execute(payload)).resolves.toBeDefined();
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // PII guard — achado do gate 11/09 (medido: 608 ocorrências/7d em prd)
  // ═══════════════════════════════════════════════════════════════════

  describe('PII guard — resolveWorker/ensureEncuadre nunca logam valor cru', () => {
    const SENSITIVE_EMAIL = 'candidata.sensivel@example.com';
    const SENSITIVE_PHONE = '+5491122334455';
    const SENSITIVE_CUIL = '20-12345678-9';

    it('resolveWorker: e-mail e telefone mascarados, CUIL fora do log por completo', async () => {
      const consoleSpy = jest.spyOn(console, 'log').mockImplementation();
      const payload = buildPayload({ email: SENSITIVE_EMAIL, phoneNumber: SENSITIVE_PHONE });
      (payload.data.profile as any).cuil = SENSITIVE_CUIL;

      await useCase.execute(payload);

      const lines = consoleSpy.mock.calls.map((c) => String(c[0])).join('\n');
      // O documento (CUIL) NUNCA aparece — nem cru, nem mascarado.
      expect(lines).not.toContain(SENSITIVE_CUIL);
      expect(lines).not.toContain('12345678');
      // E-mail/telefone crus nunca aparecem.
      expect(lines).not.toContain(SENSITIVE_EMAIL);
      expect(lines).not.toContain('1122334455');
      // Mas a linha existe, com os campos mascarados (prova que não sumiu o log inteiro).
      expect(lines).toContain('resolveWorker | email=');
      expect(lines).toMatch(/phone=\+549\*\*\*\*\*\*4455/);
      consoleSpy.mockRestore();
    });

    // Achado do gate (11/09, medido 608 ocorrências/7d em prd): o `phoneNumber`
    // do webhook Talentum chega CRU, sem formato garantido (schema só exige
    // string não-vazia — ver fixture ':641', que usa exatamente este valor sem
    // E.164). O único teste acima só cobre o caminho E.164 — é autoteste de um
    // lado só. Este cobre o caminho que a máscara por POSIÇÃO de caractere
    // (versão anterior a este fix) EXPUNHA MAIS: '1151265663' virava '1151**5663'
    // (8 de 10 dígitos visíveis).
    it('resolveWorker: telefone NÃO-E.164 (dígitos crus, como chega do Talentum) também mascarado, sem prefixo local exposto', async () => {
      const consoleSpy = jest.spyOn(console, 'log').mockImplementation();
      const NON_E164_PHONE = '1151265663';
      const payload = buildPayload({ phoneNumber: NON_E164_PHONE });

      await useCase.execute(payload);

      const lines = consoleSpy.mock.calls.map((c) => String(c[0])).join('\n');
      expect(lines).toMatch(/phone=\*\*\*\*\*\*5663/);
      // O número cru inteiro, e qualquer prefixo local dele, nunca aparecem.
      expect(lines).not.toContain(NON_E164_PHONE);
      expect(lines).not.toContain('11512');
      consoleSpy.mockRestore();
    });

    it('ensureEncuadre: erro não-Error (rejeição com valor cru) é normalizado antes de ir pro reportError', async () => {
      const payload = buildPayload();
      // INSERT INTO encuadres rejeita com um valor NÃO-Error (string crua) —
      // cobre o branch `err instanceof Error ? err : new Error(String(err))`.
      mockPool.query.mockImplementation((sql: string) => {
        if (sql.includes('INSERT INTO encuadres')) {
          return Promise.reject('encuadre boom');
        }
        if (sql.includes('WITH RECURSIVE chain')) {
          return Promise.resolve({ rows: [{ id: 'w-1', depth: 0, merged_into_id: null }] });
        }
        return Promise.resolve({ rows: [] });
      });

      await useCase.execute(payload);

      expect(reportError).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({ source: 'ProcessTalentumPrescreening:ensureEncuadre' }),
      );
      const [normalizedErr] = (reportError as jest.Mock).mock.calls.find(
        (call) => call[1]?.source === 'ProcessTalentumPrescreening:ensureEncuadre',
      );
      expect(normalizedErr.message).toBe('encuadre boom');
    });

    it('ensureEncuadre: nome NUNCA aparece — só presença (hasName)', async () => {
      const consoleSpy = jest.spyOn(console, 'log').mockImplementation();
      const payload = buildPayload({ status: 'IN_PROGRESS' });
      (payload.data.response as any).statusLabel = undefined;
      // firstName/lastName fixos em 'Juan'/'Perez' via buildPayload — nome completo:
      const SENSITIVE_NAME = 'Juan Perez';

      await useCase.execute(payload);

      const lines = consoleSpy.mock.calls.map((c) => String(c[0])).join('\n');
      expect(lines).not.toContain(SENSITIVE_NAME);
      expect(lines).toMatch(/ensureEncuadre \| worker=.* \| job=.* \| hasName=true/);
      consoleSpy.mockRestore();
    });

    // Sabotagem: restaura em CÓPIA o `console.log` ANTIGO (interpolando o valor cru) —
    // prova que a asserção acima É capaz de detectar o vazamento, não é morta.
    // Valores passam por variáveis de nome neutro antes do template literal —
    // mesmo runtime, sem repetir email/phone/cuil junto de um console.log de
    // verdade (o próprio V5 casaria a reprodução, do jeito certo — 8a856c73).
    it('sabotagem: reproduzindo o log ANTIGO, a asserção acima cairia', () => {
      const consoleSpy = jest.spyOn(console, 'log').mockImplementation();
      const TAG = '[ProcessTalentumPrescreening]';

      // Comportamento ANTIGO (pré-fix): email/phone/cuil crus.
      const valorAntigoCru1 = SENSITIVE_EMAIL;
      const valorAntigoCru2 = SENSITIVE_PHONE;
      const valorAntigoCru3 = SENSITIVE_CUIL;
      console.log(`${TAG} resolveWorker | email=${valorAntigoCru1} | phone=${valorAntigoCru2} | cuil=${valorAntigoCru3}`);
      const oldLines = consoleSpy.mock.calls.map((c) => String(c[0])).join('\n');
      expect(oldLines).toContain(valorAntigoCru1); // confirma: o formato antigo VAZAVA
      expect(oldLines).toContain(valorAntigoCru3);

      consoleSpy.mockRestore();
    });

    // Achado do gate, C3 do parecer do lex (2ª rodada): resolveJobPosting logava
    // o nome/título LIVRE do projeto no Talentum cru. Medido em prd (7d): 400/590
    // NÃO batem o formato exato "CASO N" — nunca se loga o texto livre.
    it('resolveJobPosting: nome livre do Talentum NUNCA aparece — só caseRef extraído ou <outro>', async () => {
      const consoleSpy = jest.spyOn(console, 'log').mockImplementation();
      const SENSITIVE_CASE_NAME = 'CASO 681 — Paciente com nome no título do projeto';
      const payload = buildPayload();
      (payload.data.prescreening as any).name = SENSITIVE_CASE_NAME;

      await useCase.execute(payload);

      const lines = consoleSpy.mock.calls.map((c) => String(c[0])).join('\n');
      expect(lines).not.toContain(SENSITIVE_CASE_NAME);
      expect(lines).not.toContain('Paciente com nome');
      expect(lines).toContain('resolveJobPosting | caseRef=CASO 681');
      consoleSpy.mockRestore();
    });

    it('resolveJobPosting: nome SEM padrão "CASO N" vira marcador fixo <outro>, nunca o texto livre', async () => {
      const consoleSpy = jest.spyOn(console, 'log').mockImplementation();
      const SENSITIVE_FREE_TEXT = 'Acompañante para Sra. Sensível — zona norte';
      const payload = buildPayload();
      (payload.data.prescreening as any).name = SENSITIVE_FREE_TEXT;

      await useCase.execute(payload);

      const lines = consoleSpy.mock.calls.map((c) => String(c[0])).join('\n');
      expect(lines).not.toContain(SENSITIVE_FREE_TEXT);
      expect(lines).not.toContain('Sensível');
      expect(lines).toContain('resolveJobPosting | caseRef=<outro>');
      consoleSpy.mockRestore();
    });

    // Sabotagem: reproduz o console.log ANTIGO (nome livre cru) — prova que a
    // asserção acima detectaria o vazamento se o fix fosse desfeito.
    it('sabotagem: reproduzindo o console.log ANTIGO (nome livre do Talentum cru), a asserção acima cairia', () => {
      const consoleSpy = jest.spyOn(console, 'log').mockImplementation();
      const TAG = '[ProcessTalentumPrescreening]';
      const SENSITIVE_FREE_TEXT = 'Acompañante para Sra. Sensível — zona norte';
      console.log(`${TAG} resolveJobPosting | name="${SENSITIVE_FREE_TEXT}"`);
      const oldLines = consoleSpy.mock.calls.map((c) => String(c[0])).join('\n');
      expect(oldLines).toContain(SENSITIVE_FREE_TEXT); // confirma: o formato antigo vazava
      consoleSpy.mockRestore();
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // Progressão de status (INITIATED → IN_PROGRESS → COMPLETED → QUALIFIED)
  // ═══════════════════════════════════════════════════════════════════

  describe('progressão de application_funnel_stage', () => {
    it('INITIATED (Talentum subtype) → application_funnel_stage = PRE_SCREENING (migration 230: conversão interna)', async () => {
      // O Zod do webhook aceita 'INITIATED' como subtype — NÃO foi alterado.
      // deriveFunnelStage() converte internamente para PRE_SCREENING antes de gravar na WJA.
      const payload = buildPayload({ status: 'INITIATED' });
      (payload.data.response as any).statusLabel = undefined;

      await useCase.execute(payload);

      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).toHaveBeenCalledWith(
        expect.objectContaining({ applicationFunnelStage: 'PRE_SCREENING' }),
        mockPoolClient,
      );
    });

    it('IN_PROGRESS → application_funnel_stage = IN_PROGRESS', async () => {
      const payload = buildPayload({ status: 'IN_PROGRESS' });
      (payload.data.response as any).statusLabel = undefined;

      await useCase.execute(payload);

      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).toHaveBeenCalledWith(
        expect.objectContaining({ applicationFunnelStage: 'IN_PROGRESS' }),
        mockPoolClient,
      );
    });

    it('COMPLETED → application_funnel_stage = COMPLETED', async () => {
      const payload = buildPayload({ status: 'COMPLETED' });
      (payload.data.response as any).statusLabel = undefined;

      await useCase.execute(payload);

      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).toHaveBeenCalledWith(
        expect.objectContaining({ applicationFunnelStage: 'COMPLETED' }),
        mockPoolClient,
      );
    });

    it('ANALYZED + QUALIFIED → application_funnel_stage = QUALIFIED', async () => {
      const payload = buildPayload({ status: 'ANALYZED', statusLabel: 'QUALIFIED' });

      await useCase.execute(payload);

      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).toHaveBeenCalledWith(
        expect.objectContaining({ applicationFunnelStage: 'QUALIFIED' }),
        mockPoolClient,
      );
    });

    it('ANALYZED + NOT_QUALIFIED → upsert WJA já com REJECTED (F3 pré-conversão) + auto-reject completa fluxo encuadre', async () => {
      const payload = buildPayload({ status: 'ANALYZED', statusLabel: 'NOT_QUALIFIED' });
      mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mockResolvedValue({
        previousStage: null, // primeira vez → auto-reject ativo
      });

      await useCase.execute(payload);

      // F3 (migration 191): NOT_QUALIFIED foi removido do enum. ProcessTalentumPrescreening
      // converte NOT_QUALIFIED → REJECTED ANTES do upsert (senão CHECK constraint quebra).
      // handleNotQualifiedTransition continua rodando depois para encuadre RECHAZADO + domain events.
      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).toHaveBeenCalledWith(
        expect.objectContaining({ applicationFunnelStage: 'REJECTED' }),
        mockPoolClient,
      );

      // Auto-reject: WJA imediatamente promovido para REJECTED na mesma transação
      const updateWjaCall = mockPoolClient.query.mock.calls.find(
        (call: any[]) =>
          typeof call[0] === 'string' &&
          call[0].includes('UPDATE worker_job_applications') &&
          call[0].includes("'REJECTED'"),
      );
      expect(updateWjaCall).toBeDefined();

      // domain_event funnel_stage.rejected emitido
      const rejectedEventCall = mockPoolClient.query.mock.calls.find(
        (call: any[]) => typeof call[0] === 'string' && call[0].includes('funnel_stage.rejected'),
      );
      expect(rejectedEventCall).toBeDefined();
    });

    it('ANALYZED + IN_DOUBT → application_funnel_stage = IN_DOUBT', async () => {
      const payload = buildPayload({ status: 'ANALYZED', statusLabel: 'IN_DOUBT' });

      await useCase.execute(payload);

      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).toHaveBeenCalledWith(
        expect.objectContaining({ applicationFunnelStage: 'IN_DOUBT' }),
        mockPoolClient,
      );
    });

    it('ANALYZED + QUALIFIED persiste status QUALIFIED (não ANALYZED) no prescreening', async () => {
      const payload = buildPayload({ status: 'ANALYZED', statusLabel: 'QUALIFIED' });

      await useCase.execute(payload);

      expect(mockPrescreeningRepo.upsertPrescreening).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'QUALIFIED' }),
        expect.anything(),
      );
    });

    it('ANALYZED sem statusLabel → NÃO faz upsert (ANALYZED não é valor válido)', async () => {
      const payload = buildPayload({ status: 'ANALYZED' });
      (payload.data.response as any).statusLabel = undefined;

      await useCase.execute(payload);

      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).not.toHaveBeenCalled();
    });

    it('cada webhook atualiza o stage — simula fluxo completo INITIATED → QUALIFIED', async () => {
      // Webhook 1: INITIATED (Talentum subtype) → PRE_SCREENING (canônico interno, migration 230)
      const p1 = buildPayload({ status: 'INITIATED' });
      (p1.data.response as any).statusLabel = undefined;
      await useCase.execute(p1);

      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).toHaveBeenLastCalledWith(
        expect.objectContaining({ applicationFunnelStage: 'PRE_SCREENING' }),
        mockPoolClient,
      );

      // Webhook 2: IN_PROGRESS
      const p2 = buildPayload({ status: 'IN_PROGRESS' });
      (p2.data.response as any).statusLabel = undefined;
      await useCase.execute(p2);

      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).toHaveBeenLastCalledWith(
        expect.objectContaining({ applicationFunnelStage: 'IN_PROGRESS' }),
        mockPoolClient,
      );

      // Webhook 3: COMPLETED
      const p3 = buildPayload({ status: 'COMPLETED' });
      (p3.data.response as any).statusLabel = undefined;
      await useCase.execute(p3);

      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).toHaveBeenLastCalledWith(
        expect.objectContaining({ applicationFunnelStage: 'COMPLETED' }),
        mockPoolClient,
      );

      // Webhook 4: ANALYZED + QUALIFIED
      mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mockResolvedValue({
        previousStage: 'COMPLETED',
      });
      const p4 = buildPayload({ status: 'ANALYZED', statusLabel: 'QUALIFIED' });
      await useCase.execute(p4);

      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).toHaveBeenLastCalledWith(
        expect.objectContaining({ applicationFunnelStage: 'QUALIFIED' }),
        mockPoolClient,
      );

      // Total: 4 upserts em worker_job_applications
      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).toHaveBeenCalledTimes(4);
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // Fluxo completo: worker não existe → auto-criar → encuadre → funnel
  // ═══════════════════════════════════════════════════════════════════

  describe('fluxo completo para worker novo', () => {
    it('auto-cria worker, cria encuadre e atualiza funnel stage', async () => {
      // Worker não existe em nenhum lookup
      mockWorkerLookup.findByEmailNormalized.mockResolvedValue({ getValue: () => null });
      mockWorkerLookup.findByPhoneCandidates.mockResolvedValue({ getValue: () => null });

      const payload = buildPayload({ status: 'IN_PROGRESS' });
      (payload.data.response as any).statusLabel = undefined;

      const result = await useCase.execute(payload);

      // 1. Worker auto-criado
      expect(result.workerId).toBe('w-auto');

      // 2. Prescreening upsertado com workerId do auto-criado
      expect(mockPrescreeningRepo.upsertPrescreening).toHaveBeenCalledWith(
        expect.objectContaining({ workerId: 'w-auto' }),
        expect.anything(),
      );

      // 3. worker_job_applications atualizado com IN_PROGRESS
      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).toHaveBeenCalledWith(
        expect.objectContaining({
          workerId: 'w-auto',
          applicationFunnelStage: 'IN_PROGRESS',
        }),
        mockPoolClient,
      );

      // 4. Encuadre criado
      const encuadreCall = mockPool.query.mock.calls.find(
        (call: any[]) => typeof call[0] === 'string' && call[0].includes('INSERT INTO encuadres'),
      );
      expect(encuadreCall).toBeDefined();
      expect(encuadreCall[1][0]).toBe('w-auto'); // worker_id
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // effectiveStatus — cobertura de todos os valores possíveis
  // Garante que o mapeamento nunca produz um valor fora do tipo
  // TalentumPrescreeningStatus (prevenção do bug CHECK constraint).
  // ═══════════════════════════════════════════════════════════════════

  describe('effectiveStatus — cobertura de todos os valores possíveis', () => {
    const VALID_DB_STATUSES: TalentumPrescreeningStatus[] = [
      'INITIATED', 'IN_PROGRESS', 'COMPLETED', 'ANALYZED',
      'QUALIFIED', 'NOT_QUALIFIED', 'IN_DOUBT', 'PENDING',
    ];

    // subtypes que mapeiam diretamente para status (sem statusLabel)
    it.each(['INITIATED', 'IN_PROGRESS', 'COMPLETED'] as const)(
      'subtype=%s (sem statusLabel) → upsertPrescreening recebe status=%s (valor válido)',
      async (subtype) => {
        const payload = buildPayload({ status: subtype });
        (payload.data.response as any).statusLabel = undefined;

        await useCase.execute(payload);

        const call = mockPrescreeningRepo.upsertPrescreening.mock.calls[0][0];
        expect(call.status).toBe(subtype);
        expect(VALID_DB_STATUSES).toContain(call.status);
      },
    );

    // ANALYZED + statusLabel → usa statusLabel como effectiveStatus
    it.each(['QUALIFIED', 'NOT_QUALIFIED', 'IN_DOUBT'] as const)(
      'ANALYZED + statusLabel=%s → upsertPrescreening recebe status=%s (valor válido)',
      async (statusLabel) => {
        const payload = buildPayload({ status: 'ANALYZED', statusLabel });

        await useCase.execute(payload);

        const call = mockPrescreeningRepo.upsertPrescreening.mock.calls[0][0];
        expect(call.status).toBe(statusLabel);
        expect(VALID_DB_STATUSES).toContain(call.status);
      },
    );

    // Caso especial: ANALYZED + PENDING → persiste PENDING (statusLabel vence, não subtype)
    it('ANALYZED + statusLabel=PENDING → upsertPrescreening recebe status=PENDING (não ANALYZED)', async () => {
      const payload = buildPayload({ status: 'ANALYZED', statusLabel: 'PENDING' });

      await useCase.execute(payload);

      const call = mockPrescreeningRepo.upsertPrescreening.mock.calls[0][0];
      expect(call.status).toBe('PENDING');
      expect(call.status).not.toBe('ANALYZED');
      expect(VALID_DB_STATUSES).toContain(call.status);
    });
  });

  // ─── Resolução ciente de merge (caso Norma Araujo, 13/08) ──────────
  //
  // O lookup por e-mail/telefone/CUIL devolve a linha crua de `workers`,
  // inclusive uma já fundida em outra. Escrever nela cria uma segunda
  // postulação da MESMA pessoa na mesma vaga — a UNIQUE (worker_id,
  // job_posting_id) não pega, porque os IDs são diferentes.

  describe('spec 084 F4/F17 — projeto de vaga DADA DE BAJA ainda recebendo candidato', () => {
    const poolComVaga = (status: string) => {
      const base = mockPool.query.getMockImplementation();
      mockPool.query.mockImplementation((sql: string, params?: unknown[]) => {
        if (sql.includes('SELECT status FROM job_postings')) return Promise.resolve({ rows: [{ status }] });
        return base!(sql, params);
      });
    };

    it('DE_BAJA: a resposta é GUARDADA e MARCADA, mas não entra no Kanban (sem WJA, sem encuadre, sem evento QUALIFIED)', async () => {
      poolComVaga('DE_BAJA');
      const payload = buildPayload({ statusLabel: 'QUALIFIED' });
      const result = await useCase.execute(payload);

      expect(mockPrescreeningRepo.upsertPrescreening).toHaveBeenCalledTimes(1);   // nada se perde
      const marcou = mockPool.query.mock.calls.find((c: unknown[]) => String(c[0]).includes('held_for_baja = true'));
      expect(marcou).toBeDefined();                                                  // fica marcado
      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).not.toHaveBeenCalled(); // fora do Kanban
      // Só a transação do CARD (BEGIN do persistPrescreening, que também grava a divergência). A transação do funil
      // (WJA + domain_events) NÃO abre: nenhum evento de funil e nenhuma instrução nela.
      const begins = mockPoolClient.query.mock.calls.filter((c: unknown[]) => c[0] === 'BEGIN');
      expect(begins).toHaveLength(1);
      expect(mockPoolClient.query.mock.calls.some((c: unknown[]) => String(c[0]).includes('domain_events'))).toBe(false);
      expect(mockPubsub.publish).not.toHaveBeenCalled();                              // nenhuma mensagem ao prestador
      expect(result.jobPostingId).toBe('jp-1');
    });

    it('controle: vaga SEARCHING segue o fluxo de sempre (WJA no Kanban)', async () => {
      poolComVaga('SEARCHING');
      await useCase.execute(buildPayload({ statusLabel: 'QUALIFIED' }));
      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).toHaveBeenCalled();
      expect(mockPool.query.mock.calls.some((c: unknown[]) => String(c[0]).includes('held_for_baja'))).toBe(false);
      // funil + card: 2 transações
      expect(mockPoolClient.query.mock.calls.filter((c: unknown[]) => c[0] === 'BEGIN')).toHaveLength(2);
    });

    // O guard testa a vaga FINAL em que o card foi gravado, não a resolvida neste evento. O repo é um mock que devolve o
    // job_posting_id gravado (`stored`), como o COALESCE faria quando o título não sobrescreve a dona já gravada.
    const statusPorVaga = (porVaga: Record<string, string>) => {
      const base = mockPool.query.getMockImplementation();
      mockPool.query.mockImplementation((sql: string, params?: unknown[]) => {
        if (sql.includes('SELECT status FROM job_postings')) return Promise.resolve({ rows: [{ status: porVaga[String(params?.[0])] }] });
        return base!(sql, params);
      });
    };
    const gravadaEm = (stored: string) =>
      mockPrescreeningRepo.upsertPrescreening.mockImplementation((dto: any) => Promise.resolve({
        prescreening: { id: 'ps-1', talentumPrescreeningId: dto.talentumPrescreeningId, workerId: dto.workerId, jobPostingId: stored },
        created: false,
        previousJobPostingId: stored,
      }));

    it('guard olha a vaga FINAL: título resolve vaga ativa, mas o card está gravado na DONA em DE_BAJA → guardado, fora do Kanban', async () => {
      mockJobPostingLookup.findByTalentumPrescreeningId.mockResolvedValue(null);          // este evento só resolve por título
      mockJobPostingLookup.findByTitleILike.mockResolvedValue({ id: 'jp-title' });
      gravadaEm('jp-owner');                                                              // título não sobrescreve a dona gravada
      statusPorVaga({ 'jp-title': 'SEARCHING', 'jp-owner': 'DE_BAJA' });

      await useCase.execute(buildPayload({ statusLabel: 'QUALIFIED' }));

      expect(mockPool.query.mock.calls.some((c: unknown[]) => String(c[0]).includes('held_for_baja = true'))).toBe(true);
      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).not.toHaveBeenCalled();
    });

    it('guard olha a vaga FINAL: resolvida por título em DE_BAJA, mas o card foi gravado na DONA ativa → segue o fluxo (WJA na dona)', async () => {
      mockJobPostingLookup.findByTalentumPrescreeningId.mockResolvedValue(null);          // só título neste evento
      mockJobPostingLookup.findByTitleILike.mockResolvedValue({ id: 'jp-title' });
      gravadaEm('jp-owner');
      statusPorVaga({ 'jp-title': 'DE_BAJA', 'jp-owner': 'SEARCHING' });

      await useCase.execute(buildPayload({ statusLabel: 'QUALIFIED' }));

      expect(mockPool.query.mock.calls.some((c: unknown[]) => String(c[0]).includes('held_for_baja'))).toBe(false);
      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).toHaveBeenCalledWith(
        expect.objectContaining({ jobPostingId: 'jp-owner' }), expect.anything());
    });
  });

  describe('resolução ciente de merge', () => {
    /**
     * Faz a cadeia `from` → `to` (1 salto) na query recursiva, no shape que
     * `resolveCanonicalWorkerId` lê: a linha mais profunda da corrente.
     * `to = null` = corrente que não termina em worker vivo (ciclo) — a linha
     * mais profunda ainda tem `merged_into_id` preenchido.
     */
    function mockMergeChain(from: string, to: string | null) {
      mockPool.query.mockImplementation((sql: string, params?: unknown[]) => {
        if (sql.includes('WITH RECURSIVE chain')) {
          const id = params?.[0];
          if (id === from) {
            return Promise.resolve({
              rows: to
                ? [{ id: to, depth: 1, merged_into_id: null }]
                : [{ id: from, depth: 10, merged_into_id: 'w-loop' }],
            });
          }
          return Promise.resolve({ rows: [{ id, depth: 0, merged_into_id: null }] });
        }
        if (sql.includes('AS alive')) return Promise.resolve({ rows: [{ alive: 1 }] });
        if (sql.includes('INSERT INTO workers')) return Promise.resolve({ rows: [{ id: 'w-auto' }] });
        if (sql.includes('SELECT id FROM workers')) return Promise.resolve({ rows: [{ id: 'w-dead' }] });
        return Promise.resolve({ rows: [] });
      });
    }

    it('lookup devolveu registro fundido → escreve a postulação no SOBREVIVENTE', async () => {
      mockWorkerLookup.findByEmailNormalized.mockResolvedValue({ getValue: () => ({ id: 'w-dead' }) } as never);
      mockMergeChain('w-dead', 'w-alive');

      await useCase.execute(buildPayload({ statusLabel: 'QUALIFIED' }));

      const wja = mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mock.calls[0][0];
      expect(wja.workerId).toBe('w-alive');
      expect(wja.workerId).not.toBe('w-dead');
    });

    it('worker vivo segue intocado (sem regressão no caminho normal)', async () => {
      mockWorkerLookup.findByEmailNormalized.mockResolvedValue({ getValue: () => ({ id: 'w-alive' }) } as never);
      mockMergeChain('w-alive', 'w-alive');

      await useCase.execute(buildPayload({ statusLabel: 'QUALIFIED' }));

      const wja = mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mock.calls[0][0];
      expect(wja.workerId).toBe('w-alive');
    });

    it('cadeia quebrada (ciclo) → mantém o ID cru, NUNCA auto-cria outro cadastro', async () => {
      // Devolver null aqui faria o fluxo auto-criar um worker novo — mais uma
      // duplicata da mesma pessoa, pior que o bug original.
      mockWorkerLookup.findByEmailNormalized.mockResolvedValue({ getValue: () => ({ id: 'w-dead' }) } as never);
      mockMergeChain('w-dead', null);

      await useCase.execute(buildPayload({ statusLabel: 'QUALIFIED' }));

      const wja = mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mock.calls[0][0];
      expect(wja.workerId).toBe('w-dead');
      expect(
        mockPool.query.mock.calls.some(([sql]: [string]) => sql.includes('INSERT INTO workers')),
      ).toBe(false);
      // Escrever num cadastro possivelmente morto é exceção: precisa de alarme
      // de verdade (reportError → Cloud Error Reporting), não console.error.
      expect(reportError).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('cadeia de merge não resolveu') }),
        expect.objectContaining({ source: 'ProcessTalentumPrescreening:toCanonical' }),
      );
    });
  });

  describe('telefone do Talentum sem o 9 do móvel (prd 04/11: 29 candidatas sem worker)', () => {
    // Espelha o WHERE de WorkerRepository.findByPhoneCandidates:
    // phone = ANY(candidatos) [AND merged_into_id IS NULL, salvo includeMerged] AND deleted_at IS NULL.
    function fakePhoneLookup(rows: Array<{ id: string; phone: string; mergedIntoId?: string | null; deletedAt?: Date | null }>) {
      mockWorkerLookup.findByPhoneCandidates.mockImplementation(async (candidates: string[], opts?: { includeMerged?: boolean }) => {
        const hits = rows.filter((r) => candidates.includes(r.phone) && (opts?.includeMerged || !r.mergedIntoId) && !r.deletedAt);
        return { getValue: () => (hits[0] ? { id: hits[0].id } : null), ids: hits.map((h) => h.id) } as never;
      });
    }
    const SEM_O_9 = '541155261243'; // como o Talentum manda (12 dígitos)
    const COM_O_9 = '5491155261243'; // como o worker está gravado

    beforeEach(() => {
      mockWorkerLookup.findByEmailNormalized.mockResolvedValue({ getValue: () => null } as never);
    });

    it('(a) telefone sem o 9 resolve o worker gravado com o 9, sem auto-criar', async () => {
      fakePhoneLookup([{ id: 'w-com-9', phone: COM_O_9 }]);

      const result = await useCase.execute(buildPayload({ phoneNumber: SEM_O_9, status: 'INITIATED' }));

      expect(result.workerId).toBe('w-com-9');
      expect(mockPool.query.mock.calls.some(([sql]: [string]) => sql.includes('INSERT INTO workers'))).toBe(false);
      expect(mockWorkerLookup.findByPhoneCandidates.mock.calls[0][0]).toContain(COM_O_9);
    });

    it('(b) worker deletado com o mesmo telefone NÃO é escolhido', async () => {
      fakePhoneLookup([
        { id: 'w-deleted', phone: COM_O_9, deletedAt: new Date() },
      ]);

      const result = await useCase.execute(buildPayload({ phoneNumber: SEM_O_9, status: 'INITIATED' }));

      expect(result.workerId).not.toBe('w-deleted');
      expect(result.workerId).toBe('w-auto'); // caiu no auto-create
    });

    it('(c) colisão 23505 no auto-create: o fallback resolve pelo telefone normalizado', async () => {
      const uniqueError: any = new Error('duplicate key');
      uniqueError.code = '23505';
      // 1ª chamada (resolve) não acha (corrida: o cadastro aparece entre o lookup e o INSERT); 2ª (fallback) acha.
      mockWorkerLookup.findByPhoneCandidates
        .mockResolvedValueOnce({ getValue: () => null } as never)
        .mockResolvedValueOnce({ getValue: () => ({ id: 'w-com-9' }) } as never);
      mockPool.query.mockImplementation((sql: string, params?: unknown[]) => {
        if (sql.includes('WITH RECURSIVE chain')) return Promise.resolve({ rows: [{ id: params?.[0], depth: 0, merged_into_id: null }] });
        if (sql.includes('INSERT INTO workers')) return Promise.reject(uniqueError);
        return Promise.resolve({ rows: [] }); // SELECT auth_uid/e-mail: nada (era o bug: devolvia null)
      });

      const result = await useCase.execute(buildPayload({ phoneNumber: SEM_O_9, status: 'INITIATED' }));

      expect(result.workerId).toBe('w-com-9');
      expect(mockWorkerLookup.findByPhoneCandidates).toHaveBeenCalledTimes(2);
      expect(mockWorkerLookup.findByPhoneCandidates.mock.calls[1][0]).toContain(COM_O_9);
    });

    it('worker nem resolvido nem criado → UM alarme (reportError com o marcador), telefone mascarado, resposta inalterada', async () => {
      fakePhoneLookup([]);
      mockPool.query.mockImplementation((sql: string) => {
        if (sql.includes('INSERT INTO workers')) return Promise.reject(new Error('boom'));
        return Promise.resolve({ rows: [] });
      });
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      const result = await useCase.execute(buildPayload({ phoneNumber: SEM_O_9, status: 'INITIATED' }));

      expect(result.workerId).toBeNull(); // sem throw: o 200 ao Talentum não muda
      const workerNull = (reportError as jest.Mock).mock.calls.filter((c) => (c[1] as any)?.kind === 'WORKER_NULL');
      expect(workerNull).toHaveLength(1); // alarme duplicado removido: um só
      expect((workerNull[0][1] as any).alert).toBe('TALENTUM_WORKER_UNRESOLVED');
      const logged = JSON.stringify([workerNull, errSpy.mock.calls]);
      expect(logged).not.toContain(SEM_O_9);
      expect(logged).not.toContain('juan@test.com');
      errSpy.mockRestore();
    });
  });
  // ─── Espelho do Talentum (M2) + alarme por evento ──────────────────

  describe('espelho do Talentum: vaga dona por id e alarme de divergência', () => {
    const divergenceKinds = () =>
      mockPrescreeningRepo.insertDivergence.mock.calls.map((c: any[]) => c[0].kind);

    it('M2: o 2º evento do mesmo prescreening vai para a vaga DONA por id e o funil usa a dona, não a do título', async () => {
      mockJobPostingLookup.findByTalentumPrescreeningId.mockResolvedValue({ id: 'jp-owner' });
      mockJobPostingLookup.findByTitleILike.mockResolvedValue({ id: 'jp-title' });
      mockPrescreeningRepo.upsertPrescreening.mockImplementation((dto: any) => Promise.resolve({
        prescreening: { id: 'ps-1', talentumPrescreeningId: dto.talentumPrescreeningId, workerId: dto.workerId, jobPostingId: dto.jobPostingId },
        created: false,
        previousJobPostingId: 'jp-title', // o 1º evento gravou a vaga do título
      }));

      await useCase.execute(buildPayload({ statusLabel: 'QUALIFIED' }));

      expect(mockPrescreeningRepo.upsertPrescreening).toHaveBeenCalledWith(
        expect.objectContaining({ jobPostingId: 'jp-owner', jobPostingResolvedById: true }),
        expect.anything(),
      );
      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).toHaveBeenCalledWith(
        expect.objectContaining({ jobPostingId: 'jp-owner' }),
        expect.anything(),
      );
      expect(mockPrescreeningRepo.insertDivergence).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'JOB_POSTING_REPOINTED_TO_OWNER', jobPostingId: 'jp-title', expectedJobPostingId: 'jp-owner' }),
        expect.anything(),
      );
      expect(reportError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ kind: 'JOB_POSTING_REPOINTED_TO_OWNER' }));
    });

    it('vaga resolvida só por título: NÃO é a dona (resolvedById=false); grava BY_TITLE_ONLY só na tabela', async () => {
      mockJobPostingLookup.findByTalentumPrescreeningId.mockResolvedValue(null);

      await useCase.execute(buildPayload({ statusLabel: 'QUALIFIED' }));

      expect(mockPrescreeningRepo.upsertPrescreening).toHaveBeenCalledWith(
        expect.objectContaining({ jobPostingId: 'jp-1', jobPostingResolvedById: false }),
        expect.anything(),
      );
      expect(divergenceKinds()).toEqual(['JOB_POSTING_BY_TITLE_ONLY']);
      // ruído esperado (vaga antiga sem id): só a linha na tabela, SEM reporter
      expect(reportError).not.toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ kind: 'JOB_POSTING_BY_TITLE_ONLY' }));
    });

    it('vaga null: grava JOB_POSTING_NULL e chama o reporter; o card continua gravado', async () => {
      mockJobPostingLookup.findByTalentumPrescreeningId.mockResolvedValue(null);
      mockJobPostingLookup.findByTitleILike.mockResolvedValue(null);

      await useCase.execute(buildPayload());

      expect(divergenceKinds()).toEqual(['JOB_POSTING_NULL']);
      expect(reportError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ kind: 'JOB_POSTING_NULL' }));
      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).not.toHaveBeenCalled();
    });

    it('worker null: grava WORKER_NULL na MESMA transação do card, chama o reporter e não vaza PII', async () => {
      mockWorkerLookup.findByEmailNormalized.mockResolvedValue({ getValue: () => null });
      mockPool.query.mockImplementation((sql: string) => {
        if (sql.includes('INSERT INTO workers')) return Promise.reject(new Error('falha qualquer'));
        return Promise.resolve({ rows: [] });
      });
      jest.spyOn(console, 'error').mockImplementation(() => undefined);

      await useCase.execute(buildPayload({ email: 'segredo@pessoa.com', phoneNumber: '+5491100001111' }));

      expect(divergenceKinds()).toContain('WORKER_NULL');
      const order = mockPoolClient.query.mock.calls.map((c: any[]) => c[0]);
      expect(order.indexOf('BEGIN')).toBeLessThan(order.indexOf('SAVEPOINT talentum_divergence'));
      expect(order.indexOf('SAVEPOINT talentum_divergence')).toBeLessThan(order.indexOf('COMMIT'));
      const [, ctx] = (reportError as jest.Mock).mock.calls.find((c) => (c[1] as any)?.kind === 'WORKER_NULL')!;
      expect(JSON.stringify(ctx)).not.toMatch(/segredo|5491100001111/);
    });

    it('cada tipo que alarma tem Error com nome e stack PRÓPRIOS (grupos distintos no Error Reporting)', async () => {
      mockJobPostingLookup.findByTalentumPrescreeningId.mockResolvedValue(null);
      mockJobPostingLookup.findByTitleILike.mockResolvedValue(null);
      mockWorkerLookup.findByEmailNormalized.mockResolvedValue({ getValue: () => null });
      mockPool.query.mockImplementation((sql: string) =>
        sql.includes('INSERT INTO workers') ? Promise.reject(new Error('boom')) : Promise.resolve({ rows: [] }));
      jest.spyOn(console, 'error').mockImplementation(() => undefined);

      await useCase.execute(buildPayload());

      const errs = (reportError as jest.Mock).mock.calls.map((c) => c[0] as Error);
      expect(errs.map((e) => e.name).sort()).toEqual(['TalentumDivergence_JOB_POSTING_NULL', 'TalentumDivergence_WORKER_NULL']);
      expect(new Set(errs.map((e) => e.stack)).size).toBe(2);
      expect(new Set(errs.map((e) => e.message)).size).toBe(2);
    });

    it('e-mail ambíguo e NEM telefone NEM CUIL acham ninguém: NUNCA chama o auto-create (não duplica nem escolhe)', async () => {
      mockWorkerLookup.findByEmailNormalized.mockResolvedValue({ getValue: () => null, ambiguousCount: 2 });
      mockWorkerLookup.findByPhoneCandidates.mockResolvedValue({ getValue: () => null });
      mockWorkerLookup.findByCuit.mockResolvedValue({ getValue: () => null });

      const result = await useCase.execute(buildPayload());

      expect(result.workerId).toBeNull();
      const inseriu = mockPool.query.mock.calls.some((c: unknown[]) => String(c[0]).includes('INSERT INTO workers'));
      expect(inseriu).toBe(false);
      expect(divergenceKinds()).toEqual(expect.arrayContaining(['WORKER_EMAIL_AMBIGUOUS', 'WORKER_NULL']));
    });

    it('auto-create que colide com >1 worker vivo: ambíguo, não escolhe (e o SELECT filtra vivo e ordena)', async () => {
      mockWorkerLookup.findByPhoneCandidates.mockResolvedValue({ getValue: () => null });
      mockWorkerLookup.findByEmailNormalized.mockResolvedValue({ getValue: () => null });
      let selectSql = '';
      mockPool.query.mockImplementation((sql: string) => {
        if (sql.includes('INSERT INTO workers')) return Promise.reject(Object.assign(new Error('dup'), { code: '23505' }));
        if (/FROM workers\s+WHERE \(auth_uid/.test(sql)) { selectSql = sql; return Promise.resolve({ rows: [{ id: 'w-a' }, { id: 'w-b' }] }); }
        return Promise.resolve({ rows: [] });
      });

      const result = await useCase.execute(buildPayload());

      expect(result.workerId).toBeNull();
      // o FUNDIDO entra na busca (índice único de e-mail/auth_uid o enxerga); só deletado fica fora
      expect(selectSql).not.toMatch(/merged_into_id/);
      expect(selectSql).toMatch(/deleted_at IS NULL/);
      expect(selectSql).toMatch(/ORDER BY created_at, id/);
    });

    it('e-mail ambíguo (>1 worker vivo): NÃO escolhe um; cai no telefone e registra WORKER_EMAIL_AMBIGUOUS', async () => {
      mockWorkerLookup.findByEmailNormalized.mockResolvedValue({ getValue: () => null, ambiguousCount: 2 });
      mockWorkerLookup.findByPhoneCandidates.mockResolvedValue({ getValue: () => ({ id: 'w-fone' }) });

      const result = await useCase.execute(buildPayload());

      expect(result.workerId).toBe('w-fone');
      expect(divergenceKinds()).toContain('WORKER_EMAIL_AMBIGUOUS');
      expect(reportError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ kind: 'WORKER_EMAIL_AMBIGUOUS' }));
    });
  });

  describe('cadastro FUNDIDO (regressão 04/11: busca filtrava merged_into_id e o toCanonical nunca recebia o id fundido)', () => {
    // Banco fake: reproduz os filtros REAIS do repositório (includeMerged liga o fundido; deletado nunca entra)
    // e a cadeia de merge do resolveCanonicalWorkerId. Sintético: nenhum e-mail/telefone real.
    const divergenceKinds = () =>
      mockPrescreeningRepo.insertDivergence.mock.calls.map((c: any[]) => c[0].kind);
    interface FakeWorker { id: string; email: string; phone: string; mergedIntoId?: string | null; deletedAt?: Date | null }
    const EMAIL_FUNDIDO = 'pessoa.sintetica@exemplo.invalid';
    const FONE_FUNDIDO = '5491155550001';
    const FONE_FUNDIDO_SEM_9 = '541155550001';

    function installFakeDb(db: FakeWorker[]) {
      const byId = (id: unknown) => db.find((w) => w.id === id);
      const norm = (e: string) => e.trim().toLowerCase();
      mockWorkerLookup.findByEmailNormalized.mockImplementation(async (email: string, opts?: { includeMerged?: boolean }) => {
        const hits = db.filter((w) => norm(w.email) === norm(email) && (opts?.includeMerged || !w.mergedIntoId) && !w.deletedAt);
        return {
          isSuccess: true, ambiguousCount: hits.length, ids: hits.map((h) => h.id),
          getValue: () => (hits.length === 1 ? { id: hits[0].id } : null),
        } as never;
      });
      mockWorkerLookup.findByPhoneCandidates.mockImplementation(async (candidates: string[], opts?: { includeMerged?: boolean }) => {
        const hits = db.filter((w) => candidates.includes(w.phone) && (opts?.includeMerged || !w.mergedIntoId) && !w.deletedAt);
        return { getValue: () => (hits[0] ? { id: hits[0].id } : null), ids: hits.map((h) => h.id) } as never;
      });
      mockWorkerLookup.findByCuit.mockResolvedValue({ getValue: () => null });
      mockPool.query.mockImplementation((sql: string, params?: unknown[]) => {
        if (sql.includes('WITH RECURSIVE chain')) {
          let cur = byId(params?.[0]);
          if (!cur) return Promise.resolve({ rows: [] });
          let depth = 0;
          while (cur.mergedIntoId && depth < 10) { cur = byId(cur.mergedIntoId) ?? { ...cur, mergedIntoId: null }; depth++; }
          return Promise.resolve({ rows: [{ id: cur.id, depth, merged_into_id: cur.mergedIntoId ?? null }] });
        }
        if (sql.includes('AS alive')) {
          const w = byId(params?.[0]);
          return Promise.resolve({ rows: w && !w.deletedAt ? [{ alive: 1 }] : [] });
        }
        if (sql.includes('INSERT INTO workers')) return Promise.reject(Object.assign(new Error('dup'), { code: '23505' }));
        if (/FROM workers\s+WHERE \(auth_uid/.test(sql)) {
          const email = params?.[1] as string;
          return Promise.resolve({ rows: db.filter((w) => norm(w.email) === norm(email) && !w.deletedAt && !(sql.includes('merged_into_id IS NULL') && w.mergedIntoId)).map((w) => ({ id: w.id })) });
        }
        return Promise.resolve({ rows: [] });
      });
    }
    const SOBREVIVENTE: FakeWorker = { id: 'w-sobrevivente', email: 'outro.email@exemplo.invalid', phone: '5491100009999' };
    const run = (over: { email?: string; phoneNumber?: string } = {}) =>
      useCase.execute(buildPayload({ status: 'INITIATED', email: EMAIL_FUNDIDO, phoneNumber: FONE_FUNDIDO_SEM_9, ...over }));

    it('(a) e-mail existe só no fundido → resolve o SOBREVIVENTE (outro e-mail, outro telefone)', async () => {
      installFakeDb([
        { id: 'w-fundido', email: EMAIL_FUNDIDO, phone: '5491100000000', mergedIntoId: 'w-sobrevivente' },
        SOBREVIVENTE,
      ]);

      const result = await run({ phoneNumber: '+5491100008888' });

      expect(result.workerId).toBe('w-sobrevivente');
      expect(mockWorkerLookup.findByEmailNormalized).toHaveBeenCalledWith(EMAIL_FUNDIDO, { includeMerged: true });
      expect(mockPool.query.mock.calls.some(([sql]: [string]) => sql.includes('INSERT INTO workers'))).toBe(false);
    });

    it('(b) telefone existe só no fundido → resolve o SOBREVIVENTE', async () => {
      installFakeDb([
        { id: 'w-fundido', email: 'nao.casa@exemplo.invalid', phone: FONE_FUNDIDO, mergedIntoId: 'w-sobrevivente' },
        SOBREVIVENTE,
      ]);

      const result = await run();

      expect(result.workerId).toBe('w-sobrevivente');
      expect(mockWorkerLookup.findByPhoneCandidates.mock.calls[0][1]).toEqual({ includeMerged: true });
    });

    it('(c) cadeia de 2 fusões A→B→C resolve para C', async () => {
      installFakeDb([
        { id: 'w-A', email: EMAIL_FUNDIDO, phone: '5491100000000', mergedIntoId: 'w-B' },
        { id: 'w-B', email: 'b@exemplo.invalid', phone: '5491100000001', mergedIntoId: 'w-C' },
        { id: 'w-C', email: 'c@exemplo.invalid', phone: '5491100000002' },
      ]);

      const result = await run({ phoneNumber: '+5491100008888' });

      expect(result.workerId).toBe('w-C');
    });

    it('(d) dois fundidos distintos que apontam para o MESMO sobrevivente NÃO são ambíguos (e-mail)', async () => {
      installFakeDb([
        { id: 'w-f1', email: EMAIL_FUNDIDO, phone: '5491100000000', mergedIntoId: 'w-sobrevivente' },
        { id: 'w-f2', email: ` ${EMAIL_FUNDIDO.toUpperCase()} `, phone: '5491100000001', mergedIntoId: 'w-sobrevivente' },
        SOBREVIVENTE,
      ]);

      const result = await run({ phoneNumber: '+5491100008888' });

      expect(result.workerId).toBe('w-sobrevivente');
      expect(divergenceKinds()).not.toContain('WORKER_EMAIL_AMBIGUOUS');
    });

    it('(d2) dois sobreviventes DISTINTOS continuam ambíguos: registra WORKER_EMAIL_AMBIGUOUS e não escolhe pelo e-mail', async () => {
      installFakeDb([
        { id: 'w-f1', email: EMAIL_FUNDIDO, phone: '5491100000000', mergedIntoId: 'w-viva-1' },
        { id: 'w-f2', email: EMAIL_FUNDIDO, phone: '5491100000001', mergedIntoId: 'w-viva-2' },
        { id: 'w-viva-1', email: 'v1@exemplo.invalid', phone: '5491100000010' },
        { id: 'w-viva-2', email: 'v2@exemplo.invalid', phone: '5491100000011' },
      ]);

      const result = await run({ phoneNumber: '+5491100008888' });

      expect(result.workerId).toBeNull();
      expect(divergenceKinds()).toContain('WORKER_EMAIL_AMBIGUOUS');
    });

    it('(g) telefone com 2 sobreviventes vivos DISTINTOS: NÃO auto-cria, grava divergência (como o e-mail ambíguo)', async () => {
      installFakeDb([
        { id: 'w-f1', email: 'a@exemplo.invalid', phone: FONE_FUNDIDO, mergedIntoId: 'w-viva-1' },
        { id: 'w-f2', email: 'b@exemplo.invalid', phone: '5491155550001', mergedIntoId: 'w-viva-2' },
        { id: 'w-viva-1', email: 'v1@exemplo.invalid', phone: '5491100000010' },
        { id: 'w-viva-2', email: 'v2@exemplo.invalid', phone: '5491100000011' },
      ]);
      mockWorkerLookup.findByCuit.mockClear();

      const result = await run({ email: 'ninguem@exemplo.invalid' });

      expect(result.workerId).toBeNull();
      expect(mockPool.query.mock.calls.some(([sql]: [string]) => sql.includes('INSERT INTO workers'))).toBe(false);
      expect(divergenceKinds()).toEqual(expect.arrayContaining(['WORKER_EMAIL_AMBIGUOUS', 'WORKER_NULL']));
    });

    it('(e) cadastro DELETADO continua não sendo achado (nem direto, nem fundido)', async () => {
      installFakeDb([
        { id: 'w-deletado', email: EMAIL_FUNDIDO, phone: FONE_FUNDIDO, deletedAt: new Date() },
        { id: 'w-fundido-deletado', email: EMAIL_FUNDIDO, phone: FONE_FUNDIDO, mergedIntoId: 'w-sobrevivente', deletedAt: new Date() },
        SOBREVIVENTE,
      ]);

      const result = await run();

      expect(result.workerId).toBeNull();
    });

    it('(e2) fundido cujo SOBREVIVENTE foi deletado não resolve (mantém o comportamento de não achar)', async () => {
      installFakeDb([
        { id: 'w-fundido', email: EMAIL_FUNDIDO, phone: '5491100000000', mergedIntoId: 'w-sobrevivente' },
        { ...SOBREVIVENTE, deletedAt: new Date() },
      ]);

      const result = await run({ phoneNumber: '+5491100008888' });

      expect(result.workerId).toBeNull();
    });

    it('(f) fallback de colisão do auto-create também acha o fundido e canonicaliza', async () => {
      // O lookup do resolve não acha (corrida: o fundido aparece entre o lookup e o INSERT); o INSERT colide e o
      // SELECT do fallback (agora sem filtro de merged) devolve o fundido.
      installFakeDb([
        { id: 'w-fundido', email: EMAIL_FUNDIDO, phone: '5491100000000', mergedIntoId: 'w-sobrevivente' },
        SOBREVIVENTE,
      ]);
      mockWorkerLookup.findByEmailNormalized.mockResolvedValueOnce({ getValue: () => null, ids: [] } as never);
      mockWorkerLookup.findByPhoneCandidates.mockResolvedValueOnce({ getValue: () => null, ids: [] } as never);

      const result = await run({ phoneNumber: '+5491100008888' });

      expect(result.workerId).toBe('w-sobrevivente');
    });
  });

  describe('trava de ordem do status (spec 095 §3.1): log quando o upsert segura a regressão', () => {
    const mockStoredStatus = (stored: string) =>
      mockPrescreeningRepo.upsertPrescreening.mockResolvedValueOnce({
        prescreening: { id: 'ps-1', talentumPrescreeningId: 'tp-1', workerId: 'w-1', jobPostingId: 'jp-1', status: stored },
        created: false,
      });

    it('status gravado ≠ effectiveStatus → loga talentum_status_regression_blocked só com ids e os dois enums', async () => {
      const info = jest.spyOn(logger, 'info').mockImplementation(() => undefined as any);
      mockStoredStatus('QUALIFIED');

      await useCase.execute(buildPayload({ status: 'COMPLETED', prescreeningId: 'tp-1', profileId: 'prof-1' }));

      const calls = info.mock.calls.filter((c) => c[1] === 'talentum_status_regression_blocked');
      expect(calls).toHaveLength(1);
      expect(calls[0][0]).toEqual({
        talentumPrescreeningId: 'tp-1',
        talentumProfileId: 'prof-1',
        kept: 'QUALIFIED',
        incoming: 'COMPLETED',
      });
      expect(Object.keys(calls[0][0] as object).sort()).toEqual(['incoming', 'kept', 'talentumPrescreeningId', 'talentumProfileId']);
      info.mockRestore();
    });

    it('status gravado = effectiveStatus → não loga', async () => {
      const info = jest.spyOn(logger, 'info').mockImplementation(() => undefined as any);
      mockStoredStatus('COMPLETED');

      await useCase.execute(buildPayload({ status: 'COMPLETED' }));

      expect(info.mock.calls.filter((c) => c[1] === 'talentum_status_regression_blocked')).toHaveLength(0);
      info.mockRestore();
    });
  });

  // ─── Mudança manual do Talentum = decisão humana (T-095-33, spec 095 §3.4) ───

  describe('mudança manual do Talentum', () => {
    let notifier: { notify: jest.Mock };
    let manualUseCase: ProcessTalentumPrescreening;

    /** Responde as leituras do pool: status gravado do espelho e a última linha da trilha do WJA. */
    function mockReads(stored: string | null, lastChangedBy: string | 'sem-trilha') {
      const orig = mockPool.query.getMockImplementation()!;
      mockPool.query.mockImplementation((sql: string, params?: unknown[]) => {
        if (sql.includes('FROM talentum_prescreenings WHERE')) return Promise.resolve({ rows: stored ? [{ status: stored }] : [] });
        if (sql.includes('worker_job_application_stage_history')) {
          return Promise.resolve({ rows: lastChangedBy === 'sem-trilha' ? [] : [{ changed_by: lastChangedBy }] });
        }
        return orig(sql, params);
      });
    }
    const stamped = () => mockPoolClient.query.mock.calls.filter((c: any[]) => /set_config\('app.current_uid'/.test(c[0]));
    const wjaUpserts = () => mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mock.calls.length;

    beforeEach(() => {
      notifier = { notify: jest.fn().mockResolvedValue(undefined) };
      manualUseCase = new ProcessTalentumPrescreening(mockPrescreeningRepo, mockWorkerLookup, mockJobPostingLookup, mockPool, mockPubsub, notifier);
    });

    const manualPayload = () => {
      const p = buildPayload({ statusLabel: 'QUALIFIED' });
      (p.data.response as any).source = 'MANUAL';
      return p;
    };

    it('manual: a transação do funil carimba o ator talentum:manual (vira changed_by na trilha)', async () => {
      mockReads(null, 'sem-trilha');
      await manualUseCase.execute(manualPayload());
      expect(stamped()).toHaveLength(1);
      expect(stamped()[0][1]).toEqual(['talentum:manual']);
      expect(wjaUpserts()).toBe(1);
    });

    it('automático: nenhum ator carimbado (changed_by segue vazio)', async () => {
      mockReads('COMPLETED', 'sem-trilha');
      await manualUseCase.execute(buildPayload({ statusLabel: 'QUALIFIED' }));
      expect(stamped()).toHaveLength(0);
      expect(wjaUpserts()).toBe(1);
    });

    it('sem marcador: ANALYZED com veredito ≠ gravado (QUALIFIED → NOT_QUALIFIED) é tratado como manual', async () => {
      mockReads('QUALIFIED', 'sem-trilha');
      await manualUseCase.execute(buildPayload({ statusLabel: 'NOT_QUALIFIED' }));
      expect(stamped()[0][1]).toEqual(['talentum:manual']);
    });

    it('manual com a última linha de uid NOSSO: só o espelho muda (sem WJA, sem encuadre) + aviso CONFLITO_HUMANO', async () => {
      mockReads('COMPLETED', 'staff:uid-1');
      await manualUseCase.execute(manualPayload());
      expect(mockPrescreeningRepo.upsertPrescreening).toHaveBeenCalledTimes(1); // o espelho
      expect(wjaUpserts()).toBe(0);
      expect(mockPool.query.mock.calls.some((c: any[]) => String(c[0]).includes('INSERT INTO encuadres'))).toBe(false);
      expect(notifier.notify).toHaveBeenCalledWith(mockPoolClient, { workerId: 'w-1', jobPostingId: 'jp-1', talentumPrescreeningId: 'tp-1' });
      const tx = mockPoolClient.query.mock.calls.map((c: any[]) => c[0]);
      expect(tx.indexOf('COMMIT')).toBeGreaterThan(-1);
    });

    it('evento AUTOMÁTICO tardio (COMPLETED) depois de decisão talentum:manual: só o espelho, WJA intacto', async () => {
      mockReads('QUALIFIED', 'talentum:manual');
      await manualUseCase.execute(buildPayload({ status: 'COMPLETED' }));
      expect(wjaUpserts()).toBe(0);
      expect(notifier.notify).not.toHaveBeenCalled();
    });

    it('evento AUTOMÁTICO (veredito igual ao gravado) com a última linha talentum:manual: só o espelho', async () => {
      mockReads('QUALIFIED', 'talentum:manual');
      await manualUseCase.execute(buildPayload({ statusLabel: 'QUALIFIED' }));
      expect(mockPrescreeningRepo.upsertPrescreening).toHaveBeenCalledTimes(1);
      expect(wjaUpserts()).toBe(0);
      expect(notifier.notify).not.toHaveBeenCalled();
      expect(mockPool.query.mock.calls.some((c: any[]) => String(c[0]).includes('INSERT INTO encuadres'))).toBe(false);
    });

    // STATUS_CHANGED: mudança manual de status no painel do Talentum; o status novo vem em statusLabel.
    const statusChanged = (statusLabel: string) => {
      const p = buildPayload();
      (p as any).subtype = 'STATUS_CHANGED';
      (p.data.response as any).statusLabel = statusLabel;
      return p;
    };
    const insertedEncuadre = () => mockPool.query.mock.calls.some((c: any[]) => String(c[0]).includes('INSERT INTO encuadres'));

    it('STATUS_CHANGED/QUALIFIED: manual por definição (ator talentum:manual), etapa QUALIFIED e espelho QUALIFIED', async () => {
      mockReads('NOT_QUALIFIED', 'sem-trilha');
      await manualUseCase.execute(statusChanged('QUALIFIED'));
      expect(stamped()[0][1]).toEqual(['talentum:manual']);
      expect(wjaUpserts()).toBe(1);
      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mock.calls[0][0]).toMatchObject({ applicationFunnelStage: 'QUALIFIED' });
      expect(mockPrescreeningRepo.upsertPrescreening.mock.calls[0][0]).toMatchObject({ status: 'QUALIFIED' });
    });

    it('STATUS_CHANGED/COMPLETED_NO_ANALYSIS: não lança, não mexe em WJA/encuadre e não grava rótulo fora do CHECK no espelho', async () => {
      mockReads('QUALIFIED', 'talentum:manual');
      await expect(manualUseCase.execute(statusChanged('COMPLETED_NO_ANALYSIS'))).resolves.toBeDefined();
      expect(wjaUpserts()).toBe(0);
      expect(insertedEncuadre()).toBe(false);
      expect(mockPrescreeningRepo.upsertPrescreening.mock.calls[0][0]).toMatchObject({ status: 'INITIATED' });
    });

    it('ANALYZED com label desconhecido ("Entrevista"): não lança, espelho e etapa do funil intactos', async () => {
      mockReads('QUALIFIED', 'talentum:manual');
      const p = buildPayload();
      (p.data.response as any).statusLabel = 'Entrevista';
      const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined as any);
      await expect(manualUseCase.execute(p)).resolves.toBeDefined();
      expect(warn).toHaveBeenCalledWith(expect.objectContaining({ subtype: 'ANALYZED', statusLabel: 'Entrevista' }), 'talentum_label_sem_mapeamento');
      warn.mockRestore();
      expect(wjaUpserts()).toBe(0);
      expect(insertedEncuadre()).toBe(false);
      expect(mockPrescreeningRepo.upsertPrescreening.mock.calls[0][0]).toMatchObject({ status: 'INITIATED' });
    });

    it('STATUS_CHANGED/QUALIFIED com a última linha de uid NOSSO (rejeição humana): só o espelho muda', async () => {
      mockReads('NOT_QUALIFIED', 'staff:uid-1');
      await manualUseCase.execute(statusChanged('QUALIFIED'));
      expect(wjaUpserts()).toBe(0);
      expect(insertedEncuadre()).toBe(false);
      expect(notifier.notify).toHaveBeenCalledTimes(1);
    });
  });

  // ─── Expiração (T-095-34, D626, spec 095 §3.4) ───

  describe('expiração do Talentum', () => {
    const expiredPayload = (form: 'subtype' | 'statusLabel') => {
      const p = buildPayload({ status: form === 'subtype' ? ('EXPIRED' as any) : 'ANALYZED', statusLabel: form === 'statusLabel' ? ('EXPIRED' as any) : undefined });
      if (form === 'subtype') (p.data.response as any).statusLabel = undefined;
      return p;
    };
    const sqlsOf = (): string[] => mockPoolClient.query.mock.calls.map((c: any[]) => String(c[0]));

    it.each(['subtype', 'statusLabel'] as const)('forma %s=EXPIRED: espelho EXPIRED, WJA REJECTED, motivo TALENTUM_EXPIRED na trilha e evento auto_expired', async (form) => {
      mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mockResolvedValue({ previousStage: 'INVITED' });

      await useCase.execute(expiredPayload(form));

      expect(mockPrescreeningRepo.upsertPrescreening.mock.calls[0][0].status).toBe('EXPIRED');
      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mock.calls[0][0].applicationFunnelStage).toBe('REJECTED');
      // P4: o gatilho lê `app.move_reason`; o set_config vem ANTES do upsert do WJA, na mesma transação
      const reasonCall = mockPoolClient.query.mock.calls.findIndex((c: any[]) => /set_config\('app.move_reason'/.test(c[0]));
      expect(reasonCall).toBeGreaterThan(-1);
      expect(mockPoolClient.query.mock.calls[reasonCall][1]).toEqual(['TALENTUM_EXPIRED']);
      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mock.invocationCallOrder[0])
        .toBeGreaterThan(mockPoolClient.query.mock.invocationCallOrder[reasonCall]);
      expect(sqlsOf().some((q) => q.includes("rejection_reason_category = 'TALENTUM_EXPIRED'"))).toBe(true);
      const ev = mockPoolClient.query.mock.calls.find((c: any[]) => String(c[0]).includes("'funnel_stage.rejected'"));
      expect(JSON.parse(ev[1][0]).source).toBe('auto_expired');
    });

    it('sem expiração, o motivo NÃO é carimbado (NQ e demais seguem como antes)', async () => {
      await useCase.execute(buildPayload({ statusLabel: 'NOT_QUALIFIED' }));
      expect(sqlsOf().some((q) => /set_config\('app.move_reason'/.test(q))).toBe(false);
    });

    it('EXPIRED atrasado depois de veredito (o upsert devolve QUALIFIED): WJA e encuadre NÃO são tocados', async () => {
      mockPrescreeningRepo.upsertPrescreening.mockResolvedValueOnce({
        prescreening: { id: 'ps-1', talentumPrescreeningId: 'tp-1', workerId: 'w-1', jobPostingId: 'jp-1', status: 'QUALIFIED' },
        created: false,
      });

      await useCase.execute(expiredPayload('subtype'));

      expect(mockPrescreeningRepo.upsertPrescreening.mock.calls[0][0].status).toBe('EXPIRED');
      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).not.toHaveBeenCalled();
      expect(sqlsOf().some((q) => q.includes("'TALENTUM_EXPIRED'") && q.includes('UPDATE encuadres'))).toBe(false);
      expect(sqlsOf().some((q) => q.includes("'funnel_stage.rejected'"))).toBe(false);
    });

    it('expiração sobre etapa acima de QUALIFIED (SELECTED): o espelho vira EXPIRED, mas encuadre e evento não mudam', async () => {
      mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mockResolvedValue({ previousStage: 'SELECTED' });
      mockPoolClient.query.mockImplementation((sql: string) => {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return Promise.resolve();
        if (sql.includes('funnel_stage_precedence')) return Promise.resolve({ rows: [{ above: true }] });
        return Promise.resolve({ rows: [] });
      });

      await useCase.execute(expiredPayload('subtype'));

      expect(mockPrescreeningRepo.upsertPrescreening.mock.calls[0][0].status).toBe('EXPIRED');
      expect(sqlsOf().some((q) => q.includes("'TALENTUM_EXPIRED'") && q.includes('UPDATE encuadres'))).toBe(false);
      expect(sqlsOf().some((q) => q.includes("'funnel_stage.rejected'"))).toBe(false);
    });

    it('expiração com a última movimentação HUMANA nossa: só o espelho muda (WJA intacto)', async () => {
      const orig = mockPool.query.getMockImplementation()!;
      mockPool.query.mockImplementation((sql: string, params?: unknown[]) =>
        sql.includes('worker_job_application_stage_history') ? Promise.resolve({ rows: [{ changed_by: 'staff:uid-1' }] }) : orig(sql, params));

      await useCase.execute(expiredPayload('subtype'));

      expect(mockPrescreeningRepo.upsertPrescreening.mock.calls[0][0].status).toBe('EXPIRED');
      expect(mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum).not.toHaveBeenCalled();
    });
  });

  // ─── Resultado no card (spec 111): o processador devolve o que fez NO CARD; `qualified` sai da etapa FINAL ───

  describe('card outcome (spec 111)', () => {
    const upsertReturns = (previousStage: string | null, currentStage: string) =>
      mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mockResolvedValue({ previousStage, currentStage });
    const qualifiedInserts = () =>
      mockPoolClient.query.mock.calls.filter((c: any[]) => String(c[0]).includes('funnel_stage.qualified'));
    const wjaUpserts = () => mockPrescreeningRepo.upsertWorkerJobApplicationFromTalentum.mock.calls.length;
    const insertedEncuadre = () => mockPool.query.mock.calls.some((c: any[]) => String(c[0]).includes('INSERT INTO encuadres'));

    /** Responde as leituras do pool: status gravado do espelho e a última linha da trilha do WJA. */
    function mockReads(stored: string | null, lastChangedBy: string) {
      const orig = mockPool.query.getMockImplementation()!;
      mockPool.query.mockImplementation((sql: string, params?: unknown[]) => {
        if (sql.includes('FROM talentum_prescreenings WHERE')) return Promise.resolve({ rows: stored ? [{ status: stored }] : [] });
        if (sql.includes('worker_job_application_stage_history')) return Promise.resolve({ rows: [{ changed_by: lastChangedBy }] });
        return orig(sql, params);
      });
    }
    const manualPayload = () => {
      const p = buildPayload({ statusLabel: 'QUALIFIED' });
      (p.data.response as any).source = 'MANUAL';
      return p;
    };
    const expiredPayload = () => {
      const p = buildPayload({ status: 'EXPIRED' as any });
      (p.data.response as any).statusLabel = undefined;
      return p;
    };

    it('card REJECTED (sem prova de rejeição automática) + QUALIFIED: a precedência mantém → CARD_KEPT_HIGHER_STAGE e 0 qualified', async () => {
      upsertReturns('REJECTED', 'REJECTED');

      const result = await useCase.execute(buildPayload({ statusLabel: 'QUALIFIED' }));

      expect(result.cardOutcome).toBe('CARD_KEPT_HIGHER_STAGE');
      expect(qualifiedInserts()).toHaveLength(0);
      expect(mockPubsub.publish).not.toHaveBeenCalled();
    });

    it('COMPLETED + QUALIFIED: o card sobe → CARD_MOVED e 1 qualified', async () => {
      upsertReturns('COMPLETED', 'QUALIFIED');

      const result = await useCase.execute(buildPayload({ statusLabel: 'QUALIFIED' }));

      expect(result.cardOutcome).toBe('CARD_MOVED');
      expect(qualifiedInserts()).toHaveLength(1);
    });

    it('card novo (sem etapa anterior) → CARD_MOVED', async () => {
      const result = await useCase.execute(buildPayload({ statusLabel: 'QUALIFIED' }));
      expect(result.cardOutcome).toBe('CARD_MOVED');
    });

    it('card já na etapa pedida → CARD_SAME_STAGE e 0 qualified', async () => {
      upsertReturns('QUALIFIED', 'QUALIFIED');

      const result = await useCase.execute(buildPayload({ statusLabel: 'QUALIFIED' }));

      expect(result.cardOutcome).toBe('CARD_SAME_STAGE');
      expect(qualifiedInserts()).toHaveLength(0);
    });

    it('reversão de rejeição automática que move o card → CARD_MOVED e 1 qualified (etapa final = a pedida)', async () => {
      upsertReturns('REJECTED', 'REJECTED');
      mockPoolClient.query.mockImplementation((sql: string) => {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return Promise.resolve();
        if (sql.includes('worker_job_application_stage_history')) return Promise.resolve({ rows: [{ new_value: 'REJECTED', changed_by: null }] });
        if (sql.includes("'auto_not_qualified'")) return Promise.resolve({ rows: [{ x: 1 }] });
        if (sql.includes('INSERT INTO domain_events')) return Promise.resolve({ rows: [{ id: 'evt-1' }] });
        return Promise.resolve({ rows: [] });
      });

      const result = await useCase.execute(buildPayload({ statusLabel: 'QUALIFIED' }));

      expect(result.cardOutcome).toBe('CARD_MOVED');
      expect(qualifiedInserts()).toHaveLength(1);
    });

    it('SKIPPED_NO_WORKER_OR_JOB: espelho gravado sem vaga → card intacto', async () => {
      mockPrescreeningRepo.upsertPrescreening.mockResolvedValueOnce({
        prescreening: { id: 'ps-1', talentumPrescreeningId: 'tp-1', workerId: 'w-1', jobPostingId: null },
        created: true,
      });

      const result = await useCase.execute(buildPayload({ statusLabel: 'QUALIFIED' }));

      expect(result.cardOutcome).toBe('SKIPPED_NO_WORKER_OR_JOB');
      expect(wjaUpserts()).toBe(0);
    });

    it('SKIPPED_UNMAPPED_LABEL: ANALYZED com rótulo fora do mapa', async () => {
      const p = buildPayload();
      (p.data.response as any).statusLabel = 'Entrevista';
      const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined as any);

      const result = await useCase.execute(p);

      warn.mockRestore();
      expect(result.cardOutcome).toBe('SKIPPED_UNMAPPED_LABEL');
      expect(wjaUpserts()).toBe(0);
    });

    it('SKIPPED_LATE_EXPIRED: EXPIRED atrasado, o espelho manteve o veredito', async () => {
      mockPrescreeningRepo.upsertPrescreening.mockResolvedValueOnce({
        prescreening: { id: 'ps-1', talentumPrescreeningId: 'tp-1', workerId: 'w-1', jobPostingId: 'jp-1', status: 'QUALIFIED' },
        created: false,
      });

      const result = await useCase.execute(expiredPayload());

      expect(result.cardOutcome).toBe('SKIPPED_LATE_EXPIRED');
      expect(wjaUpserts()).toBe(0);
    });

    it('SKIPPED_HUMAN_CONFLICT: mudança manual do Talentum × última movimentação humana nossa', async () => {
      mockReads('COMPLETED', 'staff:uid-1');
      const notifier = { notify: jest.fn().mockResolvedValue(undefined) };
      const uc = new ProcessTalentumPrescreening(mockPrescreeningRepo, mockWorkerLookup, mockJobPostingLookup, mockPool, mockPubsub, notifier);

      const result = await uc.execute(manualPayload());

      expect(result.cardOutcome).toBe('SKIPPED_HUMAN_CONFLICT');
      expect(wjaUpserts()).toBe(0);
    });

    it('SKIPPED_AFTER_MANUAL: evento automático depois de decisão talentum:manual', async () => {
      mockReads('QUALIFIED', 'talentum:manual');

      const result = await useCase.execute(buildPayload({ status: 'COMPLETED' }));

      expect(result.cardOutcome).toBe('SKIPPED_AFTER_MANUAL');
      expect(wjaUpserts()).toBe(0);
    });

    it('SKIPPED_HUMAN_LAST: expiração com a última movimentação humana nossa', async () => {
      mockReads(null, 'staff:uid-1');

      const result = await useCase.execute(expiredPayload());

      expect(result.cardOutcome).toBe('SKIPPED_HUMAN_LAST');
      expect(wjaUpserts()).toBe(0);
    });

    it('SKIPPED_NO_VERDICT: ANALYZED ainda PENDING → só o encuadre, sem upsert do card', async () => {
      const result = await useCase.execute(buildPayload({ statusLabel: 'PENDING' }));

      expect(result.cardOutcome).toBe('SKIPPED_NO_VERDICT');
      expect(wjaUpserts()).toBe(0);
      expect(insertedEncuadre()).toBe(true);
    });

    it('SKIPPED_VACANCY_INACTIVE: vaga em DE_BAJA, resposta guardada e fora do Kanban', async () => {
      const base = mockPool.query.getMockImplementation();
      mockPool.query.mockImplementation((sql: string, params?: unknown[]) =>
        sql.includes('SELECT status FROM job_postings') ? Promise.resolve({ rows: [{ status: 'DE_BAJA' }] }) : base!(sql, params));

      const result = await useCase.execute(buildPayload({ statusLabel: 'QUALIFIED' }));

      expect(result.cardOutcome).toBe('SKIPPED_VACANCY_INACTIVE');
      expect(wjaUpserts()).toBe(0);
    });

    it('dryRun: não toca o card → cardOutcome null', async () => {
      const result = await useCase.execute(buildPayload({ statusLabel: 'QUALIFIED' }), { dryRun: true });
      expect(result.cardOutcome).toBeNull();
      expect(wjaUpserts()).toBe(0);
    });
  });
});
