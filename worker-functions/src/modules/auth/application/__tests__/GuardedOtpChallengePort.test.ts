import { readFileSync } from 'fs';
import { join } from 'path';
import { GuardedOtpChallengePort, VERIFY_PHONE_LIMITS, type OtpSendControls } from '../GuardedOtpChallengePort';
import { OtpCountryCeiling, type CounterStore } from '../OtpCountryCeiling';
import type { OtpChallengePort, OtpStartInput } from '../../ports/OtpChallengePort';
import type { OtpSendLedgerPort } from '../../ports/OtpSendLedgerPort';

const mockWarn = jest.fn();
jest.mock('@shared/logging', () => ({
  logger: { child: () => ({ warn: (...a: unknown[]) => mockWarn(...a) }) },
  safeErrorFields: () => ({ errorName: 'Error' }),
}));

const MAX = 99;
const base: OtpStartInput = {
  workerId: 'worker-1',
  purpose: 'claim',
  phoneE164: '+5491100000000',
  requesterUid: 'uid-teste-1',
};

function fakeStore() {
  const hits = new Map<string, number>();
  const store: CounterStore = {
    increment: async (k) => { hits.set(k, (hits.get(k) ?? 0) + 1); return { totalHits: hits.get(k)! }; },
    decrement: async (k) => { hits.set(k, Math.max((hits.get(k) ?? 0) - 1, 0)); },
  };
  return { store, hits };
}

function montar(adapter: 'own' | 'verify' = 'own', sent = 0, controls: OtpSendControls = {}) {
  const inner = {
    start: jest.fn().mockResolvedValue({ challengeId: 'ch-1' }),
    check: jest.fn().mockResolvedValue({ ok: true }),
    cancel: jest.fn().mockResolvedValue(undefined),
  };
  const ledger = { sentToday: jest.fn().mockResolvedValue(sent), record: jest.fn().mockResolvedValue(undefined) };
  const port = new GuardedOtpChallengePort(inner as unknown as OtpChallengePort, ledger as unknown as OtpSendLedgerPort, adapter, MAX, controls);
  return { inner, ledger, port };
}

beforeEach(() => mockWarn.mockClear());

describe('GuardedOtpChallengePort', () => {
  it('(1) teto batido: lança OTP_CHANNEL_UNAVAILABLE, não envia, loga sent e dailyMax sem telefone', async () => {
    const { inner, port } = montar('own', MAX);
    await expect(port.start(base)).rejects.toThrow('OTP_CHANNEL_UNAVAILABLE');
    expect(inner.start).not.toHaveBeenCalled();
    expect(mockWarn).toHaveBeenCalledWith({ msg: 'otp_global_ceiling_reached', sent: MAX, dailyMax: MAX });
    expect(JSON.stringify(mockWarn.mock.calls)).not.toMatch(/5491100000000|phoneE164/);
  });

  it('(1b) +54954… (DDI 54 repetido, o que o claim monta de um telefone gravado 5454…): recusa antes do canal, nada enviado', async () => {
    const { inner, port } = montar('verify', 0);
    await expect(port.start({ ...base, phoneE164: '+5495411555501' })).rejects.toThrow('PHONE_COUNTRY_NOT_SUPPORTED');
    expect(inner.start).not.toHaveBeenCalled();
  });

  it('(2) abaixo do teto: delega e grava 1 evento', async () => {
    const { inner, ledger, port } = montar('own', MAX - 1);
    await expect(port.start(base)).resolves.toEqual({ challengeId: 'ch-1' });
    expect(inner.start).toHaveBeenCalledWith(base);
    expect(ledger.record).toHaveBeenCalledTimes(1);
    expect(ledger.record).toHaveBeenCalledWith({
      challengeId: 'ch-1', adapter: 'own', purpose: 'claim', requesterUid: 'uid-teste-1', targetWorkerId: null, suppressed: false,
    });
  });

  it('(3) suprimido (ficha is_test + e-mail @enlite.test) com teto batido: delega e grava suppressed true', async () => {
    const { inner, ledger, port } = montar('own', MAX);
    const ctx = { workerId: 'worker-1', fichaIsTest: true, tokenEmail: 'qa.teste@enlite.test' };
    await expect(port.start({ ...base, ctx })).resolves.toEqual({ challengeId: 'ch-1' });
    expect(ledger.sentToday).not.toHaveBeenCalled();
    expect(inner.start).toHaveBeenCalledTimes(1);
    expect(ledger.record).toHaveBeenCalledWith(expect.objectContaining({ suppressed: true }));
  });

  it('(4) destino não permitido (DDI não geográfico; D-E abriu os países com DDI geográfico): lança PHONE_COUNTRY_NOT_SUPPORTED e nada é contado nem enviado', async () => {
    const { inner, ledger, port } = montar();
    await expect(port.start({ ...base, phoneE164: '+88216123456' })).rejects.toThrow('PHONE_COUNTRY_NOT_SUPPORTED');
    expect(ledger.sentToday).not.toHaveBeenCalled();
    expect(inner.start).not.toHaveBeenCalled();
    expect(ledger.record).not.toHaveBeenCalled();
  });

  it('(5) record falha: devolve o challengeId mesmo assim e loga sem telefone', async () => {
    const { ledger, port } = montar();
    ledger.record.mockRejectedValue(new Error('db fora +5491100000000'));
    await expect(port.start(base)).resolves.toEqual({ challengeId: 'ch-1' });
    expect(mockWarn).toHaveBeenCalledWith(expect.objectContaining({ msg: 'otp_send_event_record_failed' }));
    expect(JSON.stringify(mockWarn.mock.calls)).not.toContain('5491100000000');
  });

  it('(6) adapter own grava targetWorkerId null; verify grava o workerId', async () => {
    const own = montar('own');
    await own.port.start(base);
    expect(own.ledger.record).toHaveBeenCalledWith(expect.objectContaining({ adapter: 'own', targetWorkerId: null }));
    const verify = montar('verify');
    await verify.port.start(base);
    expect(verify.ledger.record).toHaveBeenCalledWith(expect.objectContaining({ adapter: 'verify', targetWorkerId: 'worker-1' }));
  });

  it('check e cancel delegam ao adapter', async () => {
    const { inner, port } = montar();
    const chk = { challengeId: 'c', workerId: 'w', phoneOnRecord: '+5491100000000', code: '123456' };
    await port.check(chk);
    await port.cancel({ workerId: 'w', purpose: 'link' });
    expect(inner.check).toHaveBeenCalledWith(chk);
    expect(inner.cancel).toHaveBeenCalledWith({ workerId: 'w', purpose: 'link' });
  });
});

