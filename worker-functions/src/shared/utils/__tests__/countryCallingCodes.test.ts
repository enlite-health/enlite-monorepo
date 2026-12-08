import { COUNTRY_CALLING_CODES } from '../countryCallingCodes';

describe('COUNTRY_CALLING_CODES', () => {
  it('tem ao menos 200 DDIs geográficos', () => {
    expect(COUNTRY_CALLING_CODES.size).toBeGreaterThanOrEqual(200);
  });

  it.each(['1', '7', '20', '34', '39', '44', '51', '52', '54', '55', '56', '57', '64', '351', '358', '591', '595', '598'])(
    'contém o DDI %s',
    (ddi) => {
      expect(COUNTRY_CALLING_CODES.has(ddi)).toBe(true);
    },
  );

  it.each(['999', '0', '800', '808', '870', '878', '881', '882', '883', '888', '979', '991'])(
    'não geográfico fora: %s',
    (ddi) => {
      expect(COUNTRY_CALLING_CODES.has(ddi)).toBe(false);
    },
  );
});
