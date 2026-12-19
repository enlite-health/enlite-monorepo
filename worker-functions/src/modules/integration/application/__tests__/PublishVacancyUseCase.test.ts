/**
 * PublishVacancyUseCase.test.ts — spec 120 (T904a): publicar a vaga sem a Talentum.
 * 404 / republicar idempotente / 400 (sem perguntas); UPDATE is_draft=false + published_at na transação; onPublished carrega o questionário;
 * QuestionnaireLoadFailedError sobe. Sabotagem: apagar `await this.afterPublish?.onPublished(...)` derruba "carrega o questionário".
 */
const mockQuery = jest.fn();
const mockClientQuery = jest.fn();
const mockClientRelease = jest.fn();
const mockConnect = jest.fn();
jest.mock('@shared/database/DatabaseConnection', () => ({
  DatabaseConnection: {
    getInstance: jest.fn().mockReturnValue({
      getPool: jest.fn().mockReturnValue({ query: mockQuery, connect: mockConnect }),
    }),
  },
}));
const mockGenerate = jest.fn();
jest.mock('../../infrastructure/TalentumDescriptionService', () => ({
  TalentumDescriptionService: jest.fn().mockImplementation(() => ({ generateDescription: mockGenerate })),
}));

import { QuestionnaireLoadFailedError } from '../../ports/VacancyPublishedPort';
import { PublishVacancyUseCase, PublishError } from '../PublishVacancyUseCase';

const JP_ID = '33333333-3333-3333-3333-333333333333';
const vaga = (o: Record<string, unknown> = {}) => ({ rows: [{ id: JP_ID, talentum_description: 'pronta', is_draft: true, ...o }] });

