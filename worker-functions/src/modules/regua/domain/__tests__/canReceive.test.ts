import { canReceive, CanReceiveInput } from '../canReceive';

const NOW = new Date('2026-12-17T15:00:00Z');
const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const ok: CanReceiveInput = {
  optedOut: false, country: 'AR', phoneAr: true, hasLink: true,
  lastDeclinedAt: null, isTest: false, isProduction: true, now: NOW,
};

describe('canReceive (C0)', () => {
  it('pode receber quando nenhuma trava vale', () => {
    expect(canReceive(ok)).toEqual({ ok: true });
  });
  it('E007: opt-out não recebe C0', () => {
    expect(canReceive({ ...ok, optedOut: true })).toEqual({ ok: false, reason: 'OPT_OUT' });
  });
  it('E008: declinou há 29 dias não recebe C0 (SUP-4)', () => {
    expect(canReceive({ ...ok, lastDeclinedAt: day(29) })).toEqual({ ok: false, reason: 'DECLINED_RECENTLY' });
  });
  it('E008: declinou há 31 dias recebe', () => {
    expect(canReceive({ ...ok, lastDeclinedAt: day(31) })).toEqual({ ok: true });
  });
  it('E009: sem vínculo/consentimento (C1) não recebe C0', () => {
    expect(canReceive({ ...ok, hasLink: false })).toEqual({ ok: false, reason: 'SIN_VINCULO' });
  });
  it('E009: país diferente de AR (C2) não recebe', () => {
    expect(canReceive({ ...ok, country: 'BR' })).toEqual({ ok: false, reason: 'COUNTRY_BLOCKED' });
  });
  it('E009: país AR mas telefone não +54 (C2) não recebe', () => {
    expect(canReceive({ ...ok, phoneAr: false })).toEqual({ ok: false, reason: 'COUNTRY_MISMATCH' });
  });
  it('worker is_test em prd não recebe; fora de prd recebe', () => {
    expect(canReceive({ ...ok, isTest: true })).toEqual({ ok: false, reason: 'IS_TEST' });
    expect(canReceive({ ...ok, isTest: true, isProduction: false })).toEqual({ ok: true });
  });
});
