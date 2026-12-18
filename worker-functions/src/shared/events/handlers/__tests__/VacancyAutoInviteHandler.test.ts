/**
 * VacancyAutoInviteHandler.test.ts — spec 123 T047 (DF-5, DF-6, SUP-6).
 *
 * O handler de `vacancy.created` só decide QUEM entra na Régua 01 (convite); não envia nada:
 *  - matchmaking UMA vez, no raio de 30 km (assim `alreadyApplied` e o INVITED gravado valem para todos os compatíveis);
 *  - quem PODE RECEBER (canReceive) a ≤ 5 km recebe a R01; se são < 50, o raio sobe para 10 km;
 *  - o compatível fora do raio fica sem mensagem e com o sinal MANUAL_OUT_OF_RADIUS;
 *  - nada de INSERT em messaging_outbox nem Cloud Task do template antigo (ar_vacancy_match_*).
 * `formatPendingDocuments` (usado pelo disparo manual) segue testado no fim.
 */

import { createVacancyAutoInviteHandler, formatPendingDocuments } from '../VacancyAutoInviteHandler';

jest.mock('../../../../modules/matching/infrastructure/MatchmakingService', () => ({
  MatchmakingService: jest.fn().mockImplementation(() => ({ matchWorkersForJob: jest.fn() })),
}));

import { MatchmakingService } from '../../../../modules/matching/infrastructure/MatchmakingService';
import type { ReguaRecipient } from '@modules/regua/application/ports';

const candidate = (workerId: string, distanceKm: number | null, over: Partial<{ workerStatus: string | null; alreadyApplied: boolean }> = {}) => ({
  workerId, workerName: 'Test Worker QA', workerPhone: '+5491100000000', occupation: 'AT', workZone: 'Palermo', distanceKm,
  activeCasesCount: 0, workerStatus: 'REGISTERED' as string | null, registrationWarning: null, structuredScore: 0, llmScore: null,
  finalScore: 0, llmReasoning: null, llmRedFlags: [], llmStrengths: [], alreadyApplied: false, ...over,
});
const matchResult = (candidates: ReturnType<typeof candidate>[]) => ({
  jobPostingId: 'job-1', radiusKm: 30, matchSummary: { hardFilteredCount: candidates.length, llmScoredCount: 0 }, candidates,
});
const OK: ReguaRecipient = { country: 'AR', phoneAr: true, hasLink: true, optedOut: false, isTest: false, email: 'w.qa@example.test' };
const NOW = new Date('2026-12-17T15:00:00Z');

