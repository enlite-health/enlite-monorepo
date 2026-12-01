/**
 * `phone/start` com celular de qualquer país (change app-prestador-entrada-e-celular-internacional, F1, DS-5). `otp.start` é ESPIÃO:
 * nenhum OTP/SMS real, nenhum telefone real (só os sintéticos dos vetores).
 */
import { Result } from '@shared/utils/Result';
import { StartPhoneVerificationUseCase } from '../StartPhoneVerificationUseCase';

jest.mock('@shared/logging', () => ({
  logger: { child: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }) },
  reportError: jest.fn(),
  safeErrorFields: () => ({ errorName: 'Error', code: null }),
}));

const OWN = { id: 'w-own', authUid: 'uid-own', phone: undefined as string | undefined, isTest: false };

function build() {
  const workers = {
    findByAuthUid: jest.fn().mockResolvedValue(Result.ok(OWN)),
    findByPhoneCandidates: jest.fn().mockResolvedValue(Result.ok(null)),
    hasAbsorbedRealLogin: jest.fn().mockResolvedValue(Result.ok(false)),
  };
  const verification = {
    readState: jest.fn().mockResolvedValue({ state: 'no_phone', phone: null, verifiedAt: null }),
    markPhoneVerified: jest.fn(),
    methodFor: jest.fn(),
    linkProof: jest.fn(),
  };
  const otp = { start: jest.fn().mockResolvedValue({ challengeId: 'ch-1' }), check: jest.fn(), cancel: jest.fn() };
  const useCase = new StartPhoneVerificationUseCase(workers as never, verification as never, otp as never);
  return { useCase, otp, workers };
}
const input = { authUid: 'uid-own', email: 'a@b.c' };

describe('phone/start internacional', () => {
  it('+59891555010 → otp.start 1 vez com phoneE164 "+59891555010" e SENT', async () => {
    const { useCase, otp } = build();
    const r = await useCase.execute({ ...input, phone: '+59891555010' });
    expect(r.getValue()).toMatchObject({ status: 'SENT', challengeId: 'ch-1' });
    expect(otp.start).toHaveBeenCalledTimes(1);
    expect(otp.start).toHaveBeenCalledWith(expect.objectContaining({ phoneE164: '+59891555010', purpose: 'phone_verify' }));
  });

  it('+999123456789 (DDI inexistente) → INVALID_PHONE, 0 chamadas', async () => {
    const { useCase, otp, workers } = build();
    const r = await useCase.execute({ ...input, phone: '+999123456789' });
    expect(r.error).toBe('INVALID_PHONE');
    expect(otp.start).not.toHaveBeenCalled();
    expect(workers.findByAuthUid).not.toHaveBeenCalled();
  });

  it('59891555010 (sem +, legado ambíguo) → PHONE_COUNTRY_NOT_SUPPORTED, 0 chamadas', async () => {
    const { useCase, otp } = build();
    const r = await useCase.execute({ ...input, phone: '59891555010' });
    expect(r.error).toBe('PHONE_COUNTRY_NOT_SUPPORTED');
    expect(otp.start).not.toHaveBeenCalled();
  });

  it('+6421234567 não acha como dono a ficha AR de phone 5496421234567: candidatos só [dígitos, +dígitos]', async () => {
    const { useCase, workers } = build();
    await useCase.execute({ ...input, phone: '+6421234567' });
    expect(workers.findByPhoneCandidates).toHaveBeenCalledWith(['6421234567', '+6421234567']);
  });
});
