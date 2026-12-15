/**
 * VacancyCrudController.updateVacancy — editar o horário de vaga PUBLICADA (`is_draft=false`) regera a descrição pública,
 * com ou sem `talentum_project_id` (Talentum desligada, spec 120 L9). Falha vira `talentumSync.status=FAILED` (campo aditivo).
 * Gemini é dublê: nenhuma chamada sai para a rede.
 */
import type { Request, Response } from 'express';

const mockQuery = jest.fn();
const mockClientQuery = jest.fn();
const mockConnect = jest.fn();
jest.mock('@shared/database/DatabaseConnection', () => ({
  DatabaseConnection: { getInstance: jest.fn().mockReturnValue({ getPool: jest.fn().mockReturnValue({ query: mockQuery, connect: mockConnect }) }) },
}));

const mockAuthorize = jest.fn();
jest.mock('../vacancyCrudHelpers', () => ({
  ...jest.requireActual('../vacancyCrudHelpers'),
  authorizeVacancyUpdate: (...a: any[]) => (mockAuthorize as any)(...a),
  withEffectiveFields: async (_db: unknown, row: unknown) => row,
}));
jest.mock('../vacancyCrudAuditHelpers', () => ({
  auditVacancyUpdated: jest.fn().mockResolvedValue(undefined),
  vacancyActorFromRequest: () => ({ actorUserId: 'admin-1', actorType: 'HUMAN', actorLabel: 'admin_panel', traceId: null }),
}));
jest.mock('../vacancyDeBajaGuard', () => ({ sendVacancyDeBajaRefusal: jest.fn() }));
jest.mock('../../../application/EnsureVacancyShortLinkUseCase', () => ({ EnsureVacancyShortLinkUseCase: jest.fn().mockImplementation(() => ({ execute: jest.fn() })) }));
jest.mock('../../../application/PurgeVacancyShortLinksUseCase', () => ({ PurgeVacancyShortLinksUseCase: jest.fn().mockImplementation(() => ({ execute: jest.fn() })) }));
jest.mock('../../../infrastructure/shortlinks/ShortLinkService', () => ({ ShortLinkService: { fromEnv: jest.fn() } }));
jest.mock('@shared/logging', () => ({ reportError: jest.fn(), loggingAls: { getStore: jest.fn().mockReturnValue(undefined) } }));
jest.mock('@modules/case', () => ({ countVigenteForVacancy: jest.fn().mockResolvedValue(0) }));
jest.mock('@shared/database/actorContext', () => ({ withActorContext: jest.fn() }));
jest.mock('@shared/database/requestDbSession', () => ({ withSystemDbContext: (_l: string, fn: () => Promise<unknown>) => fn() }));

const mockGenerate = jest.fn();
jest.mock('@modules/integration', () => ({
  TalentumDescriptionService: jest.fn().mockImplementation(() => ({ generateDescription: mockGenerate })),
}));
import { VacancyCrudController } from '../VacancyCrudController';

const res = (): Response => { const r: any = {}; r.status = jest.fn().mockReturnValue(r); r.json = jest.fn().mockReturnValue(r); return r; };
const req = (body: unknown): Request => ({ body, params: { id: 'jp-1' }, user: { uid: 'admin-1' } } as unknown as Request);

const SCHED_A = [{ dayOfWeek: 1, startTime: '08:00', endTime: '12:00' }];
const SCHED_B = [{ dayOfWeek: 1, startTime: '09:00', endTime: '13:00' }];

/** `before` e `after` = linhas cruas da vaga (SELECT antes / RETURNING do UPDATE). */
function db(before: Record<string, unknown>, after: Record<string, unknown>) {
  mockConnect.mockResolvedValue({ query: mockClientQuery, release: jest.fn() });
  mockClientQuery.mockReset()
    .mockResolvedValueOnce({})                  // BEGIN
    .mockResolvedValueOnce({ rows: [before] })  // SELECT before
    .mockResolvedValueOnce({ rows: [after] })   // UPDATE ... RETURNING
    .mockResolvedValue({ rows: [] });           // COMMIT
}

describe('VacancyCrudController.updateVacancy → Talentum (D3 c/d, D4)', () => {
  let controller: VacancyCrudController;
  beforeEach(() => {
    jest.clearAllMocks();
    mockGenerate.mockReset().mockResolvedValue({ description: 'nova' });
    controller = new VacancyCrudController();
  });

  const PUB = { id: 'jp-1', status: 'ACTIVE', is_draft: false, talentum_project_id: null };
  const body = (r: Response) => (r.json as jest.Mock).mock.calls[0][0];

  it('vaga publicada SEM talentum_project_id + schedule alterado: regera a descrição 1x e devolve talentumSync OK', async () => {
    mockAuthorize.mockResolvedValue({ kind: 'ok', isDraft: false, currentStatus: 'ACTIVE' });
    db({ ...PUB, schedule: SCHED_A }, { ...PUB, schedule: SCHED_B });
    const r = res();
    await controller.updateVacancy(req({ schedule: SCHED_B }), r);
    expect(mockGenerate).toHaveBeenCalledTimes(1);
    expect(r.status).toHaveBeenCalledWith(200);
    expect(body(r)).toMatchObject({ success: true, talentumSync: { status: 'OK' } });
  });

  it('schedule enviado IGUAL ao atual: não regera (sem talentumSync)', async () => {
    mockAuthorize.mockResolvedValue({ kind: 'ok', isDraft: false, currentStatus: 'ACTIVE' });
    db({ ...PUB, schedule: SCHED_A }, { ...PUB, schedule: SCHED_A });
    const r = res();
    await controller.updateVacancy(req({ schedule: SCHED_A }), r);
    expect(mockGenerate).not.toHaveBeenCalled();
    expect(body(r)).not.toHaveProperty('talentumSync');
  });

  it('rascunho (is_draft=true): grava e NÃO regera, mesmo com talentum_project_id legado', async () => {
    mockAuthorize.mockResolvedValue({ kind: 'ok', isDraft: true, currentStatus: 'ACTIVE' });
    db({ ...PUB, is_draft: true, schedule: SCHED_A }, { ...PUB, is_draft: true, talentum_project_id: 'proj-1', schedule: SCHED_B });
    const r = res();
    await controller.updateVacancy(req({ schedule: SCHED_B }), r);
    expect(mockGenerate).not.toHaveBeenCalled();
    expect(r.status).toHaveBeenCalledWith(200);
    expect(body(r)).not.toHaveProperty('talentumSync');
  });

  it('a regeração falha: a gravação local fica (200) e talentumSync = FAILED com mensagem', async () => {
    mockAuthorize.mockResolvedValue({ kind: 'ok', isDraft: false, currentStatus: 'ACTIVE' });
    db({ ...PUB, schedule: SCHED_A }, { ...PUB, schedule: SCHED_B });
    mockGenerate.mockRejectedValue(new Error('quota'));
    jest.spyOn(console, 'error').mockImplementation();
    const r = res();
    await controller.updateVacancy(req({ schedule: SCHED_B }), r);
    expect(r.status).toHaveBeenCalledWith(200);
    expect(body(r)).toMatchObject({ success: true, talentumSync: { status: 'FAILED', message: expect.stringContaining('quota') } });
  });
});
