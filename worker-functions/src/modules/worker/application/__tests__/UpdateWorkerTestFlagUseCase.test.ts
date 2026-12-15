import { UpdateWorkerTestFlagUseCase } from '../UpdateWorkerTestFlagUseCase';
import type { IWorkerRepository } from '../../ports/IWorkerRepository';

const WORKER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const ACTOR = { source: 'staff', id: 'admin-uid' } as never;

function fakeRepo(result: { isTest: boolean; waiverGranted: boolean } | null) {
  const updateTestFlag = jest.fn().mockResolvedValue(result);
  const recalculateStatus = jest.fn().mockResolvedValue(null);
  const repo = { updateTestFlag, recalculateStatus } as unknown as IWorkerRepository;
  return { repo, updateTestFlag, recalculateStatus };
}

describe('UpdateWorkerTestFlagUseCase', () => {
  it('dispensa gravada agora: recalcula o status na hora (flow TEST_FIXTURE, mesmo ator)', async () => {
    const { repo, updateTestFlag, recalculateStatus } = fakeRepo({ isTest: true, waiverGranted: true });

    const result = await new UpdateWorkerTestFlagUseCase(repo).execute(WORKER_ID, true, ACTOR);

    expect(result).toEqual({ isTest: true, waiverGranted: true });
    expect(updateTestFlag).toHaveBeenCalledWith(WORKER_ID, true, ACTOR);
    expect(recalculateStatus).toHaveBeenCalledWith(WORKER_ID, { flow: 'TEST_FIXTURE', actor: ACTOR });
  });

  it('dispensa já existia (ou desmarcar): não recalcula', async () => {
    for (const r of [{ isTest: true, waiverGranted: false }, { isTest: false, waiverGranted: false }]) {
      const { repo, recalculateStatus } = fakeRepo(r);
      await new UpdateWorkerTestFlagUseCase(repo).execute(WORKER_ID, r.isTest, ACTOR);
      expect(recalculateStatus).not.toHaveBeenCalled();
    }
  });

  it('worker inexistente: null, sem recálculo', async () => {
    const { repo, recalculateStatus } = fakeRepo(null);
    expect(await new UpdateWorkerTestFlagUseCase(repo).execute(WORKER_ID, true)).toBeNull();
    expect(recalculateStatus).not.toHaveBeenCalled();
  });
});
