import { CloudTasksRelinkCheckScheduler, RELINK_CHECK_QUEUE, RELINK_CHECK_URL } from '../CloudTasksRelinkCheckScheduler';
import { resourceIdHash } from '@shared/audit/resourceAccessLog';

const BLOCK = { workerId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479', loginHash: 'abcdef012345' };

describe('CloudTasksRelinkCheckScheduler', () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-28T12:00:00Z') }));
  afterEach(() => jest.useRealTimers());

  it('books one named task for 24 h later, with no raw id in the name', async () => {
    const schedule = jest.fn().mockResolvedValue('task');
    await new CloudTasksRelinkCheckScheduler({ schedule }).schedule(BLOCK);
    expect(schedule).toHaveBeenCalledWith({
      queue: RELINK_CHECK_QUEUE,
      url: RELINK_CHECK_URL,
      body: BLOCK,
      scheduleTime: '2026-12-29T12:00:00.000Z',
      taskId: `relink-${resourceIdHash(BLOCK.workerId)}-${BLOCK.loginHash}`,
    });
  });

  it('the same block booked again is not an error; any other failure is', async () => {
    const failing = (code: number) => new CloudTasksRelinkCheckScheduler({ schedule: jest.fn().mockRejectedValue(Object.assign(new Error('x'), { code })) });
    await expect(failing(6).schedule(BLOCK)).resolves.toBeUndefined();
    await expect(failing(5).schedule(BLOCK)).rejects.toThrow('x');
  });
});
