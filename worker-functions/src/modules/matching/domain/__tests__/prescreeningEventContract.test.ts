import { readFileSync } from 'fs';
import { join } from 'path';
import {
  PRESCREENING_EVENT_TYPES, PRESCREENING_EVENT_SOURCES, PRESCREENING_EVENT_VERDICTS, PRESCREENING_EVENT_OUTCOMES, PRESCREENING_SCORE_MAX, matchScoreOf, overwritesScore, toFunnelInput,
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
  it('matchScoreOf é identidade 0-10: 7,5 → 7,5 e null → null (sem nota não é 0, D-21)', () => {
    expect(matchScoreOf(7.5)).toBe(7.5);
    expect(matchScoreOf(null)).toBeNull();
  });
  it('matchScoreOf(10) = 10 e 0 continua 0 (nota zero real)', () => {
    expect(matchScoreOf(10)).toBe(10);
    expect(matchScoreOf(0)).toBe(0);
  });
  it('matchScoreOf trava em [0, 10] e arredonda a 2 casas: -1 → 0, 11 → 10, 7,456 → 7,46', () => {
    expect(matchScoreOf(-1)).toBe(0);
    expect(matchScoreOf(11)).toBe(10);
    expect(matchScoreOf(7.456)).toBe(7.46);
  });
  it('PRESCREENING_SCORE_MAX é 10', () => expect(PRESCREENING_SCORE_MAX).toBe(10));
  it('overwritesScore: só ANALYZED sobrescreve a nota; os outros 5 tipos preservam', () => {
    expect(overwritesScore('ANALYZED')).toBe(true);
    const outros = PRESCREENING_EVENT_TYPES.filter((t) => t !== 'ANALYZED');
    expect(outros).toHaveLength(5);
    for (const t of outros) expect(overwritesScore(t)).toBe(false);
  });
  // §6 item 6 da escala: o limite vive também no CHECK da migration 608 (fora de alcance de uma constante TS).
  it('o CHECK da migration 608 (score <= N) tem o mesmo N que PRESCREENING_SCORE_MAX', () => {
    const sql = readFileSync(join(__dirname, '../../../../../migrations/608_prescreening_event_receipt.sql'), 'utf8');
    const m = /score\s*<=\s*(\d+(?:\.\d+)?)/.exec(sql);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBe(PRESCREENING_SCORE_MAX);
  });
});
