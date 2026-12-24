import { ageRangeOf } from '../ageRange';

const TODAY = '2026-11-17';

describe('ageRangeOf — decade of the patient (spec 133 B4)', () => {
  it.each([
    ['69, birthday tomorrow', '1956-11-18', { min: 60, max: 69 }],
    ['70, birthday today', '1956-11-17', { min: 70, max: 79 }],
    ['79, birthday tomorrow', '1946-11-18', { min: 70, max: 79 }],
    ['80, birthday today', '1946-11-17', { min: 80, max: 89 }],
    ['89, birthday tomorrow', '1936-11-18', { min: 80, max: 89 }],
    ['90 has no upper limit', '1936-11-17', { min: 90, max: null }],
    ['103 stays in the last range', '1923-05-01', { min: 90, max: null }],
    ['born today', TODAY, { min: 0, max: 9 }],
  ])('%s', (_name, birthDate, expected) => {
    expect(ageRangeOf(birthDate, TODAY)).toEqual(expected);
  });

  it.each([
    ['no date', null],
    ['future date', '2026-11-18'],
    ['impossible date', '1985-02-30'],
    ['before 1900', '1850-01-01'],
  ])('%s → null', (_name, birthDate) => {
    expect(ageRangeOf(birthDate, TODAY)).toBeNull();
  });
});
