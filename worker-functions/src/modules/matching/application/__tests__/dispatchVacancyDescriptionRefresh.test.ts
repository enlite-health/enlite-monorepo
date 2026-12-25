/** Horário editado no serviço do paciente → a descrição pública de cada vaga publicada dele é regerada, fora da resposta. */
jest.mock('@shared/database/requestDbSession', () => ({
  ...jest.requireActual('@shared/database/requestDbSession'),
  withSystemDbContext: async (_n: string, fn: () => Promise<unknown>) => fn(),
}));
const mockReport = jest.fn();
jest.mock('@shared/logging', () => ({ ...jest.requireActual('@shared/logging'), reportError: (...a: unknown[]) => mockReport(...a) }));
import { dispatchVacancyDescriptionRefresh } from '../dispatchVacancyDescriptionRefresh';

const flush = async () => { for (let i = 0; i < 4; i++) await new Promise<void>((r) => setImmediate(r)); };

describe('dispatchVacancyDescriptionRefresh', () => {
  beforeEach(() => mockReport.mockClear());

  it('regera cada vaga com o autor da edição; a falha de uma é reportada e não impede a outra', async () => {
    const generateDescription = jest.fn(async (id: string) => { if (id === 'a') throw new Error('gemini fora'); });
    dispatchVacancyDescriptionRefresh(['a', 'b'], 'uid-1', { generateDescription });
    expect(generateDescription).not.toHaveBeenCalled(); // fora do caminho síncrono
    await flush();
    expect(generateDescription.mock.calls.map((c) => c[0])).toEqual(['a', 'b']);
    expect(generateDescription).toHaveBeenLastCalledWith('b', expect.objectContaining({ actorUserId: 'uid-1', actorType: 'HUMAN' }));
    expect(mockReport).toHaveBeenCalledTimes(1);
    expect(mockReport).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ jobPostingId: 'a' }));
  });

  it('sem vaga publicada, nada roda', async () => {
    const generateDescription = jest.fn();
    dispatchVacancyDescriptionRefresh([], 'uid-1', { generateDescription });
    await flush();
    expect(generateDescription).not.toHaveBeenCalled();
  });
});
