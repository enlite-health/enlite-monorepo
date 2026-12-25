/**
 * BlockedApplicationRepository.test.ts
 *
 * Testes unitários do repositório de escrita de tentativas bloqueadas.
 *
 * Cenários:
 * 1. Upsert (insertion) — reason=registration_incomplete: chama fn_worker_missing_fields + INSERT
 * 2. Upsert — reason=worker_not_found: também chama fn_worker_missing_fields
 * 3. Upsert — reason=worker_disabled: NÃO chama fn_worker_missing_fields, missing_fields_at_attempt=[]
 * 4. Falha no SELECT da função SQL — loga warn mas não re-lança
 * 5. Falha no INSERT — propaga erro
 * 6. missingFields = array retornado pela função SQL é serializado corretamente
 * 7. expandDocumentToken: AT faltando at_certificate → doc_at_certificate
 * 8. expandDocumentToken: CUIDADOR sem DNI → doc_identity_document (sem doc_at_certificate)
 * 9. expandDocumentToken: profession NULL → trata como AT (resume_cv + at_certificate obrigatórios)
 * 10. expandDocumentToken: worker_documents ausente dos missing_fields_at_attempt → sem expansão
 * 11. title_certificate aparece em missingFields sem afetar doc expansion
 */

const mockQuery = jest.fn();

jest.mock('@shared/database/DatabaseConnection', () => ({
  DatabaseConnection: {
    getInstance: jest.fn().mockReturnValue({
      getPool: jest.fn().mockReturnValue({ query: mockQuery }),
    }),
  },
}));

const mockClientQuery = jest.fn();
const mockWithActorContext = jest.fn((_pool: unknown, fn: (c: unknown) => unknown) => fn({ query: mockClientQuery }));
jest.mock('@shared/database/actorContext', () => ({ withActorContext: (...a: [unknown, (c: unknown) => unknown]) => mockWithActorContext(...a) }));
const mockEnqueue = jest.fn().mockResolvedValue('evt-1');
jest.mock('@shared/events/enqueueDomainEvent', () => ({ enqueueDomainEvent: (...a: unknown[]) => mockEnqueue(...a) }));

const mockLoggerChild = jest.fn().mockReturnValue({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
});
const mockLoggerWarn = jest.fn();

jest.mock('@shared/logging', () => ({
  logger: {
    child: mockLoggerChild,
    warn: mockLoggerWarn,
    info: jest.fn(),
    error: jest.fn(),
  },
}));

import { BlockedApplicationRepository } from '../BlockedApplicationRepository';

const WORKER_ID = 'aabbccdd-0000-0000-0000-111111111111';
const JOB_ID    = 'bbccddee-0000-0000-0000-222222222222';

/**
 * Helper: mocks the three DB calls for upsert when worker_documents is in missingFields.
 * 1. fn_worker_missing_fields → returns missingFieldsJson
 * 2. INSERT ... ON CONFLICT
 * 3. SELECT for expandDocumentToken
 */
function mockUpsertWithDocExpand(
  missingFieldsJson: string,
  expandRow: {
    profession: string | null;
    resume_cv_url: string | null;
    identity_document_url: string | null;
    criminal_record_url: string | null;
    at_certificate_url: string | null;
  },
): void {
  mockQuery.mockResolvedValueOnce({ rows: [{ missing: missingFieldsJson }] }); // fn_worker_missing_fields
  mockQuery.mockResolvedValueOnce({ rowCount: 1 });                            // INSERT
  mockQuery.mockResolvedValueOnce({ rows: [expandRow] });                      // expandDocumentToken SELECT
}

/**
 * Helper: mocks upsert when worker_documents is NOT in missingFields (no expand query).
 */
function mockUpsertNoExpand(missingFieldsJson: string): void {
  mockQuery.mockResolvedValueOnce({ rows: [{ missing: missingFieldsJson }] }); // fn_worker_missing_fields
  mockQuery.mockResolvedValueOnce({ rowCount: 1 });                            // INSERT
  // No expand query — worker_documents not in missingFields
}

