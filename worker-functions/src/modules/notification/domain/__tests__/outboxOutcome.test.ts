import * as outcome from '../outboxOutcome';
import { outboxDueAtSql, staleSendingSql } from '@shared/database/outboxStateSql';

describe('outboxOutcome (DF-11)', () => {
  it.each([
    'PROVIDER_NO_RESPONSE_ERROR',
    'UNKNOWN_OUTCOME_PREFIX',
    'UNKNOWN_OUTCOME_CRASH',
    'UNKNOWN_OUTCOME_NO_RESPONSE',
  ] as const)('%s é string não vazia', (name) => {
    const v = outcome[name];
    expect(typeof v).toBe('string');
    expect(v.length).toBeGreaterThan(0);
  });

  it.each([
    'STALE_SENDING_MINUTES',
    'SWEEP_GRACE_MINUTES',
    'SWEEP_BATCH_SIZE',
    'MAX_PENDING_AGE_DAYS',
  ] as const)('%s é inteiro > 0', (name) => {
    expect(Number.isInteger(outcome[name])).toBe(true);
    expect(outcome[name]).toBeGreaterThan(0);
  });

  it('os valores firmados na spec', () => {
    expect(outcome.STALE_SENDING_MINUTES).toBe(10);
    expect(outcome.SWEEP_GRACE_MINUTES).toBe(15);
    expect(outcome.SWEEP_BATCH_SIZE).toBe(25);
    expect(outcome.MAX_PENDING_AGE_DAYS).toBe(7);
  });

  it('os textos de desfecho desconhecido começam pelo prefixo (o guard de convite casa por ele)', () => {
    expect(outcome.UNKNOWN_OUTCOME_CRASH.startsWith(outcome.UNKNOWN_OUTCOME_PREFIX)).toBe(true);
    expect(outcome.UNKNOWN_OUTCOME_NO_RESPONSE).toBe('unknown outcome: provider no response');
  });

  it('isAmbiguousProviderStatus: sem status e 5xx são ambíguos; 4xx (inclui 429) é recusa', () => {
    expect(outcome.isAmbiguousProviderStatus(undefined)).toBe(true);
    expect(outcome.isAmbiguousProviderStatus(500)).toBe(true);
    expect(outcome.isAmbiguousProviderStatus(504)).toBe(true);
    expect(outcome.isAmbiguousProviderStatus(400)).toBe(false);
    expect(outcome.isAmbiguousProviderStatus(429)).toBe(false);
  });

  it('os fragmentos de SQL saem montados, sem "undefined"', () => {
    for (const sql of [outboxDueAtSql('mo'), staleSendingSql('m')]) {
      expect(sql).not.toContain('undefined');
    }
    expect(outboxDueAtSql('mo')).toBe('mo.created_at');
    expect(staleSendingSql('m')).toContain("10 * INTERVAL '1 minute'");
  });
});
