/**
 * MarkWorkerNoticesReadUseCase — one notice, or the ones on screen (spec 133, B3). The app sends which version it was showing: what changed
 * or was born since then stays unread, so reading never hides what she has not seen.
 */
import type { NoticeVersion } from '../domain/WorkerNotice';
import type { RunInTransaction, WorkerNoticePort } from './ports/WorkerNoticePorts';
import { activeWorkerIdOf } from './WorkerNoticeAccount';

/** Unknown, or of someone else: the same answer, so it does not tell that the notice exists. */
export class NoticeNotFoundError extends Error {
  constructor() {
    super('notice not found');
    this.name = 'NoticeNotFoundError';
  }
}

export class MarkWorkerNoticesReadUseCase<Tx> {
  constructor(
    private readonly notices: Pick<WorkerNoticePort<Tx>, 'accountOf' | 'exists' | 'markRead'>,
    private readonly runInTransaction: RunInTransaction<Tx>,
  ) {}

  one({ uid, notice }: { uid: string; notice: NoticeVersion }): Promise<number> {
    return this.runInTransaction(async (tx) => {
      const workerId = await activeWorkerIdOf(this.notices, tx, uid);
      if (!(await this.notices.exists(tx, workerId, notice.id))) throw new NoticeNotFoundError();
      return this.notices.markRead(tx, workerId, [notice]);
    });
  }

  many({ uid, notices }: { uid: string; notices: readonly NoticeVersion[] }): Promise<number> {
    return this.runInTransaction(async (tx) => this.notices.markRead(tx, await activeWorkerIdOf(this.notices, tx, uid), notices));
  }
}