describe('PublishVacancyUseCase', () => {
  const port = () => ({ markPauseInTx: jest.fn(async () => [] as string[]), onPublished: jest.fn(async () => undefined) });
  const clientSqls = () => mockClientQuery.mock.calls.map((c) => String(c[0]));

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation();
    mockConnect.mockResolvedValue({ query: mockClientQuery, release: mockClientRelease });
    mockClientQuery.mockResolvedValue({ rows: [] });
  });

  it('404 quando a vaga não existe', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    await expect(new PublishVacancyUseCase().publish({ jobPostingId: JP_ID })).rejects.toMatchObject({ statusCode: 404 });
  });

  it('republicar vaga já publicada é idempotente: 200, não regrava e recarrega o questionário', async () => {
    mockQuery.mockResolvedValueOnce(vaga({ is_draft: false })).mockResolvedValueOnce({ rows: [{ id: 'q1' }] });
    const p = port();
    const out = await new PublishVacancyUseCase(p).publish({ jobPostingId: JP_ID });
    expect(out).toEqual({ jobPostingId: JP_ID });
    expect(mockConnect).not.toHaveBeenCalled();
    expect(p.onPublished).toHaveBeenCalledWith(JP_ID, []);
    expect(mockClientQuery).not.toHaveBeenCalled(); // sem transação = sem vacancy.created de novo
  });

  it('400 sem perguntas, e nada é gravado', async () => {
    mockQuery.mockResolvedValueOnce(vaga()).mockResolvedValueOnce({ rows: [] });
    await expect(new PublishVacancyUseCase().publish({ jobPostingId: JP_ID })).rejects.toMatchObject({ statusCode: 400 });
    expect(mockConnect).not.toHaveBeenCalled();
  });

  it('publica: gera a descrição se faltar, UPDATE is_draft=false + published_at na transação, carrega o questionário depois do COMMIT', async () => {
    mockQuery.mockResolvedValueOnce(vaga({ talentum_description: null })).mockResolvedValueOnce({ rows: [{ id: 'q1' }] });
    const p = port();
    const out = await new PublishVacancyUseCase(p).publish({ jobPostingId: JP_ID });
    expect(out).toEqual({ jobPostingId: JP_ID });
    expect(mockGenerate).toHaveBeenCalledWith(JP_ID, undefined);
    const sqls = clientSqls();
    expect(sqls[0]).toBe('BEGIN');
    expect(sqls.find((s) => s.includes('UPDATE job_postings'))).toMatch(/is_draft = false, published_at = NOW\(\)/);
    expect(sqls[sqls.length - 1]).toBe('COMMIT');
    expect(p.markPauseInTx).toHaveBeenCalledWith(expect.objectContaining({ query: expect.any(Function) }), JP_ID);
    expect(p.onPublished).toHaveBeenCalledWith(JP_ID, []); // carrega o questionário
  });

  it('descrição já existente: não chama o Gemini', async () => {
    mockQuery.mockResolvedValueOnce(vaga()).mockResolvedValueOnce({ rows: [{ id: 'q1' }] });
    await new PublishVacancyUseCase(port()).publish({ jobPostingId: JP_ID });
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it('falha da carga (QuestionnaireLoadFailedError) sobe; outro erro do onPublished é engolido', async () => {
    mockQuery.mockResolvedValueOnce(vaga()).mockResolvedValueOnce({ rows: [{ id: 'q1' }] });
    const falha = port();
    falha.onPublished.mockRejectedValueOnce(new QuestionnaireLoadFailedError(JP_ID, 'Error'));
    await expect(new PublishVacancyUseCase(falha).publish({ jobPostingId: JP_ID })).rejects.toBeInstanceOf(QuestionnaireLoadFailedError);
  });

  describe('vacancy.created ao publicar (abre a Régua R01)', () => {
    const insertEvento = () => mockClientQuery.mock.calls.find((c) => String(c[0]).includes('INSERT INTO domain_events'));
    const publicaComUpdate = (rowCount: number) => {
      mockClientQuery.mockImplementation(async (sql: string) =>
        String(sql).startsWith('UPDATE job_postings') ? { rows: [], rowCount } : { rows: [], rowCount: 0 });
      mockQuery.mockResolvedValueOnce(vaga()).mockResolvedValueOnce({ rows: [{ id: 'q1' }] });
    };

    it('primeira publicação (rascunho → no ar): grava vacancy.created na MESMA transação, com o trace do ator', async () => {
      publicaComUpdate(1);
      await new PublishVacancyUseCase(port()).publish(
        { jobPostingId: JP_ID },
        { actorUserId: null, actorType: 'HUMAN', actorLabel: 'teste', traceId: 'trace-1' },
      );
      const sqls = clientSqls();
      const ins = sqls.findIndex((s) => s.includes("'vacancy.created'"));
      expect(ins).toBeGreaterThan(sqls.findIndex((s) => s.includes('UPDATE job_postings')));
      expect(ins).toBeLessThan(sqls.indexOf('COMMIT'));
      expect(insertEvento()?.[1]).toEqual([JSON.stringify({ jobPostingId: JP_ID }), 'trace-1']);
    });

    it('UPDATE não pegou rascunho (outra publicação ganhou a corrida): não emite de novo', async () => {
      publicaComUpdate(0);
      await new PublishVacancyUseCase(port()).publish({ jobPostingId: JP_ID });
      expect(insertEvento()).toBeUndefined();
    });

    it('falha ao gravar o evento desfaz a publicação (ROLLBACK) e o erro sobe', async () => {
      publicaComUpdate(1);
      mockClientQuery.mockImplementation(async (sql: string) => {
        if (String(sql).startsWith('UPDATE job_postings')) return { rows: [], rowCount: 1 };
        if (String(sql).includes('INSERT INTO domain_events')) throw new Error('boom');
        return { rows: [], rowCount: 0 };
      });
      await expect(new PublishVacancyUseCase(port()).publish({ jobPostingId: JP_ID })).rejects.toThrow('boom');
      expect(clientSqls()).toContain('ROLLBACK');
      expect(clientSqls()).not.toContain('COMMIT');
    });
  });
});
