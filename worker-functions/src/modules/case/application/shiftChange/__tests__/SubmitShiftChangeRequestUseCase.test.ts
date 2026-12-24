/** Races and foreign ids that HTTP cannot force on demand (spec 133, B2, W4). The rest is proved by shift-change-requests-api.e2e.test.ts. */
import type { PoolClient } from 'pg';
import {
  ConcurrentShiftChangeError, DuplicateShiftChangeIdError,
  type CaregiverItineraryPort, type NewShiftChangeRequest, type StoredShiftChangeRequest,
} from '../../ports/ShiftChangeRequestPort';
import { ShiftChangeConflictError, ShiftChangeWindowClosedError } from '../../../domain/shiftChangeRequest';
import { SubmitShiftChangeRequestUseCase } from '../SubmitShiftChangeRequestUseCase';

const STARTS_AT = new Date('2027-01-04T11:00:00Z');
const BEFORE = new Date('2027-01-04T10:59:59Z');
const itinerary: CaregiverItineraryPort = {
  accountIdsOf: async () => ['live', 'absorbed'],
  windowOf: async () => ({ from: '2026-12-01', to: '2027-01-18', shifts: [{ slotId: 'slot', onDate: '2027-01-04', startsAt: STARTS_AT }] }),
  occurrenceIdOf: (slotId, onDate, workerId) => `${slotId}|${onDate}|${workerId}`,
};
const input = {
  uid: 'uid', requestId: 'req', occurrenceId: 'slot|2027-01-04|live', kind: 'CANCEL' as const,
  deviceSubmittedAt: BEFORE, appVersion: '1.2.3', now: BEFORE, today: '2027-01-04',
};
const stored = (over: Partial<StoredShiftChangeRequest> = {}): StoredShiftChangeRequest => ({
  id: 'req', workerId: 'live', slotId: 'slot', onDate: '2027-01-04', kind: 'CANCEL', deviceSubmittedAt: BEFORE, appVersion: '1.2.3',
  startsAt: STARTS_AT, receivedAt: BEFORE, decision: null, decidedAt: null, absenceId: null, replacedAt: null, ...over,
});

/** `outcomes[i]` is what the i-th insert throws; `found[i]` is what the i-th read returns. */
function build(outcomes: Array<Error | null>, found: Array<StoredShiftChangeRequest | null> = []) {
  const inserted: Array<{ request: NewShiftChangeRequest; accounts: readonly string[] }> = [];
  let transactions = 0;
  let reads = 0;
  const useCase = new SubmitShiftChangeRequestUseCase(
    {
      findById: async () => found[reads++] ?? null,
      replaceAndInsert: async (_client, request, accounts) => {
        inserted.push({ request, accounts });
        const failure = outcomes[inserted.length - 1];
        if (failure) throw failure;
      },
    },
    itinerary,
    async (work) => { transactions += 1; return work({} as PoolClient); },
  );
  return { useCase, inserted, transactions: () => transactions };
}

const duplicate = () => new DuplicateShiftChangeIdError('req');
const concurrent = () => new ConcurrentShiftChangeError('req');

it('a twin with the same id commits first: a new transaction reads it and answers as a resend', async () => {
  const s = build([duplicate()], [null, stored()]);
  await expect(s.useCase.execute(input)).resolves.toBe('replayed');
  expect([s.transactions(), s.inserted.length]).toEqual([2, 1]);
});

it('the id exists and stays invisible to her: conflict, never an endless retry', async () => {
  const s = build([duplicate(), duplicate()]);
  await expect(s.useCase.execute(input)).rejects.toBeInstanceOf(ShiftChangeConflictError);
  expect(s.transactions()).toBe(2);
});

it('another request for the same shift commits first: one retry, then the failure goes up', async () => {
  await expect(build([concurrent()]).useCase.execute(input)).resolves.toBe('created');
  const s = build([concurrent(), concurrent()]);
  await expect(s.useCase.execute(input)).rejects.toBeInstanceOf(ConcurrentShiftChangeError);
  expect(s.transactions()).toBe(2);
});

it('both races in a row do not turn her own request into a conflict', async () => {
  const s = build([concurrent(), duplicate()], [null, null, stored()]);
  await expect(s.useCase.execute(input)).resolves.toBe('replayed');
});

it('writes on the live account and replaces across all of her accounts, even with the occurrence id of the absorbed one', async () => {
  const s = build([]);
  await expect(s.useCase.execute({ ...input, occurrenceId: 'slot|2027-01-04|absorbed' })).resolves.toBe('created');
  expect(s.inserted).toEqual([{
    request: { id: 'req', workerId: 'live', slotId: 'slot', onDate: '2027-01-04', kind: 'CANCEL', deviceSubmittedAt: BEFORE, appVersion: '1.2.3' },
    accounts: ['live', 'absorbed'],
  }]);
});

it.each([
  ['another kind', { kind: 'TIME' as const }],
  ['another shift', { onDate: '2027-01-11' }],
  ['another person', { workerId: 'someone-else' }],
])('known id with %s: conflict and nothing written', async (_name, over) => {
  const s = build([], [stored(over)]);
  await expect(s.useCase.execute(input)).rejects.toBeInstanceOf(ShiftChangeConflictError);
  expect(s.inserted).toEqual([]);
});

it('a known id answers before the deadline is looked at; a new one asked at the start is refused', async () => {
  const late = { ...input, deviceSubmittedAt: STARTS_AT, now: STARTS_AT };
  await expect(build([], [stored()]).useCase.execute(late)).resolves.toBe('replayed');
  await expect(build([]).useCase.execute(late)).rejects.toBeInstanceOf(ShiftChangeWindowClosedError);
});
