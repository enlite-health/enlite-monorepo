/**
 * UpdateTalentumDescriptionUseCase.test.ts
 *
 * Edição manual da descrição da vitrine: só grava + audita, nunca chama a Talentum (spec 120).
 */

// ── Mocks (antes dos imports) ────────────────────────────────────

const mockQuery = jest.fn();
const mockClientQuery = jest.fn();
const mockClientRelease = jest.fn();
const mockConnect = jest.fn();

jest.mock('@shared/database/DatabaseConnection', () => ({
  DatabaseConnection: {
    getInstance: jest.fn().mockReturnValue({
      getPool: jest.fn().mockReturnValue({
        query: mockQuery,
        connect: mockConnect,
      }),
    }),
  },
}));

// ── Imports ──────────────────────────────────────────────────────

import { UpdateTalentumDescriptionUseCase, UpdateDescriptionError } from '../UpdateTalentumDescriptionUseCase';
import { JobPostingAuditRepository } from '../../../matching/infrastructure/JobPostingAuditRepository';

// ── Helpers ──────────────────────────────────────────────────────

const ACTOR = { actorUserId: 'u1', actorType: 'HUMAN' as const, actorLabel: 'admin_panel', traceId: 't1' };
const JP_ID = '11111111-1111-1111-1111-111111111111';

// ── Tests ────────────────────────────────────────────────────────

describe('UpdateTalentumDescriptionUseCase', () => {
  let useCase: UpdateTalentumDescriptionUseCase;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation();
    jest.spyOn(console, 'error').mockImplementation();
    mockClientQuery.mockResolvedValue({ rows: [] });
    mockConnect.mockResolvedValue({ query: mockClientQuery, release: mockClientRelease });
    useCase = new UpdateTalentumDescriptionUseCase();
  });

  it('nunca chama a Talentum, nem com talentum_project_id preenchido (fetch = 0); propagated=false', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    mockQuery.mockResolvedValueOnce({
      rows: [{ id: JP_ID, talentum_project_id: 'proj-1', talentum_description: 'antiga' }],
    });

    const result = await useCase.execute({ jobPostingId: JP_ID, description: '  Nova descrição  ' }, ACTOR);

    expect(result).toEqual({ description: 'Nova descrição', propagated: false });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    // UPDATE local com a descrição trimada
    const updateCall = mockClientQuery.mock.calls.find(c => String(c[0]).includes('UPDATE job_postings SET talentum_description'));
    expect(updateCall).toBeDefined();
    expect(updateCall![1]).toEqual(['Nova descrição', JP_ID]);
  });

  it('descrição vazia → 400', async () => {
    await expect(useCase.execute({ jobPostingId: JP_ID, description: '   ' }, ACTOR)).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('vaga inexistente → 404', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    const err = await useCase.execute({ jobPostingId: JP_ID, description: 'x' }, ACTOR).catch(e => e);
    expect(err).toBeInstanceOf(UpdateDescriptionError);
    expect(err.statusCode).toBe(404);
  });

  it('descrição ausente (undefined) → 400, sem tocar no banco', async () => {
    await expect(
      useCase.execute({ jobPostingId: JP_ID, description: undefined as unknown as string }, ACTOR),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('com actor grava a auditoria UPDATED (traceId do actor, ou null quando ausente)', async () => {
    const audit = jest.spyOn(JobPostingAuditRepository.prototype, 'logEventSafe').mockResolvedValue(undefined);
    mockQuery.mockResolvedValue({
      rows: [{ id: JP_ID, talentum_description: 'antiga' }],
    });

    await useCase.execute({ jobPostingId: JP_ID, description: 'Nova' }, ACTOR);
    await useCase.execute({ jobPostingId: JP_ID, description: 'Nova 2' }, { ...ACTOR, traceId: undefined });

    expect(audit).toHaveBeenCalledTimes(2);
    expect(audit.mock.calls[0][1]).toMatchObject({ eventType: 'UPDATED', changes: { before: 'antiga', after: 'Nova' }, traceId: 't1' });
    expect(audit.mock.calls[1][1]).toMatchObject({ traceId: null });
    audit.mockRestore();
  });

  it('falha ao persistir local: ROLLBACK e relança', async () => {
    mockQuery.mockResolvedValue({
      rows: [{ id: JP_ID, talentum_description: 'antiga' }],
    });
    mockClientQuery.mockImplementation(async (sql: string) => {
      if (String(sql).includes('UPDATE job_postings SET talentum_description')) throw new Error('db caiu');
      return { rows: [] };
    });

    await expect(useCase.execute({ jobPostingId: JP_ID, description: 'Editada' }, ACTOR)).rejects.toThrow('db caiu');

    expect(mockClientQuery.mock.calls.map(c => c[0])).toContain('ROLLBACK');
  });
});
