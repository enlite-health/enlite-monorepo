/** Spec 118 (DF-8): depois de gravar as perguntas vindas da Talentum, o sync pede a carga da cópia (1× por vaga). Stub v2 + banco falso. */
let mockFake: FakeJobPostingsDb;
jest.mock('@shared/database/DatabaseConnection', () => ({
  DatabaseConnection: {
    getInstance: jest.fn().mockReturnValue({
      getPool: jest.fn().mockImplementation(() => ({
        query: (...a: [string, unknown[]?]) => mockFake.query(...(a as [string, unknown[]])),
        connect: () => mockFake.connect(),
      })),
    }),
  },
}));

import { FakeJobPostingsDb } from './fakeJobPostingsDb';
import { TalentumV2Stub } from '../../infrastructure/__tests__/talentumV2Stub';
import { SyncTalentumVacanciesUseCase } from '../SyncTalentumVacanciesUseCase';

const originalFetch = global.fetch;
const envBackup = { ...process.env };

describe('SyncTalentumVacanciesUseCase — carga do questionário (spec 118 DF-8)', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation();
    jest.spyOn(console, 'error').mockImplementation();
    const stub = new TalentumV2Stub();
    mockFake = new FakeJobPostingsDb();
    stub.seed({
      _id: 'proj-1', name: 'EN 1#1', publicId: 'pub-1', myRole: 'OWNER',
      questions: [{ questionId: 'q-1', question: '¿Experiencia?', responseType: ['text', 'audio'], idealResponse: 'sí', weight: 5, required: true, analyzed: true, earlyStoppage: false }],
    });
    mockFake.add({ id: 'jp-1', title: 'EN 1#1', talentum_project_id: 'id-v1', talentum_public_id: 'pub-1' });
    global.fetch = stub.asFetch();
    process.env.TALENTUM_API_EMAIL = 'stub-user-e2e-only';
    process.env.TALENTUM_API_PASSWORD = 'stub-key-e2e-only';
    process.env.TALENTUM_API_BASE_URL = 'http://stub.invalid';
  });
  afterEach(() => {
    jest.restoreAllMocks();
    global.fetch = originalFetch;
    process.env = { ...envBackup };
  });

  it('syncQuestions gravou → loadIfPublished 1× com o id da vaga', async () => {
    const loader = { loadIfPublished: jest.fn().mockResolvedValue(undefined) };
    const report = await new SyncTalentumVacanciesUseCase(loader).execute();
    expect(report.errors).toEqual([]);
    expect(loader.loadIfPublished).toHaveBeenCalledTimes(1);
    expect(loader.loadIfPublished).toHaveBeenCalledWith('jp-1');
  });
});