describe('BlockedApplicationRepository', () => {
  let repo: BlockedApplicationRepository;

  beforeEach(() => {
    jest.clearAllMocks();
    // Dentro da transação o upsert vai pelo client; por padrão ele responde como o pool (e como linha nova).
    mockClientQuery.mockImplementation(async (...q: unknown[]) => ({ rows: [{ inserted: true }], ...((await mockQuery(...q)) ?? {}) }));
    repo = new BlockedApplicationRepository();
  });

  it('chama fn_worker_missing_fields e depois INSERT para reason=registration_incomplete', async () => {
    // No worker_documents token → no expand query
    mockUpsertNoExpand('["first_name","phone"]');

    const result = await repo.upsert({
      workerId: WORKER_ID,
      jobPostingId: JOB_ID,
      reason: 'registration_incomplete',
      acquisitionChannel: 'facebook',
    });

    expect(mockQuery).toHaveBeenCalledTimes(2);

    // Primeira chamada: SELECT fn_worker_missing_fields
    const selectCall = mockQuery.mock.calls[0];
    expect(selectCall[0]).toContain('fn_worker_missing_fields');
    expect(selectCall[1]).toEqual([WORKER_ID]);

    // Segunda chamada: INSERT ... ON CONFLICT
    const insertCall = mockQuery.mock.calls[1];
    expect(insertCall[0]).toContain('INSERT INTO worker_blocked_applications');
    expect(insertCall[0]).toContain('ON CONFLICT (worker_id, job_posting_id)');
    // 🔒 Os nomes com `_at_attempt` são o conserto da CAUSA (migration 332 + CONTRACT):
    // a coluna guarda o INSTANTÂNEO da tentativa, e o nome antigo estava no
    // presente — foi o que fez 135 de 1.271 cards exibirem motivo velho. Voltar ao
    // nome antigo aqui quebra este assert antes de quebrar a tela de alguém.
    expect(insertCall[0]).toContain('blocked_reason_at_attempt');
    expect(insertCall[0]).toContain('missing_fields_at_attempt');
    expect(insertCall[0]).not.toMatch(/[^_]blocked_reason[^_]/);
    expect(insertCall[1][2]).toBe('registration_incomplete');
    expect(insertCall[1][3]).toBe('["first_name","phone"]');
    expect(insertCall[1][4]).toBe('facebook');

    // Retorno: missingFields sem expansão (sem worker_documents)
    expect(result).toEqual(['first_name', 'phone']);
  });

  it('chama fn_worker_missing_fields para reason=worker_not_found', async () => {
    mockUpsertNoExpand('["worker_not_found"]');

    const result = await repo.upsert({
      workerId: WORKER_ID,
      jobPostingId: JOB_ID,
      reason: 'worker_not_found',
      acquisitionChannel: null,
    });

    expect(mockQuery).toHaveBeenCalledTimes(2);
    expect(mockQuery.mock.calls[0][0]).toContain('fn_worker_missing_fields');
    expect(result).toEqual(['worker_not_found']);
  });

  it('NÃO chama fn_worker_missing_fields para reason=worker_disabled — missing_fields_at_attempt=[]', async () => {
    mockQuery.mockResolvedValueOnce({ rowCount: 1 });

    const result = await repo.upsert({
      workerId: WORKER_ID,
      jobPostingId: JOB_ID,
      reason: 'worker_disabled',
      acquisitionChannel: 'instagram',
    });

    expect(mockQuery).toHaveBeenCalledTimes(1);
    const insertCall = mockQuery.mock.calls[0];
    expect(insertCall[0]).toContain('INSERT INTO worker_blocked_applications');
    // missing_fields_at_attempt deve ser array vazio serializado
    expect(insertCall[1][3]).toBe('[]');
    expect(result).toEqual([]);
  });

  it('missing_fields_at_attempt = [] quando fn_worker_missing_fields retorna resultado inesperado', async () => {
    // Retorna undefined (campo ausente)
    mockQuery.mockResolvedValueOnce({ rows: [{}] });
    mockQuery.mockResolvedValueOnce({ rowCount: 1 });

    const result = await repo.upsert({
      workerId: WORKER_ID,
      jobPostingId: JOB_ID,
      reason: 'registration_incomplete',
      acquisitionChannel: null,
    });

    const insertCall = mockQuery.mock.calls[1];
    expect(insertCall[1][3]).toBe('[]');
    expect(result).toEqual([]);
  });

  it('loga warn mas não propaga quando fn_worker_missing_fields retorna JSON inválido', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ missing: 'not-json' }] });
    mockQuery.mockResolvedValueOnce({ rowCount: 1 });

    await expect(
      repo.upsert({
        workerId: WORKER_ID,
        jobPostingId: JOB_ID,
        reason: 'registration_incomplete',
        acquisitionChannel: null,
      }),
    ).resolves.toEqual([]);

    const childLogger = mockLoggerChild.mock.results[0]?.value;
    expect(childLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ msg: expect.stringContaining('failed to parse') }),
    );
  });

  it.each([
    [true, 1],
    [false, 0],
  ])('registration_incomplete: upsert e evento na MESMA transação, pelo helper do dono; linha nova=%s → %i evento(s)', async (inserted, n) => {
    mockQuery.mockResolvedValueOnce({ rows: [{ missing: '["first_name"]' }] }); // fn_worker_missing_fields
    mockClientQuery.mockResolvedValueOnce({ rows: [{ inserted }] });
    await repo.upsert({ workerId: WORKER_ID, jobPostingId: JOB_ID, reason: 'registration_incomplete', acquisitionChannel: null });

    expect(mockWithActorContext).toHaveBeenCalledTimes(1);
    const [sql] = mockClientQuery.mock.calls[0];
    expect(sql).toContain('INSERT INTO worker_blocked_applications');
    expect(sql).toContain('RETURNING (xmax = 0) AS inserted'); // retentativa (UPDATE) não emite de novo
    expect(sql).not.toContain('domain_events'); // a tabela é do módulo notification: só o helper grava
    expect(mockEnqueue).toHaveBeenCalledTimes(n);
    if (n) expect(mockEnqueue).toHaveBeenCalledWith({ query: mockClientQuery }, {
      event: 'application.blocked', payload: { workerId: WORKER_ID, vacancyId: JOB_ID, source: 'portal' },
    });
  });

  it.each(['worker_not_found', 'worker_disabled'] as const)('%s: NÃO emite application.blocked (não há cadastro incompleto a cobrar)', async (reason) => {
    if (reason !== 'worker_disabled') mockQuery.mockResolvedValueOnce({ rows: [{ missing: '[]' }] }); // fn_worker_missing_fields
    mockQuery.mockResolvedValueOnce({ rowCount: 1 });
    await repo.upsert({ workerId: WORKER_ID, jobPostingId: JOB_ID, reason, acquisitionChannel: null });
    const insertCall = mockQuery.mock.calls.find((c) => String(c[0]).includes('INSERT INTO worker_blocked_applications'))!;
    expect(insertCall[0]).not.toContain('domain_events');
  });

  it('propaga erro quando o INSERT falha', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ missing: '[]' }] });
    mockQuery.mockRejectedValueOnce(new Error('DB connection lost'));

    await expect(
      repo.upsert({
        workerId: WORKER_ID,
        jobPostingId: JOB_ID,
        reason: 'registration_incomplete',
        acquisitionChannel: null,
      }),
    ).rejects.toThrow('DB connection lost');
  });

  it('serializa array de missing_fields_at_attempt como JSON string no INSERT (inclui worker_documents cru)', async () => {
    const fields = ['first_name', 'worker_availability', 'worker_documents'];
    mockUpsertWithDocExpand(JSON.stringify(fields), {
      profession: 'AT',
      resume_cv_url: 'url',
      identity_document_url: 'url',
      criminal_record_url: 'url',
      at_certificate_url: null, // AT faltando at_certificate
    });

    await repo.upsert({
      workerId: WORKER_ID,
      jobPostingId: JOB_ID,
      reason: 'registration_incomplete',
      acquisitionChannel: 'whatsapp',
    });

    const insertCall = mockQuery.mock.calls[1];
    // O banco grava o array cru (com worker_documents)
    expect(JSON.parse(insertCall[1][3] as string)).toEqual(fields);
  });

  it('aceita missing quando fn retorna array JS (não string) — branch else if Array.isArray', async () => {
    // Cobre linhas: `else if (Array.isArray(raw))` — pg pode retornar JSONB já parseado
    const fields = ['first_name', 'phone'];
    mockQuery.mockResolvedValueOnce({ rows: [{ missing: fields }] }); // já é array
    mockQuery.mockResolvedValueOnce({ rowCount: 1 });

    const result = await repo.upsert({
      workerId: WORKER_ID,
      jobPostingId: JOB_ID,
      reason: 'registration_incomplete',
      acquisitionChannel: null,
    });

    const insertCall = mockQuery.mock.calls[1];
    expect(JSON.parse(insertCall[1][3] as string)).toEqual(fields);
    expect(result).toEqual(fields);
  });

  it('filtra valores não-string do array retornado pela fn', async () => {
    // Cobre o filter dentro do else if Array.isArray: (v) => typeof v === 'string'
    const mixed = ['first_name', 42, null, 'phone'];
    mockQuery.mockResolvedValueOnce({ rows: [{ missing: mixed }] });
    mockQuery.mockResolvedValueOnce({ rowCount: 1 });

    const result = await repo.upsert({
      workerId: WORKER_ID,
      jobPostingId: JOB_ID,
      reason: 'registration_incomplete',
      acquisitionChannel: null,
    });

    const insertCall = mockQuery.mock.calls[1];
    expect(JSON.parse(insertCall[1][3] as string)).toEqual(['first_name', 'phone']);
    expect(result).toEqual(['first_name', 'phone']);
  });

  // ── expandDocumentToken ────────────────────────────────────────────────────

  it('AT faltando at_certificate → retorna doc_at_certificate', async () => {
    mockUpsertWithDocExpand('["worker_documents"]', {
      profession: 'AT',
      resume_cv_url: 'url',
      identity_document_url: 'url',
      criminal_record_url: 'url',
      at_certificate_url: null,
    });

    const result = await repo.upsert({
      workerId: WORKER_ID,
      jobPostingId: JOB_ID,
      reason: 'registration_incomplete',
      acquisitionChannel: null,
    });

    expect(result).toEqual(['doc_at_certificate']);
  });

  it('CUIDADOR sem DNI → doc_identity_document, sem doc_at_certificate', async () => {
    mockUpsertWithDocExpand('["worker_documents"]', {
      profession: 'CAREGIVER',
      resume_cv_url: null,      // não obrigatório para CUIDADOR
      identity_document_url: null,
      criminal_record_url: 'url',
      at_certificate_url: null, // não obrigatório para CUIDADOR
    });

    const result = await repo.upsert({
      workerId: WORKER_ID,
      jobPostingId: JOB_ID,
      reason: 'registration_incomplete',
      acquisitionChannel: null,
    });

    expect(result).toEqual(['doc_identity_document']);
    expect(result).not.toContain('doc_at_certificate');
    expect(result).not.toContain('doc_resume_cv');
  });

  it('profession NULL → trata como AT (resume_cv + at_certificate obrigatórios)', async () => {
    // Espelha SQL: NULL != \'AT\' = NULL → OR só passa se resume_cv+at_certificate presentes
    mockUpsertWithDocExpand('["worker_documents"]', {
      profession: null,
      resume_cv_url: null,
      identity_document_url: 'url',
      criminal_record_url: 'url',
      at_certificate_url: null,
    });

    const result = await repo.upsert({
      workerId: WORKER_ID,
      jobPostingId: JOB_ID,
      reason: 'registration_incomplete',
      acquisitionChannel: null,
    });

    expect(result).toContain('doc_resume_cv');
    expect(result).toContain('doc_at_certificate');
    expect(result).not.toContain('doc_identity_document');
    expect(result).not.toContain('doc_criminal_record');
  });

  it('worker_documents ausente dos missing_fields_at_attempt → sem query de expansão', async () => {
    // worker_documents NÃO está em missingFields → expandDocumentToken não faz query
    mockUpsertNoExpand('["title_certificate","phone"]');

    const result = await repo.upsert({
      workerId: WORKER_ID,
      jobPostingId: JOB_ID,
      reason: 'registration_incomplete',
      acquisitionChannel: null,
    });

    // Apenas fn_worker_missing_fields + INSERT (2 queries, sem expand)
    expect(mockQuery).toHaveBeenCalledTimes(2);
    expect(result).toEqual(['title_certificate', 'phone']);
  });

  it('title_certificate aparece em missingFields sem afetar doc expansion', async () => {
    mockUpsertWithDocExpand('["title_certificate","worker_documents"]', {
      profession: 'AT',
      resume_cv_url: null,
      identity_document_url: 'url',
      criminal_record_url: 'url',
      at_certificate_url: 'url',
    });

    const result = await repo.upsert({
      workerId: WORKER_ID,
      jobPostingId: JOB_ID,
      reason: 'registration_incomplete',
      acquisitionChannel: null,
    });

    expect(result).toContain('title_certificate');
    expect(result).toContain('doc_resume_cv');
    expect(result).not.toContain('worker_documents');
  });

  it('todos os docs faltando para AT → retorna todos os 4 tokens doc_*', async () => {
    mockUpsertWithDocExpand('["worker_documents"]', {
      profession: 'AT',
      resume_cv_url: null,
      identity_document_url: null,
      criminal_record_url: null,
      at_certificate_url: null,
    });

    const result = await repo.upsert({
      workerId: WORKER_ID,
      jobPostingId: JOB_ID,
      reason: 'registration_incomplete',
      acquisitionChannel: null,
    });

    expect(result).toEqual(expect.arrayContaining([
      'doc_resume_cv',
      'doc_identity_document',
      'doc_criminal_record',
      'doc_at_certificate',
    ]));
    expect(result).toHaveLength(4);
  });

  it('todos os docs presentes para AT → sem tokens doc_*', async () => {
    mockUpsertWithDocExpand('["worker_documents"]', {
      profession: 'AT',
      resume_cv_url: 'url',
      identity_document_url: 'url',
      criminal_record_url: 'url',
      at_certificate_url: 'url',
    });

    const result = await repo.upsert({
      workerId: WORKER_ID,
      jobPostingId: JOB_ID,
      reason: 'registration_incomplete',
      acquisitionChannel: null,
    });

    // worker_documents estava na lista mas todos os docs estão presentes
    expect(result).toEqual([]);
  });

  it('expandDocumentToken: worker não encontrado → retorna missingFields sem expansão', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ missing: '["worker_documents"]' }] });
    mockQuery.mockResolvedValueOnce({ rowCount: 1 });
    mockQuery.mockResolvedValueOnce({ rows: [] }); // worker not found in expand query

    const result = await repo.upsert({
      workerId: WORKER_ID,
      jobPostingId: JOB_ID,
      reason: 'registration_incomplete',
      acquisitionChannel: null,
    });

    // Fallback: mantém o token cru
    expect(result).toEqual(['worker_documents']);
  });

  it('expandDocumentToken: falha na query → loga warn e retorna missingFields sem expansão', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ missing: '["worker_documents"]' }] });
    mockQuery.mockResolvedValueOnce({ rowCount: 1 });
    mockQuery.mockRejectedValueOnce(new Error('expand query failed'));

    const result = await repo.upsert({
      workerId: WORKER_ID,
      jobPostingId: JOB_ID,
      reason: 'registration_incomplete',
      acquisitionChannel: null,
    });

    // Fallback gracioso: retorna token cru sem lançar
    expect(result).toEqual(['worker_documents']);
    const childLogger = mockLoggerChild.mock.results[0]?.value;
    expect(childLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ msg: expect.stringContaining('expandDocumentToken') }),
    );
  });

  it('expandDocumentToken: rejeição NÃO-Error → mesmo fallback (ramo String(err) do log)', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ missing: '["worker_documents"]' }] });
    mockQuery.mockResolvedValueOnce({ rowCount: 1 });
    mockQuery.mockRejectedValueOnce('boom cru, não é Error');

    const result = await repo.upsert({
      workerId: WORKER_ID,
      jobPostingId: JOB_ID,
      reason: 'registration_incomplete',
      acquisitionChannel: null,
    });

    expect(result).toEqual(['worker_documents']);
    const childLogger = mockLoggerChild.mock.results[0]?.value;
    expect(childLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ error: 'boom cru, não é Error' }),
    );
  });

  // ── dismiss / undismiss (soft-dismiss do "Rechazar" no kanban, migration 250) ──
  describe('dismiss', () => {
    const ID = 'aabbccdd-0000-0000-0000-999999999999';

    it('seta dismissed_at + dismissed_reason e retorna true quando marca uma linha', async () => {
      mockQuery.mockResolvedValueOnce({ rowCount: 1 });

      const ok = await repo.dismiss(ID, 'WORKER_DECLINED');

      expect(ok).toBe(true);
      const [sql, params] = mockQuery.mock.calls[0];
      expect(sql).toMatch(/UPDATE worker_blocked_applications/i);
      expect(sql).toMatch(/dismissed_at = NOW\(\)/i);
      expect(sql).toMatch(/dismissed_reason = \$2/i);
      expect(params).toEqual([ID, 'WORKER_DECLINED']);
    });

    it('retorna false quando o id não existe (rowCount 0)', async () => {
      mockQuery.mockResolvedValueOnce({ rowCount: 0 });
      expect(await repo.dismiss(ID, 'OTHER')).toBe(false);
    });

    it('retorna false quando o driver não informa rowCount (ramo ?? 0)', async () => {
      // pg pode devolver rowCount ausente/null em alguns drivers/mocks — o `?? 0`
      // é o que garante `false` em vez de `undefined > 0` (que também é false,
      // mas por acidente de JS, não por contrato).
      mockQuery.mockResolvedValueOnce({});
      expect(await repo.dismiss(ID, 'OTHER')).toBe(false);
    });
  });

  describe('undismiss', () => {
    const ID = 'aabbccdd-0000-0000-0000-888888888888';

    it('limpa dismissed_at/reason e retorna true', async () => {
      mockQuery.mockResolvedValueOnce({ rowCount: 1 });

      const ok = await repo.undismiss(ID);

      expect(ok).toBe(true);
      const [sql, params] = mockQuery.mock.calls[0];
      expect(sql).toMatch(/dismissed_at = NULL/i);
      expect(sql).toMatch(/dismissed_reason = NULL/i);
      expect(params).toEqual([ID]);
    });

    it('retorna false quando o id não existe', async () => {
      mockQuery.mockResolvedValueOnce({ rowCount: 0 });
      expect(await repo.undismiss(ID)).toBe(false);
    });

    it('retorna false quando o driver não informa rowCount (ramo ?? 0)', async () => {
      mockQuery.mockResolvedValueOnce({});
      expect(await repo.undismiss(ID)).toBe(false);
    });
  });
});
