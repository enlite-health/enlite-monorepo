const mockWarn = jest.fn();
jest.mock('@shared/logging', () => ({ logger: { child: () => ({ warn: (...a: unknown[]) => mockWarn(...a) }) } }));

import { OtpCountryCeiling, positiveIntOr, type CounterStore } from '../OtpCountryCeiling';

/** Dublê do store: contador em memória, 0 acesso a banco. */
function fakeStore() {
  const hits = new Map<string, number>();
  const store: CounterStore = {
    increment: async (k) => { hits.set(k, (hits.get(k) ?? 0) + 1); return { totalHits: hits.get(k)! }; },
    decrement: async (k) => { hits.set(k, Math.max((hits.get(k) ?? 0) - 1, 0)); },
  };
  return { store, hits };
}

const UY = (n: number) => `+5989155501${String(n).padStart(2, '0')}`; // sintético
const AR = '+5491155550100';
const BR = '+5561999990001';

function montar(countryMax = 10, foreignMax = 30, now = () => new Date('2026-12-01T15:00:00Z')) {
  const c = fakeStore();
  const f = fakeStore();
  return { c, f, ceiling: new OtpCountryCeiling(c.store, f.store, countryMax, foreignMax, now) };
}

describe('OtpCountryCeiling', () => {
  it('abaixo e NO teto passa; teto+1 bloqueia com ddi e cap', async () => {
    const { ceiling } = montar(3, 30);
    for (let i = 0; i < 3; i++) expect(await ceiling.tryAcquire(UY(i))).toEqual({ allowed: true, day: '2026-12-01' });
    expect(await ceiling.tryAcquire(UY(9))).toEqual({ allowed: false, ddi: '598', cap: 3, scope: 'country' });
  });

  it('o bloqueio devolve o contador (tentativa barrada não conta)', async () => {
    const { ceiling, c } = montar(1, 30);
    await ceiling.tryAcquire(UY(1));
    await ceiling.tryAcquire(UY(2));
    await ceiling.tryAcquire(UY(3));
    expect([...c.hits.values()]).toEqual([1]);
  });

  it('Argentina e Brasil não contam', async () => {
    const { ceiling, c, f } = montar(1, 1);
    for (let i = 0; i < 5; i++) {
      expect(await ceiling.tryAcquire(AR)).toEqual({ allowed: true });
      expect(await ceiling.tryAcquire(BR)).toEqual({ allowed: true });
    }
    expect(c.hits.size + f.hits.size).toBe(0);
  });

  it('total estrangeiro bloqueia no 31º com países diferentes', async () => {
    const { ceiling, c, f } = montar(10, 30);
    const ddis = ['+598', '+595', '+591', '+56']; // UY PY BO CL: nenhum passa de 10
    for (let i = 0; i < 30; i++) {
      expect(await ceiling.tryAcquire(`${ddis[i % 4]}91555${String(1000 + i)}`)).toEqual({ allowed: true, day: '2026-12-01' });
    }
    const v = await ceiling.tryAcquire('+5989155510099');
    expect(v).toEqual({ allowed: false, ddi: '598', cap: 30, scope: 'foreign' });
    expect([...f.hits.values()]).toEqual([30]);
    expect(Math.max(...c.hits.values())).toBeLessThanOrEqual(10);
  });

  it('release devolve os dois contadores; AR/BR/lixo não mexem', async () => {
    const { ceiling, c, f } = montar();
    await ceiling.tryAcquire(UY(1));
    expect([...c.hits.values(), ...f.hits.values()]).toEqual([1, 1]);
    await ceiling.release(AR);
    await ceiling.release('lixo');
    expect([...c.hits.values(), ...f.hits.values()]).toEqual([1, 1]);
    await ceiling.release(UY(1));
    expect([...c.hits.values(), ...f.hits.values()]).toEqual([0, 0]);
  });

  it('a chave é por dia de Buenos Aires: 02:30Z ainda é o dia anterior; passa da meia-noite local, zera', async () => {
    let t = new Date('2026-12-01T02:30:00Z'); // 30/11 23:30 em Buenos Aires
    const { ceiling } = montar(1, 30, () => t);
    expect(await ceiling.tryAcquire(UY(1))).toEqual({ allowed: true, day: '2026-11-30' });
    expect((await ceiling.tryAcquire(UY(2))).allowed).toBe(false);
    t = new Date('2026-12-01T03:30:00Z'); // 01/12 00:30 em Buenos Aires
    expect(await ceiling.tryAcquire(UY(3))).toEqual({ allowed: true, day: '2026-12-01' });
  });

  it('a chave do contador por país não carrega telefone', async () => {
    const { ceiling, c, f } = montar();
    await ceiling.tryAcquire(UY(1));
    expect([...c.hits.keys(), ...f.hits.keys()]).toEqual(['otp-ddi:598:2026-12-01', 'otp-foreign:2026-12-01']);
  });

  it('item 24: release(e164, day) devolve a chave do dia do incremento, não a do relógio de agora', async () => {
    let t = new Date('2026-12-01T02:30:00Z'); // 30/11 em BA
    const { ceiling, c, f } = montar(10, 30, () => t);
    const v = await ceiling.tryAcquire(UY(1));
    t = new Date('2026-12-01T03:30:00Z'); // virou 01/12
    await ceiling.tryAcquire(UY(2)); // 01/12 = 1
    await ceiling.release(UY(1), v.allowed ? v.day : undefined);
    expect(c.hits.get('otp-ddi:598:2026-11-30')).toBe(0);
    expect(f.hits.get('otp-foreign:2026-11-30')).toBe(0);
    expect(c.hits.get('otp-ddi:598:2026-12-01')).toBe(1);
    expect(f.hits.get('otp-foreign:2026-12-01')).toBe(1);
  });

  it('env inválida usa o padrão', () => {
    expect(positiveIntOr(undefined, 10)).toBe(10);
    for (const bad of ['', '0', '-3', 'abc', '2.5', ' ']) expect(positiveIntOr(bad, 10)).toBe(10);
    expect(positiveIntOr('7', 10)).toBe(7);
  });

  it('item 43: env DEFINIDA e inválida loga warn com o NOME e o padrão (nunca o valor); ausente/vazia/válida não logam', () => {
    mockWarn.mockClear();
    for (const bad of ['abc', '0', '-3', '2.5']) expect(positiveIntOr(bad, 10, 'OTP_X')).toBe(10);
    expect(mockWarn).toHaveBeenCalledTimes(4);
    expect(mockWarn).toHaveBeenCalledWith({ msg: 'otp_env_invalid_using_default', envName: 'OTP_X', fallback: 10 });
    expect(JSON.stringify(mockWarn.mock.calls)).not.toContain('abc');
    mockWarn.mockClear();
    positiveIntOr(undefined, 10, 'OTP_X'); positiveIntOr('', 10, 'OTP_X'); positiveIntOr('  ', 10, 'OTP_X'); positiveIntOr('7', 10, 'OTP_X');
    expect(mockWarn).not.toHaveBeenCalled();
  });
});