const US = '+14155550100'; // sintético
const UY = (n: number) => `+5989155501${String(n).padStart(2, '0')}`; // sintético

function comTetos(adapter: 'own' | 'verify', countryMax: number, foreignMax = 30, sent = 0) {
  const c = fakeStore(); const f = fakeStore(); const win = fakeStore(); const day = fakeStore();
  const controls: OtpSendControls = {
    ceiling: new OtpCountryCeiling(c.store, f.store, countryMax, foreignMax),
    phoneLimits: { inWindow: win.store, perDay: day.store, ...VERIFY_PHONE_LIMITS },
  };
  return { ...montar(adapter, sent, controls), c, f, win, day };
}

describe('GuardedOtpChallengePort — D873: país aberto, tetos por país e por telefone', () => {
  it('destino +14155550100 agora passa (antes lançava)', async () => {
    const { inner, port } = comTetos('verify', 10);
    await expect(port.start({ ...base, phoneE164: US })).resolves.toEqual({ challengeId: 'ch-1' });
    expect(inner.start).toHaveBeenCalledTimes(1);
  });

  it('teto do país estoura: inner.start NÃO é chamado e o log traz o ddi e nenhum telefone', async () => {
    const { inner, port } = comTetos('own', 2);
    await port.start({ ...base, phoneE164: UY(1) });
    await port.start({ ...base, phoneE164: UY(2) });
    await expect(port.start({ ...base, phoneE164: UY(3) })).rejects.toThrow('PHONE_COUNTRY_NOT_SUPPORTED');
    expect(inner.start).toHaveBeenCalledTimes(2);
    expect(mockWarn).toHaveBeenCalledWith(expect.objectContaining({ msg: 'otp_country_ceiling_reached', ddi: '598', cap: 2 }));
    expect(JSON.stringify(mockWarn.mock.calls)).not.toMatch(/\d{8,}/);
  });

  it('total estrangeiro estoura: inner.start NÃO é chamado', async () => {
    const { inner, port } = comTetos('own', 10, 1);
    await port.start({ ...base, phoneE164: UY(1) });
    await expect(port.start({ ...base, phoneE164: US })).rejects.toThrow('PHONE_COUNTRY_NOT_SUPPORTED');
    expect(inner.start).toHaveBeenCalledTimes(1);
  });

  it('AR e BR passam com o teto de país estourado (teto 1, já gasto)', async () => {
    const { inner, port } = comTetos('own', 1, 1);
    await port.start({ ...base, phoneE164: UY(1) });
    await expect(port.start({ ...base, phoneE164: '+5491155550100' })).resolves.toBeDefined();
    await expect(port.start({ ...base, phoneE164: '+5561999990001' })).resolves.toBeDefined();
    expect(inner.start).toHaveBeenCalledTimes(3);
  });

  it('falha de envio devolve o contador', async () => {
    const { inner, port, c, f } = comTetos('verify', 10);
    inner.start.mockRejectedValueOnce(new Error('canal fora'));
    await expect(port.start({ ...base, phoneE164: UY(1) })).rejects.toThrow('canal fora');
    expect([...c.hits.values(), ...f.hits.values()]).toEqual([0, 0]);
  });

  it('o teto global ainda vale (global batido, país livre: não conta no país)', async () => {
    const { inner, port, c } = comTetos('own', 10, 30, MAX);
    await expect(port.start({ ...base, phoneE164: UY(1) })).rejects.toThrow('OTP_CHANNEL_UNAVAILABLE');
    expect(inner.start).not.toHaveBeenCalled();
    expect(c.hits.size).toBe(0);
  });

  it('suprimido (is_test) não conta no teto do país', async () => {
    const { port, c } = comTetos('own', 1);
    const ctx = { workerId: 'worker-1', fichaIsTest: true, tokenEmail: 'qa.teste@enlite.test' };
    await port.start({ ...base, phoneE164: UY(1), ctx });
    await port.start({ ...base, phoneE164: UY(2), ctx });
    expect(c.hits.size).toBe(0);
  });

  it('verify: 4º pedido do mesmo número em 15 min bloqueia com RATE_LIMITED e inner.start foi chamado 3 vezes', async () => {
    const { inner, port } = comTetos('verify', 10);
    for (let i = 0; i < 3; i++) await port.start({ ...base, phoneE164: UY(1) });
    await expect(port.start({ ...base, phoneE164: UY(1) })).rejects.toThrow('RATE_LIMITED');
    expect(inner.start).toHaveBeenCalledTimes(3);
  });

  it('item 44: release que também falha NÃO troca o erro do envio; o secundário vai ao log e o undoPhone ainda roda', async () => {
    const { inner, port, c, win, day } = comTetos('verify', 10);
    inner.start.mockRejectedValueOnce(new Error('canal fora'));
    const dec = c.store.decrement;
    c.store.decrement = async () => { throw new Error('banco fora no release'); };
    await expect(port.start({ ...base, phoneE164: UY(1) })).rejects.toThrow('canal fora');
    c.store.decrement = dec;
    expect(mockWarn).toHaveBeenCalledWith(expect.objectContaining({ msg: 'otp_counter_rollback_failed' }));
    expect([...win.hits.values(), ...day.hits.values()]).toEqual([0, 0]); // undoPhone rodou apesar do release falhar
  });

  it('item 44: undoPhone que falha NÃO troca o erro do envio', async () => {
    const { inner, port, win } = comTetos('verify', 10);
    inner.start.mockRejectedValueOnce(new Error('canal fora'));
    win.store.decrement = async () => { throw new Error('banco fora no undo'); };
    await expect(port.start({ ...base, phoneE164: UY(1) })).rejects.toThrow('canal fora');
    expect(mockWarn).toHaveBeenCalledWith(expect.objectContaining({ msg: 'otp_counter_rollback_failed' }));
  });

  it('item 24: a meia-noite BA passa ENTRE o incremento e a falha do envio: devolve o contador do dia ORIGINAL', async () => {
    let t = new Date('2026-12-01T02:59:00Z'); // 30/11 23:59 em Buenos Aires
    const c = fakeStore(); const f = fakeStore();
    const ceiling = new OtpCountryCeiling(c.store, f.store, 10, 30, () => t);
    const { inner, port } = montar('own', 0, { ceiling });
    // dia novo já tem 1 envio legítimo (outra requisição): a chave de 01/12 não pode ser decrementada pelo release da velha
    t = new Date('2026-12-01T03:30:00Z');
    await ceiling.tryAcquire(UY(9));
    t = new Date('2026-12-01T02:59:00Z');
    inner.start.mockImplementationOnce(async () => { t = new Date('2026-12-01T03:01:00Z'); throw new Error('canal fora'); });
    await expect(port.start({ ...base, phoneE164: UY(1) })).rejects.toThrow('canal fora');
    expect(c.hits.get('otp-ddi:598:2026-12-01')).toBe(1); // intacta
    expect(c.hits.get('otp-ddi:598:2026-11-30')).toBe(0); // devolvida no dia em que subiu
    expect(f.hits.get('otp-foreign:2026-11-30')).toBe(0);
  });

  it('verify: o teto por telefone estourado devolve o contador do país', async () => {
    const { port, c } = comTetos('verify', 10);
    for (let i = 0; i < 4; i++) await port.start({ ...base, phoneE164: UY(1) }).catch(() => undefined);
    expect([...c.hits.values()]).toEqual([3]);
  });

  it('own NÃO ganha o contador por telefone (espião 0 no store)', async () => {
    const { inner, port, win, day } = comTetos('own', 10);
    for (let i = 0; i < 5; i++) await port.start({ ...base, phoneE164: '+5491155550100' });
    expect(inner.start).toHaveBeenCalledTimes(5);
    expect(win.hits.size + day.hits.size).toBe(0);
  });

  it('o msg do log é a MESMA string do filtro do alerta Terraform', () => {
    const tf = readFileSync(join(__dirname, '../../../../../../terraform/environments/prd/otp_country_ceiling.tf'), 'utf8');
    const src = readFileSync(join(__dirname, '../GuardedOtpChallengePort.ts'), 'utf8');
    const msg = /msg: '(otp_country_ceiling_reached)'/.exec(src)?.[1];
    expect(msg).toBe('otp_country_ceiling_reached');
    expect(tf).toContain(`jsonPayload.msg=\\"${msg}\\"`); // no HCL a aspa do filtro vem escapada
  });
});
