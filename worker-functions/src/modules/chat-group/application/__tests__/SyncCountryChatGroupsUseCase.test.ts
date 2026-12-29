import { SyncCountryChatGroupsUseCase } from '../SyncCountryChatGroupsUseCase';

const NONE = { added: 0, removed: 0, without_login: 0, failed: 0 };

describe('SyncCountryChatGroupsUseCase', () => {
  it('one patient failing does not stop the others; failures are counted and reported without ids', async () => {
    const sync = { execute: jest.fn(async (id: string) => { if (id === 'p2') throw new Error('boom'); return NONE; }) };
    const report = jest.fn();
    const useCase = new SyncCountryChatGroupsUseCase({ listSyncCandidates: async () => ['p1', 'p2', 'p3'] }, sync, report);

    await expect(useCase.execute('AR')).resolves.toEqual({ checked: 3, failures: 1 });
    expect(sync.execute.mock.calls.map((c) => c[0])).toEqual(['p1', 'p2', 'p3']);
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ message: 'boom' }));
  });

  it('a listing that fails is one failure, never a throw', async () => {
    const useCase = new SyncCountryChatGroupsUseCase(
      { listSyncCandidates: async () => { throw new Error('db'); } },
      { execute: jest.fn() },
      jest.fn(),
    );

    await expect(useCase.execute('AR')).resolves.toEqual({ checked: 0, failures: 1 });
  });

  it('a patient with refused orders counts as one failure', async () => {
    const report = jest.fn();
    const useCase = new SyncCountryChatGroupsUseCase(
      { listSyncCandidates: async () => ['p1'] },
      { execute: async () => ({ ...NONE, failed: 2, refusal: 'PERSON_SUSPENDED' }) },
      report,
    );

    await expect(useCase.execute('AR')).resolves.toEqual({ checked: 1, failures: 1 });
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ message: 'chat group sync: 2 participant order(s) refused (PERSON_SUSPENDED)' }));
  });
});
