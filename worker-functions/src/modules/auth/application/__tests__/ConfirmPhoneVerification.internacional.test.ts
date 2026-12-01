/**
 * `phone/confirm` com celular de qualquer país (change app-prestador-entrada-e-celular-internacional, F1, DS-5): o estrangeiro é
 * GRAVADO como `+<dígitos>`; AR/BR seguem em dígitos. Port, repositórios e desafio = dublês; nenhum OTP/SMS real.
 */
import { Result } from '@shared/utils/Result';
import { ConfirmPhoneVerificationUseCase } from '../ConfirmPhoneVerificationUseCase';

jest.mock('@shared/logging', () => {
  const l = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { logger: { child: () => l }, reportError: jest.fn(), safeErrorFields: () => ({ errorName: 'Error', code: null }) };
});

const OWN = { id: 'w-own', authUid: 'uid-own', phone: undefined, isTest: false };
const base = { authUid: 'uid-own', email: 'a@exemplo.test', challengeId: 'ch-1', code: '482913' };

function build() {
  const workers = {
    findByAuthUid: jest.fn().mockResolvedValue(Result.ok(OWN)),
    findByPhoneCandidates: jest.fn().mockResolvedValue(Result.ok(null)),
  };
  const verification = {
    readState: jest.fn().mockResolvedValue({ state: 'verified', phone: '+6421234567', verifiedAt: new Date() }),
    markPhoneVerified: jest.fn().mockResolvedValue(undefined),
    methodFor: jest.fn().mockResolvedValue({ method: 'otp_sms', challengeId: 'ch-1' }),
  };
  const challenges = { check: jest.fn().mockResolvedValue({ ok: true }) };
  const claim = { execute: jest.fn() };
  const uc = new ConfirmPhoneVerificationUseCase(workers as never, verification as never, challenges as never, claim as never, { query: jest.fn() } as never);
  return { uc, workers, verification, challenges };
}

describe('phone/confirm internacional: o que é gravado em workers.phone', () => {
  it.each([
    ['+6421234567', '+6421234567'],
    ['+5491155550100', '5491155550100'],
    ['+5561999990001', '5561999990001'],
    ['1155550100', '5491155550100'], // legado sem '+' (app antigo): como sempre
  ])('%s → markPhoneVerified com %s', async (phone, gravado) => {
    const h = build();
    const r = await h.uc.execute({ ...base, phone });
    expect(r.ok).toBe(true);
    expect(h.verification.markPhoneVerified).toHaveBeenCalledTimes(1);
    expect(h.verification.markPhoneVerified.mock.calls[0][1]).toMatchObject({ workerId: 'w-own', phoneNormalized: gravado });
  });

  it('o desafio é conferido contra o E.164 do estrangeiro, sem prefixo 549', async () => {
    const h = build();
    await h.uc.execute({ ...base, phone: '+6421234567' });
    expect(h.challenges.check).toHaveBeenCalledWith(expect.objectContaining({ phoneOnRecord: '+6421234567' }));
  });

  it('+12345 (curto demais) → INVALID_PHONE, sem consumir o desafio nem gravar', async () => {
    const h = build();
    const r = await h.uc.execute({ ...base, phone: '+12345' });
    expect(r).toEqual({ ok: false, code: 'INVALID_PHONE' });
    expect(h.challenges.check).not.toHaveBeenCalled();
    expect(h.verification.markPhoneVerified).not.toHaveBeenCalled();
  });
});
