import { IWorkerRepository } from '../ports/IWorkerRepository';
import type { ActorContext } from '@shared/audit/actorSource';

export type UpdateWorkerTestFlagResult = { isTest: boolean; waiverGranted: boolean };

/**
 * Marks/unmarks a worker as a test account.
 *
 * Marking also records the phone-verification waiver (a test account never gets an OTP, so it could never verify
 * its phone). When the waiver is newly granted, the status is recalculated right away: a worker whose ONLY missing
 * item was `phone_unverified` becomes REGISTERED now, not on its next save.
 *
 * Returns null when no worker with that id exists.
 * Authorization (`worker:write`) is enforced at the route layer (PermissionMiddleware).
 */
export class UpdateWorkerTestFlagUseCase {
  constructor(private readonly workerRepository: IWorkerRepository) {}

  async execute(workerId: string, isTest: boolean, actor?: ActorContext | null): Promise<UpdateWorkerTestFlagResult | null> {
    const result = await this.workerRepository.updateTestFlag(workerId, isTest, actor);
    if (result?.waiverGranted) {
      await this.workerRepository.recalculateStatus(workerId, { flow: 'TEST_FIXTURE', actor: actor ?? undefined });
    }
    return result;
  }
}
