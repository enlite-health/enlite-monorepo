/**
 * WorkerNotice — a notice as the caregiver's app receives it (spec 133, B3). The stored row is only "she was told of this subject, at this
 * time"; everything shown comes in `facts`, read from the owners at that moment. No title or text: the app writes them, in es and pt-BR.
 */
import type { DocumentExpiry, DocumentExpiryStatus } from './WorkerDocExpiry';

export type NoticeDocumentType = 'criminal_record' | 'liability_insurance' | 'professional_registration';
export type NoticeSubject =
  | { kind: 'SHIFT_CHANGED'; serviceId: string; weekday: number | null; onDate: string | null }
  | { kind: 'DOCUMENT_EXPIRING'; documentType: NoticeDocumentType; documentExpiresOn: string }
  | { kind: 'SHIFT_REQUEST_ANSWERED'; shiftRequestId: string };
export interface StoredWorkerNotice { id: string; occurredAt: Date; read: boolean; subject: NoticeSubject }

/** What identifies the version of a notice she had on screen. */
export interface NoticeVersion { id: string; occurredAt: Date }

export interface NoticeShiftTime { startsAt: string; endsAt: string; validFrom: string; validTo: string | null }
export interface NoticeFacts {
  /** By contracted service. */
  patientFirstNames: ReadonlyMap<string, string>;
  /** By `shiftKey`. Missing = she has no shift there. */
  times: ReadonlyMap<string, readonly NoticeShiftTime[]>;
  requests: ReadonlyMap<string, { serviceId: string; onDate: string; startsAt: string; endsAt: string; decision: 'RELEASED' | 'DECLINED' }>;
  documents: Partial<Record<NoticeDocumentType, DocumentExpiry>>;
}

export interface WorkerNoticeItem {
  id: string;
  kind: NoticeSubject['kind'];
  occurred_at: string;
  read: boolean;
  shift?: {
    patient_first_name: string; weekday: number | null; on_date: string | null;
    times: Array<{ starts_at: string; ends_at: string; valid_from: string; valid_to: string | null }>;
  };
  document?: { type: NoticeDocumentType; expires_on: string; status: DocumentExpiryStatus };
  shift_request?: { patient_first_name: string; on_date: string; starts_at: string; ends_at: string; decision: 'RELEASED' | 'DECLINED' };
}

export const shiftKey = (s: { serviceId: string; weekday: number | null; onDate: string | null }): string => `${s.serviceId}|${s.weekday ?? s.onDate}`;

function firstNameOf(facts: NoticeFacts, serviceId: string): string {
  const name = facts.patientFirstNames.get(serviceId);
  if (name === undefined) throw new Error('worker_notice_service_not_readable'); // the key guarantees the row: a hole is a failure, not an empty name
  return name;
}

/** The part of the item that depends on the kind; `null` = nothing to show any more. */
function detailOf(subject: NoticeSubject, facts: NoticeFacts): Partial<WorkerNoticeItem> | null {
  switch (subject.kind) {
    case 'SHIFT_CHANGED':
      return {
        shift: {
          patient_first_name: firstNameOf(facts, subject.serviceId), weekday: subject.weekday, on_date: subject.onDate,
          times: (facts.times.get(shiftKey(subject)) ?? []).map((t) => ({ starts_at: t.startsAt, ends_at: t.endsAt, valid_from: t.validFrom, valid_to: t.validTo })),
        },
      };
    case 'DOCUMENT_EXPIRING': {
      const live = facts.documents[subject.documentType];
      if (live?.expiresOn !== subject.documentExpiresOn) return null; // renewed, or sent again and waiting for validation
      return { document: { type: subject.documentType, expires_on: live.expiresOn, status: live.status } };
    }
    case 'SHIFT_REQUEST_ANSWERED': {
      const r = facts.requests.get(subject.shiftRequestId);
      if (!r) throw new Error('worker_notice_request_not_readable');
      return { shift_request: { patient_first_name: firstNameOf(facts, r.serviceId), on_date: r.onDate, starts_at: r.startsAt, ends_at: r.endsAt, decision: r.decision } };
    }
  }
}

export function noticeItems(stored: readonly StoredWorkerNotice[], facts: NoticeFacts): WorkerNoticeItem[] {
  return stored.flatMap(({ id, occurredAt, read, subject }) => {
    const detail = detailOf(subject, facts);
    return detail ? [{ id, kind: subject.kind, occurred_at: occurredAt.toISOString(), read, ...detail }] : [];
  });
}
