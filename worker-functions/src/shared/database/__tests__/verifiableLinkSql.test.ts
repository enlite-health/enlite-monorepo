import { AR_PHONE_PREFIX, AR_PHONE_STRIP, countryArSql, hasLinkSql, isArPhone, phoneArSql } from '../verifiableLinkSql';

describe('verifiableLinkSql', () => {
  it('as constantes geram o fragmento SQL (um dono)', () => {
    const sql = phoneArSql('w.phone');
    expect(sql).toContain(AR_PHONE_STRIP);
    expect(sql).toContain(AR_PHONE_PREFIX);
    expect(sql).not.toContain('undefined');
  });
  it('isArPhone', () => {
    expect(isArPhone('+5491155550000')).toBe(true);
    expect(isArPhone('54 9 11 5555-0000')).toBe(true);
    expect(isArPhone('+5511999990000')).toBe(false);
    expect(isArPhone('')).toBe(false);
    expect(isArPhone(null)).toBe(false);
  });
  it('C1 e país leem o alias passado', () => {
    expect(hasLinkSql('x')).toContain('x.terms_accepted_at');
    expect(hasLinkSql('x')).toContain('@enlite.import');
    expect(countryArSql('x')).toBe("(x.country = 'AR')");
  });
});