describe('VacancyAutoInviteHandler (régua 01)', () => {
  let mockQuery: jest.Mock;
  let match: jest.Mock;
  let open: jest.Mock;
  let openManual: jest.Mock;
  let recipients: Record<string, ReguaRecipient | null>;
  let lastDeclined: Record<string, Date | null>;

  const run = (payload: Record<string, unknown> = { jobPostingId: 'job-1' }) =>
    createVacancyAutoInviteHandler({ query: mockQuery } as never, {
      open: { execute: open },
      openManual: { execute: openManual },
      facts: { recipient: async (id: string) => (id in recipients ? recipients[id] : OK) },
      repo: { lastDeclinedAt: async (id: string) => lastDeclined[id] ?? null },
      clock: { now: () => NOW },
      isProduction: false,
    })(payload);
  const opened = () => open.mock.calls.map((c) => c[0].workerId);
  const manual = () => openManual.mock.calls.map((c) => c[0].workerId);

  beforeEach(() => {
    jest.clearAllMocks();
    mockQuery = jest.fn().mockResolvedValue({ rows: [{ is_test: false }] });
    match = jest.fn().mockResolvedValue(matchResult([]));
    (MatchmakingService as jest.MockedClass<typeof MatchmakingService>).mockImplementation(() => ({ matchWorkersForJob: match }) as unknown as MatchmakingService);
    open = jest.fn().mockResolvedValue({ opened: true });
    openManual = jest.fn().mockResolvedValue({ opened: true });
    recipients = {};
    lastDeclined = {};
  });

  it('lança erro se jobPostingId estiver ausente no payload', async () => {
    await expect(run({})).rejects.toThrow('Missing jobPostingId in vacancy.created payload');
  });

  it('retorna early se a vaga não existe', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    await run();
    expect(match).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('vaga is_test=true → retorna cedo, sem matchmaking nem régua', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ is_test: true }] });
    await run();
    expect(match).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(openManual).not.toHaveBeenCalled();
  });

  it('matchmaking roda uma vez, a 30 km, com cadastro incompleto e sem o teto de 20 (precisa contar ≥ 50)', async () => {
    await run();
    expect(match).toHaveBeenCalledTimes(1);
    expect(match).toHaveBeenCalledWith('job-1', { includeIncompleteRegister: true, radiusKm: 30, topN: 500 });
  });

  it('< 50 a ≤ 5 km → amplia para 10: 3 e 7 km recebem a R01; 20 km só ganha o sinal manual', async () => {
    match.mockResolvedValueOnce(matchResult([candidate('at-3', 3), candidate('at-7', 7), candidate('at-20', 20)]));
    await run();
    expect(opened()).toEqual(['at-3', 'at-7']);
    expect(manual()).toEqual(['at-20']);
    expect(open).toHaveBeenCalledWith({ regua: 'R01_INVITE', workerId: 'at-3', jobPostingId: 'job-1' });
    expect(openManual).toHaveBeenCalledWith({ workerId: 'at-20', jobPostingId: 'job-1' });
  });

  it('≥ 50 a ≤ 5 km → o raio fica em 5: o de 7 km NÃO recebe, vira sinal manual', async () => {
    const near = Array.from({ length: 50 }, (_, i) => candidate(`near-${i}`, 4));
    match.mockResolvedValueOnce(matchResult([...near, candidate('at-7', 7)]));
    await run();
    expect(opened()).toHaveLength(50);
    expect(opened()).not.toContain('at-7');
    expect(manual()).toEqual(['at-7']);
  });

  it('SUP-6: quem não pode receber (opt-out) não conta para os 50 → 49 podem → raio 10 e o de 7 km recebe', async () => {
    const near = Array.from({ length: 50 }, (_, i) => candidate(`near-${i}`, 4));
    recipients['near-0'] = { ...OK, optedOut: true };
    match.mockResolvedValueOnce(matchResult([...near, candidate('at-7', 7)]));
    await run();
    expect(opened()).toContain('at-7');
    expect(opened()).not.toContain('near-0');
    expect(opened()).toHaveLength(50); // 49 do raio curto + o de 7 km
  });

  it('no raio mas sem poder receber (opt-out, sem vínculo, declinou há < 30 d) → nem R01 nem sinal manual', async () => {
    recipients['opt'] = { ...OK, optedOut: true };
    recipients['sem-vinculo'] = { ...OK, hasLink: false };
    lastDeclined['declinou'] = new Date(NOW.getTime() - 5 * 86_400_000);
    match.mockResolvedValueOnce(matchResult([candidate('opt', 2), candidate('sem-vinculo', 2), candidate('declinou', 2), candidate('ok', 2)]));
    await run();
    expect(opened()).toEqual(['ok']);
    expect(manual()).toEqual([]);
  });

  it('AT sem distância (sem coordenadas) não prova raio → sinal manual', async () => {
    match.mockResolvedValueOnce(matchResult([candidate('sem-coord', null), candidate('perto', 1)]));
    await run();
    expect(opened()).toEqual(['perto']);
    expect(manual()).toEqual(['sem-coord']);
  });

  it('cadastro INCOMPLETE_REGISTER também entra na R01; status desconhecido/null é ignorado', async () => {
    match.mockResolvedValueOnce(matchResult([
      candidate('inc', 2, { workerStatus: 'INCOMPLETE_REGISTER' }), candidate('desc', 2, { workerStatus: null }), candidate('dis', 20, { workerStatus: 'DISABLED' }),
    ]));
    await run();
    expect(opened()).toEqual(['inc']);
    expect(manual()).toEqual([]);
  });

  it('alreadyApplied=true é filtrado (reentrega do evento não repete)', async () => {
    match.mockResolvedValueOnce(matchResult([candidate('ja', 2, { alreadyApplied: true }), candidate('novo', 2)]));
    await run();
    expect(opened()).toEqual(['novo']);
  });

  it('DF-6: não enfileira o template antigo — só a consulta da vaga toca o banco (0 INSERT em messaging_outbox)', async () => {
    match.mockResolvedValueOnce(matchResult([candidate('at-3', 3), candidate('at-20', 20)]));
    await run();
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mockQuery.mock.calls)).not.toContain('messaging_outbox');
  });

  it('erro num AT não bloqueia os próximos (loop continua)', async () => {
    open.mockRejectedValueOnce(new Error('boom')).mockResolvedValue({ opened: true });
    match.mockResolvedValueOnce(matchResult([candidate('a', 1), candidate('b', 2)]));
    await expect(run()).resolves.toBeUndefined();
    expect(opened()).toEqual(['a', 'b']);
  });

  it('falha ao ler os fatos de um AT → ele fica de fora (nem R01 nem sinal); os demais seguem', async () => {
    const facts = { recipient: async (id: string) => { if (id === 'quebra') throw new Error('db down'); return OK; } };
    match.mockResolvedValueOnce(matchResult([candidate('quebra', 2), candidate('ok', 2)]));
    await createVacancyAutoInviteHandler({ query: mockQuery } as never, {
      open: { execute: open }, openManual: { execute: openManual }, facts,
      repo: { lastDeclinedAt: async () => null }, clock: { now: () => NOW }, isProduction: false,
    })({ jobPostingId: 'job-1' });
    expect(opened()).toEqual(['ok']);
    expect(manual()).toEqual([]);
  });
});

