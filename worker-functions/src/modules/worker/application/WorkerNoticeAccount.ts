/** The account whose notices are read or marked: only from the token, never from what the app sends (spec 133, B3). */
import type { WorkerNoticePort } from './ports/WorkerNoticePorts';

export class NoticeAccountInactiveError extends Error {
  constructor() {
    super('account inactive');
    this.name = 'NoticeAccountInactiveError';
  }
}

/** No account, or a disabled one, is refused in the three routes, as in the itinerary. */
export async function activeWorkerIdOf<Tx>(notices: Pick<WorkerNoticePort<Tx>, 'accountOf'>, tx: Tx, authUid: string): Promise<string> {
  const account = await notices.accountOf(tx, authUid);
  if (!account || account.status === 'DISABLED') throw new NoticeAccountInactiveError();
  return account.id;
}
