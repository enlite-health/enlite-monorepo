import { CloudTasksClient } from '@shared/events/CloudTasksClient';
import { resourceIdHash } from '@shared/audit/resourceAccessLog';
import type { RelinkBlock, RelinkCheckScheduler } from '../ports/RelinkBlockPorts';

export const RELINK_CHECK_QUEUE = 'worker-relink-checks';
export const RELINK_CHECK_URL = '/api/internal/workers/relink-check';
const CHECK_AFTER_MS = 24 * 60 * 60 * 1000;
const GRPC_ALREADY_EXISTS = 6;

/** The task name comes from the block, so the person trying again does not book a second check. Hashes only: the name goes to the log. */
export class CloudTasksRelinkCheckScheduler implements RelinkCheckScheduler {
  constructor(private readonly client: Pick<CloudTasksClient, 'schedule'> = new CloudTasksClient()) {}

  async schedule({ workerId, loginHash }: RelinkBlock): Promise<void> {
    try {
      await this.client.schedule({
        queue: RELINK_CHECK_QUEUE,
        url: RELINK_CHECK_URL,
        body: { workerId, loginHash },
        scheduleTime: new Date(Date.now() + CHECK_AFTER_MS).toISOString(),
        taskId: `relink-${resourceIdHash(workerId)}-${loginHash}`,
      });
    } catch (err) {
      if ((err as { code?: unknown }).code !== GRPC_ALREADY_EXISTS) throw err;
    }
  }
}
