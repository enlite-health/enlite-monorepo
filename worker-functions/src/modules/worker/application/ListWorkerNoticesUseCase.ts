/** ListWorkerNoticesUseCase — `GET /api/workers/me/notices` (spec 133, B3): her notices, with everything shown read from its owner now. */
import { documentExpiryOf } from '../domain/WorkerDocExpiry';
import { noticeItems, type NoticeSubject, type WorkerNoticeItem } from '../domain/WorkerNotice';
import type { NoticeShiftPort, RunInTransaction, WorkerNoticePort } from './ports/WorkerNoticePorts';
import { activeWorkerIdOf } from './WorkerNoticeAccount';

const unique = (values: readonly string[]): string[] => [...new Set(values)];

export class ListWorkerNoticesUseCase<Tx> {
  constructor(
    private readonly notices: WorkerNoticePort<Tx>,
    private readonly shifts: NoticeShiftPort<Tx>,
    private readonly runInTransaction: RunInTransaction<Tx>,
  ) {}

  execute({ uid, today }: { uid: string; today: string }): Promise<WorkerNoticeItem[]> {
    return this.runInTransaction(async (tx) => {
      const workerId = await activeWorkerIdOf(this.notices, tx, uid);
      const stored = await this.notices.list(tx, workerId);
      const of = <K extends NoticeSubject['kind']>(kind: K) =>
        stored.map((n) => n.subject).filter((s): s is Extract<NoticeSubject, { kind: K }> => s.kind === kind);

      const changed = of('SHIFT_CHANGED');
      const weekly = changed.filter((s) => s.weekday !== null);
      const dated = changed.flatMap((s) => (s.onDate === null ? [] : [{ serviceId: s.serviceId, onDate: s.onDate }]));
      const requests = await this.shifts.answeredRequests(tx, of('SHIFT_REQUEST_ANSWERED').map((s) => s.shiftRequestId));
      const names = await this.shifts.patientFirstNames(tx, unique([...changed, ...requests.values()].map((s) => s.serviceId)));
      const byWeekday = await this.shifts.weeklyTimes(tx, workerId, unique(weekly.map((s) => s.serviceId)), today);
      const byDate = await this.shifts.timesOnDates(tx, workerId, dated);
      const documents = of('DOCUMENT_EXPIRING').length > 0 ? await this.notices.documentsOf(tx, workerId) : null;
      return noticeItems(stored, {
        patientFirstNames: names, times: new Map([...byWeekday, ...byDate]), requests,
        documents: documentExpiryOf(documents?.dates, documents?.validations, today),
      });
    });
  }
}
