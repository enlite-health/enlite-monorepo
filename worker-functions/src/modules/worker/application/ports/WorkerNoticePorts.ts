/** Ports of the caregiver's notices (spec 133, B3). `Tx` is the open transaction: the use cases carry it and never look inside. */
import type { NoticeFacts, NoticeVersion, StoredWorkerNotice } from '../../domain/WorkerNotice';
import type { DocumentValidations } from '../../domain/WorkerDocuments';
import type { WorkerDocExpiryDates } from '../../domain/WorkerDocExpiry';

export type RunInTransaction<Tx> = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;

export interface WorkerNoticePort<Tx> {
  /** The live account behind the token, after any merge. `null` = no account. */
  accountOf(tx: Tx, authUid: string): Promise<{ id: string; status: string } | null>;
  /** Her notices, newest first, up to 200. */
  list(tx: Tx, workerId: string): Promise<StoredWorkerNotice[]>;
  exists(tx: Tx, workerId: string, noticeId: string): Promise<boolean>;
  /** Marks only what is hers and has not changed since `occurredAt`. Returns how many. */
  markRead(tx: Tx, workerId: string, versions: readonly NoticeVersion[]): Promise<number>;
  documentsOf(tx: Tx, workerId: string): Promise<{ dates: WorkerDocExpiryDates; validations: DocumentValidations } | null>;
}

/** What the itinerary knows about the shifts of the notices. */
export interface NoticeShiftPort<Tx> {
  patientFirstNames(tx: Tx, serviceIds: readonly string[]): Promise<NoticeFacts['patientFirstNames']>;
  weeklyTimes(tx: Tx, workerId: string, serviceIds: readonly string[], today: string): Promise<NoticeFacts['times']>;
  timesOnDates(tx: Tx, workerId: string, days: ReadonlyArray<{ serviceId: string; onDate: string }>): Promise<NoticeFacts['times']>;
  answeredRequests(tx: Tx, requestIds: readonly string[]): Promise<NoticeFacts['requests']>;
}

export interface ExpiringDocumentCandidate { workerId: string; dates: WorkerDocExpiryDates; validations: DocumentValidations }

export interface DailyNoticePort {
  /** Live accounts, not disabled, with some expiry date in [today, until]. */
  documentCandidates(today: string, until: string): Promise<ExpiringDocumentCandidate[]>;
  /** `false` = she had already been told of this expiry date. */
  noticeDocument(workerId: string, documentType: string, expiresOn: string): Promise<boolean>;
  discardExpired(): Promise<number>;
}
