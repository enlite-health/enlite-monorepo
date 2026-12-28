import { MAX_MARKETING_PER_DAY, personLimitDenial, PersonLimitInput } from '../personLimit';
import type { StepCode } from '../types';

const marketing: PersonLimitInput = {
  regua: 'R03_PRESCREENING', stepCode: 'P_L1', category: 'MARKETING', marketingLast24h: 0, metaLimitedLast24h: false, channel: 'WHATSAPP',
};

describe('personLimitDenial', () => {
  it.each([[0, null], [MAX_MARKETING_PER_DAY - 1, null], [MAX_MARKETING_PER_DAY, 'PERSON_LIMIT'], [MAX_MARKETING_PER_DAY + 1, 'PERSON_LIMIT']])(
    'with %i marketing notices in the last 24 h -> %s', (marketingLast24h, expected) => {
      expect(personLimitDenial({ ...marketing, marketingLast24h })).toBe(expected);
      expect(personLimitDenial({ ...marketing, marketingLast24h, channel: 'PUSH' })).toBe(expected);
    });

  it('the limit is 3', () => expect(MAX_MARKETING_PER_DAY).toBe(3));

  it('a recent refusal by Meta holds WhatsApp, not push', () => {
    expect(personLimitDenial({ ...marketing, metaLimitedLast24h: true })).toBe('META_LIMIT');
    expect(personLimitDenial({ ...marketing, metaLimitedLast24h: true, channel: 'PUSH' })).toBeNull();
  });

  it.each(['UTILITY', 'auto_reminder', null])('category %s is never held', (category) => {
    expect(personLimitDenial({ ...marketing, category, marketingLast24h: 50, metaLimitedLast24h: true })).toBeNull();
  });

  it('the category is compared without case', () => {
    expect(personLimitDenial({ ...marketing, category: 'marketing', marketingLast24h: 3 })).toBe('PERSON_LIMIT');
  });

  it.each<StepCode>(['R', 'C_L2_YES'])('%s answers the person and is never held', (stepCode) => {
    expect(personLimitDenial({ ...marketing, regua: 'R01_INVITE', stepCode, marketingLast24h: 50, metaLimitedLast24h: true })).toBeNull();
  });

  it.each<StepCode>(['S2', 'S4B', 'S4_24H'])('%s belongs to the interview sequence and is never held', (stepCode) => {
    expect(personLimitDenial({ ...marketing, regua: 'R04_ENCUADRE', stepCode, marketingLast24h: 50, metaLimitedLast24h: true })).toBeNull();
  });
});
