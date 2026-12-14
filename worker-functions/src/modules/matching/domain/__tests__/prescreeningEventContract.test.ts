import {
  PRESCREENING_EVENT_TYPES, PRESCREENING_EVENT_SOURCES, PRESCREENING_EVENT_VERDICTS, PRESCREENING_EVENT_OUTCOMES, matchScoreOf, toFunnelInput,
  type PrescreeningServiceEvent,
} from '../prescreeningEventContract';

const base: PrescreeningServiceEvent = {
  eventId: '11111111-1111-4111-8111-111111111101', type: 'ANALYZED', sessionId: '11111111-1111-4111-8111-111111111102',
  workerId: '11111111-1111-4111-8111-111111111103', jobPostingId: '11111111-1111-4111-8111-111111111104',
  verdict: 'QUALIFIED', score: 7.5, source: 'engine', occurredAt: '2026-01-01T10:00:00Z',
};

describe('prescreeningEventContract', () => {
  it('6 tipos, sem STATUS_CHANGED', () => {
    expect(PRESCREENING_EVENT_TYPES).toHaveLength(6);
    expect(PRESCREENING_EVENT_TYPES).not.toContain('STATUS_CHANGED');
  });
  it('5 vereditos', () => expect(PRESCREENING_EVENT_VERDICTS).toHaveLength(5));
  it('13 desfechos distintos, com SKIPPED_STALE_EVENT e SKIPPED_WITHDRAWN e sem JOB_POSTING_EVENT', () => {
    expect(new Set(PRESCREENING_EVENT_OUTCOMES).size).toBe(13);
    expect(PRESCREENING_EVENT_OUTCOMES).toEqual(expect.arrayContaining(['SKIPPED_STALE_EVENT', 'SKIPPED_WITHDRAWN']));
    expect(PRESCREENING_EVENT_OUTCOMES).not.toContain('JOB_POSTING_EVENT');
  });
  it('toFunnelInput engine ANALYZED/QUALIFIED', () => {
    expect(toFunnelInput(base)).toStrictEqual({ subtype: 'ANALYZED', data: { response: { statusLabel: 'QUALIFIED' } } });
  });
  it('3 origens: engine, timer, worker, sem human', () => {
    expect([...PRESCREENING_EVENT_SOURCES]).toEqual(['engine', 'timer', 'worker']);
    expect(PRESCREENING_EVENT_SOURCES).not.toContain('human');
  });
  it('matchScoreOf(7.5) = 75 e matchScoreOf(null) = null (sem nota não é 0, D-21)', () => {
    expect(matchScoreOf(7.5)).toBe(75);
    expect(matchScoreOf(null)).toBeNull();
  });
  it('matchScoreOf(10) = 100', () => expect(matchScoreOf(10)).toBe(100));
});
