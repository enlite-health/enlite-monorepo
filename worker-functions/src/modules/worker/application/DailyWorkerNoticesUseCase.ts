/**
 * DailyWorkerNoticesUseCase — once a day (spec 133, B3): notice of each document about to expire, then discard of the notices past the
 * retention. "About to expire" has one owner, `documentExpiryOf`: no comparison of dates here. Safe to call again on the same day.
 * A failure is reported and counted, never thrown: one person does not stop the others, nor this step the routine that calls it.
 */
import { addDaysToDateString } from '@modules/case/domain/itineraryEvents';
import { operationDateOf } from '@shared/locale/operationDate';
import { reportError, toSafeError } from '@shared/logging';
import { documentExpiryOf, EXPIRING_SOON_DAYS } from '../domain/WorkerDocExpiry';
import type { DailyNoticePort } from './ports/WorkerNoticePorts';

export type DailyWorkerNoticesResult = Record<'documentNotices' | 'noticesDiscarded' | 'noticeFailures', number>;

export class DailyWorkerNoticesUseCase {
  constructor(private readonly notices: DailyNoticePort) {}

  async execute({ now }: { now: Date }): Promise<DailyWorkerNoticesResult> {
    const today = operationDateOf('AR', now);
    let noticeFailures = 0;
    const attempt = async <T>(op: string, fallback: T, fn: () => Promise<T>, workerId?: string): Promise<T> => {
      try {
        return await fn();
      } catch (err) {
        noticeFailures += 1;
        reportError(toSafeError(err), { source: `DailyWorkerNoticesUseCase:${op}`, ...(workerId && { workerId }) });
        return fallback;
      }
    };

    let documentNotices = 0;
    const candidates = await attempt('candidates', [], () => this.notices.documentCandidates(today, addDaysToDateString(today, EXPIRING_SOON_DAYS)));
    for (const { workerId, dates, validations } of candidates) {
      for (const [type, expiry] of Object.entries(documentExpiryOf(dates, validations, today))) {
        if (expiry.status !== 'EXPIRING_SOON') continue;
        if (await attempt('document', false, () => this.notices.noticeDocument(workerId, type, expiry.expiresOn), workerId)) documentNotices += 1;
      }
    }
    const noticesDiscarded = await attempt('discard', 0, () => this.notices.discardExpired());
    return { documentNotices, noticesDiscarded, noticeFailures };
  }
}
