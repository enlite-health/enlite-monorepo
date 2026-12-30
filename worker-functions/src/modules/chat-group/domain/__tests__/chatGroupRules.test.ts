import { PATIENT_STATUSES } from '@modules/case/domain/enums/PatientStatus';
import { actionForStatus, desiredParticipants, isInItinerary, planParticipantOrders, wasEverServed } from '../chatGroupRules';

describe('actionForStatus', () => {
  it.each(['SOLICITANTE', 'ADMISSION', 'PENDING_ADMISSION'])('admission funnel %s does nothing', (status) => {
    expect(actionForStatus(status)).toBe('NONE');
  });

  it.each(['ALTA', 'DISCHARGED'])('terminal %s closes', (status) => {
    expect(actionForStatus(status)).toBe('CLOSE');
  });

  it.each(['ACTIVE', 'ON_HOLD', 'SEARCHING', 'REPLACEMENT', 'SUSPENDED'])('%s syncs', (status) => {
    expect(actionForStatus(status)).toBe('SYNC');
  });

  it('classifies every canonical status, and ignores one outside the vocabulary or absent', () => {
    expect(PATIENT_STATUSES.map(actionForStatus)).not.toContain(undefined);
    expect(actionForStatus('DISCONTINUED')).toBe('NONE');
    expect(actionForStatus('toString')).toBe('NONE');
    expect(actionForStatus(null)).toBe('NONE');
  });
});

describe('wasEverServed', () => {
  it('is true only with a non-terminal clinical state in the history', () => {
    expect(wasEverServed(['ADMISSION', 'SEARCHING', 'ALTA'])).toBe(true);
    expect(wasEverServed(['ADMISSION', 'ALTA', 'DISCHARGED'])).toBe(false);
    expect(wasEverServed([])).toBe(false);
  });
});

describe('isInItinerary', () => {
  const today = '2026-12-29';
  it.each([
    ['ACTIVE', null, true],
    ['ACTIVE', '2026-12-28', false],
    ['ACTIVE', '2026-12-29', true],
    ['ACTIVE', '2026-12-30', true],
    ['ENDED', '2026-12-30', false],
    ['CANCELLED', null, false],
  ])('%s until %s -> %s', (status, validTo, expected) => {
    expect(isInItinerary({ status, validTo }, today)).toBe(expected);
  });
});

describe('desiredParticipants', () => {
  it('gives staff to a person who is in both sets', () => {
    expect([...desiredParticipants(['p1', 'p2'], ['p2', 'p3'])]).toEqual([['p1', 'member'], ['p2', 'staff'], ['p3', 'staff']]);
  });
});

describe('planParticipantOrders', () => {
  it('adds the missing, removes the extra and replaces a changed role', () => {
    const desired = desiredParticipants(['new', 'kept'], ['promoted']);
    const current = [
      { personId: 'kept', role: 'member' as const },
      { personId: 'promoted', role: 'member' as const },
      { personId: 'gone', role: 'staff' as const },
    ];
    expect(planParticipantOrders(desired, current)).toEqual({
      remove: ['promoted', 'gone'],
      add: [{ personId: 'new', role: 'member' }, { personId: 'promoted', role: 'staff' }],
    });
  });

  it('orders nothing when the group already matches', () => {
    expect(planParticipantOrders(desiredParticipants(['a'], []), [{ personId: 'a', role: 'member' }])).toEqual({ remove: [], add: [] });
  });
});
