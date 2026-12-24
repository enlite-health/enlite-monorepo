const reportError = jest.fn();
jest.mock('@shared/logging', () => ({ ...jest.requireActual('@shared/logging'), reportError: (...a: unknown[]) => reportError(...a) }));

import { DailyWorkerNoticesUseCase } from '../DailyWorkerNoticesUseCase';
import type { DailyNoticePort, ExpiringDocumentCandidate } from '../ports/WorkerNoticePorts';

const NOW = new Date('2026-12-23T09:00:00Z'); // 23/12 in Buenos Aires
const validated = { criminal_record: { validatedBy: 'e2e', validatedAt: '2026-01-01T00:00:00Z' } };
const person = (workerId: string, criminalRecordExpiry: string, validations: ExpiringDocumentCandidate['validations'] = validated): ExpiringDocumentCandidate =>
  ({ workerId, dates: { criminalRecordExpiry, insuranceExpiry: null, professionalRegExpiry: null }, validations });

function port(over: Partial<jest.Mocked<DailyNoticePort>> = {}): jest.Mocked<DailyNoticePort> {
  return { documentCandidates: jest.fn().mockResolvedValue([]), noticeDocument: jest.fn().mockResolvedValue(true), discardExpired: jest.fn().mockResolvedValue(0), ...over };
}
beforeEach(() => reportError.mockClear());

it('tells only of what is validated and expires in fewer than 30 days', async () => {
  const p = port({ documentCandidates: jest.fn().mockResolvedValue([
    person('29-days', '2027-01-21'), person('30-days', '2027-01-22'), person('today', '2026-12-23'), person('expired', '2026-12-22'), person('not-validated', '2027-01-01', {}),
  ]) });
  await expect(new DailyWorkerNoticesUseCase(p).execute({ now: NOW })).resolves.toEqual({ documentNotices: 2, noticesDiscarded: 0, noticeFailures: 0 });
  expect(p.documentCandidates).toHaveBeenCalledWith('2026-12-23', '2027-01-22');
  expect(p.noticeDocument.mock.calls).toEqual([['29-days', 'criminal_record', '2027-01-21'], ['today', 'criminal_record', '2026-12-23']]);
});

it('counts only what is new: the same expiry date is told once', async () => {
  const p = port({ documentCandidates: jest.fn().mockResolvedValue([person('a', '2027-01-01')]), noticeDocument: jest.fn().mockResolvedValue(false) });
  expect((await new DailyWorkerNoticesUseCase(p).execute({ now: NOW })).documentNotices).toBe(0);
});

it('the failure of one person is counted and reported, and stops neither the others nor the discard', async () => {
  const p = port({
    documentCandidates: jest.fn().mockResolvedValue([person('a', '2027-01-01'), person('b', '2027-01-01')]),
    noticeDocument: jest.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue(true),
    discardExpired: jest.fn().mockResolvedValue(3),
  });
  await expect(new DailyWorkerNoticesUseCase(p).execute({ now: NOW })).resolves.toEqual({ documentNotices: 1, noticesDiscarded: 3, noticeFailures: 1 });
  expect(reportError).toHaveBeenCalledTimes(1);
  expect(reportError.mock.calls[0][1]).toEqual({ source: 'DailyWorkerNoticesUseCase:document', workerId: 'a' });
});

it('never throws, not even with the database down: the routine that calls it goes on', async () => {
  const down = () => jest.fn().mockRejectedValue(new Error('down'));
  await expect(new DailyWorkerNoticesUseCase(port({ documentCandidates: down(), discardExpired: down() })).execute({ now: NOW }))
    .resolves.toEqual({ documentNotices: 0, noticesDiscarded: 0, noticeFailures: 2 });
});
