import { resolveEventOrder } from '../prescreeningEventOrder';

const T1 = '2026-01-01T10:00:00.000Z';
const T2 = '2026-01-01T11:00:00.000Z';
const inc = (status: string, rank: number, occurredAt = T2) => ({ status, rank, occurredAt });

describe('resolveEventOrder', () => {
  it('sem anterior aplica', () => {
    expect(resolveEventOrder(null, inc('INITIATED', 0))).toEqual({ stale: false, finalStatus: 'INITIATED' });
  });
  it('precedência maior aplica', () => {
    expect(resolveEventOrder({ ...inc('INITIATED', 0, T1) }, inc('COMPLETED', 2))).toEqual({ stale: false, finalStatus: 'COMPLETED' });
  });
  it('COMPLETED depois de QUALIFIED aplica e o final é QUALIFIED', () => {
    expect(resolveEventOrder(inc('QUALIFIED', 5, T1), inc('COMPLETED', 2))).toEqual({ stale: false, finalStatus: 'QUALIFIED' });
  });
  it('empate com occurredAt maior aplica', () => {
    expect(resolveEventOrder(inc('QUALIFIED', 5, T1), inc('NOT_QUALIFIED', 5, T2))).toEqual({ stale: false, finalStatus: 'NOT_QUALIFIED' });
  });
  it('empate com occurredAt menor é stale', () => {
    const r = resolveEventOrder(inc('QUALIFIED', 5, T2), inc('NOT_QUALIFIED', 5, T1));
    expect(r.stale).toBe(true);
  });
  it('empate com occurredAt igual aplica', () => {
    expect(resolveEventOrder(inc('QUALIFIED', 5, T1), inc('NOT_QUALIFIED', 5, T1))).toEqual({ stale: false, finalStatus: 'NOT_QUALIFIED' });
  });
  it('EXPIRED depois de veredito mantém o veredito', () => {
    expect(resolveEventOrder(inc('QUALIFIED', 5, T1), inc('EXPIRED', 4)).finalStatus).toBe('QUALIFIED');
  });
  it('veredito depois de EXPIRED vence', () => {
    expect(resolveEventOrder(inc('EXPIRED', 4, T1), inc('QUALIFIED', 5)).finalStatus).toBe('QUALIFIED');
  });
});
