import { readFileSync } from 'fs';
import { join } from 'path';
import { logger } from '@shared/logging';
import { resourceIdHash } from '@shared/audit/resourceAccessLog';
import { CheckRelinkStillBlockedUseCase, RELINK_STILL_BLOCKED_LOG } from '../CheckRelinkStillBlockedUseCase';

const WORKER_ID = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';
const LOGIN = 'login-a';

describe('CheckRelinkStillBlockedUseCase', () => {
  const warn = jest.fn();
  beforeEach(() => {
    warn.mockClear();
    jest.spyOn(logger, 'child').mockReturnValue({ warn } as unknown as ReturnType<typeof logger.child>);
  });
  afterEach(() => jest.restoreAllMocks());

  const run = (current: string | null) =>
    new CheckRelinkStillBlockedUseCase({ currentLogin: async () => current }).execute({ workerId: WORKER_ID, loginHash: resourceIdHash(LOGIN) });

  it('same login → writes the line the alert reads, with the id hashed', async () => {
    expect(await run(LOGIN)).toEqual({ stillBlocked: true });
    expect(logger.child).toHaveBeenCalledWith(expect.objectContaining({ workerIdHash: resourceIdHash(WORKER_ID) }));
    expect(warn.mock.calls).toEqual([[{ msg: RELINK_STILL_BLOCKED_LOG }]]);
  });

  it.each([['another login', 'login-b'], ['record out of scope', null]])('%s → no line', async (_name, current) => {
    expect(await run(current)).toEqual({ stillBlocked: false });
    expect(warn).not.toHaveBeenCalled();
  });

  it('the alert policy filters by this same line', () => {
    const policy = readFileSync(join(__dirname, '../../../../../../terraform/environments/prd/worker_relink_alerts.tf'), 'utf8');
    expect(policy).toContain(`jsonPayload.msg=\\"${RELINK_STILL_BLOCKED_LOG}\\"`);
  });
});
