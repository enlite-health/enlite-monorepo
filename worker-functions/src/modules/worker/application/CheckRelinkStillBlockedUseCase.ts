import { logger } from '@shared/logging';
import { resourceIdHash } from '@shared/audit/resourceAccessLog';
import type { RelinkBlock, RelinkBlockReader } from '../ports/RelinkBlockPorts';

/** Log line the alert policy matches (terraform/environments/prd/worker_relink_alerts.tf). Rename both together. */
export const RELINK_STILL_BLOCKED_LOG = 'worker_relink_still_blocked_24h';

/**
 * Runs 24 h after a person was refused for an unverified e-mail. The record still having the same login means nobody got in:
 * the person is stuck and the team has to know. Entering by any path (verified e-mail, OTP, merge) changes the login.
 */
export class CheckRelinkStillBlockedUseCase {
  constructor(private readonly reader: RelinkBlockReader) {}

  async execute({ workerId, loginHash }: RelinkBlock): Promise<{ stillBlocked: boolean }> {
    const login = await this.reader.currentLogin(workerId);
    const stillBlocked = login !== null && resourceIdHash(login) === loginHash;
    if (stillBlocked) {
      logger.child({ source: 'CheckRelinkStillBlockedUseCase', workerIdHash: resourceIdHash(workerId) }).warn({ msg: RELINK_STILL_BLOCKED_LOG });
    }
    return { stillBlocked };
  }
}
