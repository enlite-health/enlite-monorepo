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
import { QuestionnaireLoadFailedError } from '../../ports/VacancyPublishedPort';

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

  it('spec 120: perguntas gravadas sob lockQuestionnaireWrite (BEGIN → lock → DELETE → INSERT → COMMIT) no client transacional', async () => {
    await new SyncTalentumVacanciesUseCase({ loadIfPublished: jest.fn() }).execute();
    const sql = mockFake.clientSql.filter((q) => q === 'BEGIN' || q === 'COMMIT' || q.includes('pg_advisory_xact_lock') || q.includes('job_posting_prescreening_questions'));
    const i = sql.findIndex((q) => q.includes('pg_advisory_xact_lock'));
    expect(i).toBeGreaterThan(0);
    expect(sql[i - 1]).toBe('BEGIN');
    expect(sql[i + 1]).toContain('DELETE FROM job_posting_prescreening_questions');
    expect(sql[i + 2]).toContain('INSERT INTO job_posting_prescreening_questions');
    expect(sql[i + 3]).toBe('COMMIT');
  });

  it('spec 120: carga falha → o Sync NÃO falha a vaga (best-effort declarado)', async () => {
    const loader = { loadIfPublished: jest.fn().mockRejectedValue(new QuestionnaireLoadFailedError('jp-1', 'Error')) };
    const report = await new SyncTalentumVacanciesUseCase(loader).execute();
    expect(report.errors).toEqual([]);
  });
});