// ─── formatPendingDocuments unit tests ───────────────────────────────────────

describe('formatPendingDocuments', () => {
  // Helper to build a mock db that returns the given row for the JOIN query
  const makeDb = (rows: object[]) => ({
    query: jest.fn().mockResolvedValue({ rows }),
  }) as never;

  // ─── Worker AT ─────────────────────────────────────────────────────────────

  it('AT sem at_certificate → cita "tu certificado de AT", NÃO cita seguro nem matrícula', async () => {
    const db = makeDb([{
      profession: 'AT',
      has_documents: true,
      identity_document_url: 'http://rg.pdf',
      identity_document_back_url: 'http://rg-verso.pdf',
      criminal_record_url: 'http://antec.pdf',
      resume_cv_url: 'http://cv.pdf',
      at_certificate_url: null,
    }]);
    const result = await formatPendingDocuments(db, 'worker-at');
    expect(result).toBe('tu certificado de AT');
    expect(result).not.toContain('seguro');
    expect(result).not.toContain('matrícula');
  });

  it('AT faltando CV e at_certificate → lista ambos com "y"', async () => {
    const db = makeDb([{
      profession: 'AT',
      has_documents: true,
      identity_document_url: 'http://rg.pdf',
      identity_document_back_url: 'http://rg-verso.pdf',
      criminal_record_url: 'http://antec.pdf',
      resume_cv_url: null,
      at_certificate_url: null,
    }]);
    const result = await formatPendingDocuments(db, 'worker-at');
    expect(result).toBe('tu CV y tu certificado de AT');
  });

  it('AT faltando tudo → lista os 4 obrigatórios (verso opcional) sem seguro/matrícula', async () => {
    const db = makeDb([{
      profession: 'AT',
      has_documents: true,
      identity_document_url: null,
      identity_document_back_url: null,
      criminal_record_url: null,
      resume_cv_url: null,
      at_certificate_url: null,
    }]);
    const result = await formatPendingDocuments(db, 'worker-at');
    expect(result).toContain('tu DNI');
    expect(result).not.toContain('el dorso'); // verso OPCIONAL desde mig 212
    expect(result).toContain('tus antecedentes penales');
    expect(result).toContain('tu CV');
    expect(result).toContain('tu certificado de AT');
    expect(result).not.toContain('seguro');
    expect(result).not.toContain('matrícula');
  });

  it('AT com todos os docs preenchidos → fallback "completar tu perfil"', async () => {
    const db = makeDb([{
      profession: 'AT',
      has_documents: true,
      identity_document_url: 'http://rg.pdf',
      identity_document_back_url: 'http://rg-verso.pdf',
      criminal_record_url: 'http://antec.pdf',
      resume_cv_url: 'http://cv.pdf',
      at_certificate_url: 'http://at-cert.pdf',
    }]);
    const result = await formatPendingDocuments(db, 'worker-at');
    expect(result).toBe('completar tu perfil');
  });

  // ─── Worker Cuidador ────────────────────────────────────────────────────────

  it('Cuidador faltando apenas antecedentes → cita só antecedentes, NÃO cita CV nem at_certificate', async () => {
    const db = makeDb([{
      profession: 'CUIDADOR',
      has_documents: true,
      identity_document_url: 'http://rg.pdf',
      identity_document_back_url: 'http://rg-verso.pdf',
      criminal_record_url: null,
      resume_cv_url: null,          // NULL mas não obrigatório para Cuidador
      at_certificate_url: null,     // NULL mas não obrigatório para Cuidador
    }]);
    const result = await formatPendingDocuments(db, 'worker-cuidador');
    expect(result).toBe('tus antecedentes penales');
    expect(result).not.toContain('CV');
    expect(result).not.toContain('certificado');
    expect(result).not.toContain('seguro');
    expect(result).not.toContain('matrícula');
  });

  it('Cuidador faltando DNI frente (verso opcional) → lista só a frente', async () => {
    const db = makeDb([{
      profession: 'CUIDADOR',
      has_documents: true,
      identity_document_url: null,
      identity_document_back_url: null,
      criminal_record_url: 'http://antec.pdf',
      resume_cv_url: null,
      at_certificate_url: null,
    }]);
    const result = await formatPendingDocuments(db, 'worker-cuidador');
    expect(result).toBe('tu DNI'); // verso OPCIONAL desde mig 212 — não listado
  });

  // ─── Profession null (UNKNOWN → trata como Cuidador) ───────────────────────

  it('profession null → usa base set (2 docs), NÃO cita CV nem at_certificate', async () => {
    const db = makeDb([{
      profession: null,
      has_documents: true,
      identity_document_url: 'http://rg.pdf',
      identity_document_back_url: 'http://rg-verso.pdf',
      criminal_record_url: null,
      resume_cv_url: null,
      at_certificate_url: null,
    }]);
    const result = await formatPendingDocuments(db, 'worker-unknown');
    expect(result).toBe('tus antecedentes penales');
    expect(result).not.toContain('CV');
    expect(result).not.toContain('certificado');
  });

  // ─── Sem linha em worker_documents ──────────────────────────────────────────

  it('AT sem linha em worker_documents → lista os 4 obrigatórios (verso opcional)', async () => {
    const db = makeDb([{
      profession: 'AT',
      has_documents: false,
      identity_document_url: null,
      identity_document_back_url: null,
      criminal_record_url: null,
      resume_cv_url: null,
      at_certificate_url: null,
    }]);
    const result = await formatPendingDocuments(db, 'worker-at-nodocs');
    expect(result).toContain('tu DNI');
    expect(result).not.toContain('el dorso'); // verso OPCIONAL desde mig 212
    expect(result).toContain('tus antecedentes penales');
    expect(result).toContain('tu CV');
    expect(result).toContain('tu certificado de AT');
    expect(result).not.toContain('seguro');
    expect(result).not.toContain('matrícula');
  });

  it('Cuidador sem linha em worker_documents → lista os 2 obrigatórios base (verso opcional)', async () => {
    const db = makeDb([{
      profession: 'CUIDADOR',
      has_documents: false,
      identity_document_url: null,
      identity_document_back_url: null,
      criminal_record_url: null,
      resume_cv_url: null,
      at_certificate_url: null,
    }]);
    const result = await formatPendingDocuments(db, 'worker-cuidador-nodocs');
    expect(result).toContain('tu DNI');
    expect(result).not.toContain('el dorso'); // verso OPCIONAL desde mig 212
    expect(result).toContain('tus antecedentes penales');
    expect(result).not.toContain('CV');
    expect(result).not.toContain('certificado');
  });

  it('worker não encontrado (rows vazio) → lista base set (2 docs, verso opcional)', async () => {
    const db = makeDb([]);
    const result = await formatPendingDocuments(db, 'worker-missing');
    // profession null → UNKNOWN → base set: DNI + verso + antecedentes
    expect(result).toContain('tu DNI');
    expect(result).not.toContain('el dorso'); // verso OPCIONAL desde mig 212
    expect(result).toContain('tus antecedentes penales');
    expect(result).not.toContain('CV');
    expect(result).not.toContain('certificado');
  });

  // ─── Concatenação ───────────────────────────────────────────────────────────

  it('1 campo faltando → retorna string simples sem vírgulas nem "y"', async () => {
    const db = makeDb([{
      profession: 'AT',
      has_documents: true,
      identity_document_url: 'http://rg.pdf',
      identity_document_back_url: 'http://rg-verso.pdf',
      criminal_record_url: 'http://antec.pdf',
      resume_cv_url: 'http://cv.pdf',
      at_certificate_url: null,
    }]);
    const result = await formatPendingDocuments(db, 'worker-x');
    expect(result).toBe('tu certificado de AT');
    expect(result).not.toContain(',');
    expect(result).not.toContain(' y ');
  });

  it('2 campos faltando → concatena com " y "', async () => {
    const db = makeDb([{
      profession: 'AT',
      has_documents: true,
      identity_document_url: 'http://rg.pdf',
      identity_document_back_url: 'http://rg-verso.pdf',
      criminal_record_url: 'http://antec.pdf',
      resume_cv_url: null,
      at_certificate_url: null,
    }]);
    const result = await formatPendingDocuments(db, 'worker-x');
    expect(result).toBe('tu CV y tu certificado de AT');
  });

  it('3 campos faltando → vírgula entre os primeiros, "y" antes do último', async () => {
    const db = makeDb([{
      profession: 'AT',
      has_documents: true,
      identity_document_url: 'http://rg.pdf',
      identity_document_back_url: 'http://rg-verso.pdf',
      criminal_record_url: null,
      resume_cv_url: null,
      at_certificate_url: null,
    }]);
    const result = await formatPendingDocuments(db, 'worker-x');
    expect(result).toBe('tus antecedentes penales, tu CV y tu certificado de AT');
  });
});
