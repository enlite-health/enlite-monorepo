const mockEnsure = jest.fn().mockResolvedValue(undefined);
jest.mock('../../../application/vacancyShortLinks', () => ({ tryEnsureShortLink: (...a: unknown[]) => mockEnsure(...a) }));
jest.mock('../../../application/dispatchTalentumPause', () => ({ dispatchTalentumPause: jest.fn() }));
jest.mock('../../../application/VacancyTalentumPauseService', () => ({ VacancyTalentumPauseService: jest.fn() }));
jest.mock('../../../../case/infrastructure/PgPatientStatusAdapters', () => ({ PgTalentumPauseMarker: jest.fn() }));
jest.mock('@shared/database/requestDbSession', () => ({ withSystemDbContext: (_n: string, fn: () => unknown) => fn() }));

import { buildVacancyPublishedPort } from '../vacancyPublishedPortAdapter';

describe('buildVacancyPublishedPort.onPublished — carga do questionário (spec 118 DF-8)', () => {
  it('depois do commit chama loadIfPublished 1× com o id da vaga', async () => {
    const loader = { loadIfPublished: jest.fn().mockResolvedValue(undefined) };
    await buildVacancyPublishedPort({} as never, loader).onPublished('jp-1', []);
    expect(loader.loadIfPublished).toHaveBeenCalledTimes(1);
    expect(loader.loadIfPublished).toHaveBeenCalledWith('jp-1');
  });
});
