import {
  isWindowClosed,
  sameRequest,
  statusOf,
  ShiftChangeAlreadyDecidedError,
  ShiftChangeConflictError,
  ShiftChangeLapsedError,
  ShiftChangeNotFoundError,
  ShiftChangeOccurrenceUnknownError,
  ShiftChangeWindowClosedError,
  type ShiftChangeStateInput,
} from '../shiftChangeRequest';

const startsAt = new Date('2030-01-10T12:00:00Z');
const before = new Date('2030-01-10T11:59:59.999Z');
const after = new Date('2030-01-10T12:00:00.001Z');
const base: ShiftChangeStateInput = { decision: null, replacedAt: null, startsAt, stillHers: true, now: before };
const lapsed = (lapsedCause: string) => ({ status: 'LAPSED', lapsedCause });

describe('statusOf', () => {
  it.each(['RELEASED', 'DECLINED'] as const)('%s wins over a started shift that is no longer hers', (decision) => {
    expect(statusOf({ ...base, decision, stillHers: false, now: after })).toEqual({ status: decision, lapsedCause: null });
  });

  it('REPLACED wins over SHIFT_STARTED and SHIFT_NO_LONGER_HERS', () => {
    expect(statusOf({ ...base, replacedAt: before, stillHers: false, now: after })).toEqual(lapsed('REPLACED'));
  });

  it('SHIFT_STARTED at the exact start instant', () => {
    expect(statusOf({ ...base, now: startsAt })).toEqual(lapsed('SHIFT_STARTED'));
  });

  it('SHIFT_STARTED wins over SHIFT_NO_LONGER_HERS', () => {
    expect(statusOf({ ...base, stillHers: false, now: after })).toEqual(lapsed('SHIFT_STARTED'));
  });

  it('OPEN one millisecond before the start', () => {
    expect(statusOf(base)).toEqual({ status: 'OPEN', lapsedCause: null });
  });

  it('lapses when the shift leaves her itinerary and reopens when it comes back', () => {
    expect(statusOf({ ...base, stillHers: false })).toEqual(lapsed('SHIFT_NO_LONGER_HERS'));
    expect(statusOf({ ...base, stillHers: true })).toEqual({ status: 'OPEN', lapsedCause: null });
  });

  it('a replaced request stays LAPSED even if the shift comes back', () => {
    expect(statusOf({ ...base, replacedAt: before, stillHers: true })).toEqual(lapsed('REPLACED'));
  });
});

describe('isWindowClosed', () => {
  it.each([
    ['asked before, delivered before', before, before, false],
    ['asked before, delivered after the start', before, after, false],
    ['asked at the start instant', startsAt, after, true],
    ['asked after the start', after, after, true],
    ['device clock ahead, server still before the start', after, before, false],
  ])('%s', (_name, submitted, now, closed) => {
    expect(isWindowClosed(submitted, now, startsAt)).toBe(closed);
  });
});

describe('sameRequest', () => {
  const stored = { occurrenceIds: ['occ-canonical', 'occ-absorbed'], kind: 'CANCEL' as const };

  it('matches the occurrence id of any of her accounts', () => {
    expect(sameRequest({ occurrenceId: 'occ-canonical', kind: 'CANCEL' }, stored)).toBe(true);
    expect(sameRequest({ occurrenceId: 'occ-absorbed', kind: 'CANCEL' }, stored)).toBe(true);
  });

  it('differs on another shift or another kind', () => {
    expect(sameRequest({ occurrenceId: 'occ-other', kind: 'CANCEL' }, stored)).toBe(false);
    expect(sameRequest({ occurrenceId: 'occ-canonical', kind: 'TIME' }, stored)).toBe(false);
  });
});

describe('named errors', () => {
  it.each([
    ShiftChangeConflictError,
    ShiftChangeOccurrenceUnknownError,
    ShiftChangeWindowClosedError,
    ShiftChangeNotFoundError,
    ShiftChangeAlreadyDecidedError,
    ShiftChangeLapsedError,
  ])('%p carries its own name and only the request id', (ErrorClass) => {
    const error = new ErrorClass('req-1');
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe(ErrorClass.name);
    expect(error.requestId).toBe('req-1');
    expect(error.message).toBe(`${ErrorClass.name}: req-1`);
  });
});
