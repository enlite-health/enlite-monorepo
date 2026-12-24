import { noticeItems, shiftKey, type NoticeFacts, type NoticeSubject, type StoredWorkerNotice } from '../WorkerNotice';

const AT = new Date('2026-12-23T12:00:00.123Z');
const stored = (subject: NoticeSubject): StoredWorkerNotice[] => [{ id: 'n1', occurredAt: AT, read: false, subject }];
const base = { id: 'n1', occurred_at: '2026-12-23T12:00:00.123Z', read: false };
const facts = (over: Partial<NoticeFacts> = {}): NoticeFacts =>
  ({ patientFirstNames: new Map([['s1', 'Itinerario']]), times: new Map(), requests: new Map(), documents: {}, ...over });
const weekly: NoticeSubject = { kind: 'SHIFT_CHANGED', serviceId: 's1', weekday: 0, onDate: null };
const document: NoticeSubject = { kind: 'DOCUMENT_EXPIRING', documentType: 'criminal_record', documentExpiresOn: '2027-01-10' };

it('a shift shows the times of now; no time means she is not there any more', () => {
  const times = new Map([[shiftKey({ serviceId: 's1', weekday: 0, onDate: null }), [{ startsAt: '08:00', endsAt: '12:00', validFrom: '2026-12-27', validTo: null }]]]);
  expect(noticeItems(stored(weekly), facts({ times }))).toEqual([{ ...base, kind: 'SHIFT_CHANGED', shift: {
    patient_first_name: 'Itinerario', weekday: 0, on_date: null, times: [{ starts_at: '08:00', ends_at: '12:00', valid_from: '2026-12-27', valid_to: null }] } }]);
  expect(noticeItems(stored(weekly), facts())[0].shift?.times).toEqual([]);
});

it('a document disappears once its date is no longer the one of the notice, or it waits for validation', () => {
  const live = (expiresOn: string) => facts({ documents: { criminal_record: { expiresOn, status: 'EXPIRING_SOON' } } });
  expect(noticeItems(stored(document), live('2027-01-10'))).toEqual([{ ...base, kind: 'DOCUMENT_EXPIRING', document: { type: 'criminal_record', expires_on: '2027-01-10', status: 'EXPIRING_SOON' } }]);
  expect(noticeItems(stored(document), live('2028-01-10'))).toEqual([]);
  expect(noticeItems(stored(document), facts())).toEqual([]);
});

it('a fact that could not be read is a failure, never an empty name', () => {
  expect(() => noticeItems(stored(weekly), facts({ patientFirstNames: new Map() }))).toThrow('worker_notice_service_not_readable');
  expect(() => noticeItems(stored({ kind: 'SHIFT_REQUEST_ANSWERED', shiftRequestId: 'r1' }), facts())).toThrow('worker_notice_request_not_readable');
});
