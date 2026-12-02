/**
 * `start` do celular verificado: erro do Twilio Verify vira o código que o BFF já mapeia (INVALID_PHONE 400,
 * OTP_CHANNEL_UNAVAILABLE 503); 20003 (credencial nossa) segue OTP_START_FAILED (500) com log próprio. Prd 02/12: 26×500.
 * Port, repositórios e canal = dublês; nenhuma chamada Twilio, nenhum telefone real.
 */
import { Result } from '@shared/utils/Result';
import { StartPhoneVerificationUseCase } from '../StartPhoneVerificationUseCase';

const logError = jest.fn();
jest.mock('@shared/logging', () => ({
  logger: { child: () => ({ info: jest.fn(), warn: jest.fn(), error: (...a: unknown[]) => logError(...a) }) },
  reportError: jest.fn(),
  safeErrorFields: () => ({ errorName: 'Error' }),
}));

const twilioError = (code: number) => Object.assign(new Error('The phone number is invalid'), { code, status: 400 });

function build() {
  const workers = {
    findByAuthUid: jest.fn().mockResolvedValue(Result.ok({ id: 'w-own', authUid: 'uid-own', phone: undefined, isTest: false })),
    findByPhoneCandidates: jest.fn().mockResolvedValue(Result.ok(null)),
    hasAbsorbedRealLogin: jest.fn().mockResolvedValue(Result.ok(false)),
  };
  const verification = { readState: jest.fn().mockResolvedValue({ state: 'no_phone', phone: null, verifiedAt: null }) };
  const otp = { start: jest.fn(), check: jest.fn(), cancel: jest.fn() };
  return { useCase: new StartPhoneVerificationUseCase(workers as never, verification as never, otp as never), otp };
}
const input = { authUid: 'uid-own', email: 'a@b.c', phone: '1155550001' };

describe('start: erro do Twilio no envio', () => {
  beforeEach(() => logError.mockClear());

  it('60200 Invalid parameter To -> INVALID_PHONE (era 500)', async () => {
    const { useCase, otp } = build();
    otp.start.mockRejectedValue(twilioError(60200));
    expect((await useCase.execute(input)).error).toBe('INVALID_PHONE');
  });

  it('60410 entrega bloqueada -> OTP_CHANNEL_UNAVAILABLE (era 500)', async () => {
    const { useCase, otp } = build();
    otp.start.mockRejectedValue(twilioError(60410));
    expect((await useCase.execute(input)).error).toBe('OTP_CHANNEL_UNAVAILABLE');
  });

  it('20003 auth -> continua OTP_START_FAILED (5xx) e loga otp_twilio_auth_failed, sem telefone', async () => {
    const { useCase, otp } = build();
    otp.start.mockRejectedValue(twilioError(20003));
    expect((await useCase.execute(input)).error).toBe('OTP_START_FAILED');
    expect(logError).toHaveBeenCalledWith(expect.objectContaining({ msg: 'otp_twilio_auth_failed', code: 'OTP_START_FAILED' }));
    expect(JSON.stringify(logError.mock.calls)).not.toContain('1155550001');
  });

  it('outro erro (código desconhecido ou sem código) -> OTP_START_FAILED com o log de sempre', async () => {
    const { useCase, otp } = build();
    otp.start.mockRejectedValueOnce(twilioError(20429)).mockRejectedValueOnce(new Error('boom'));
    expect((await useCase.execute(input)).error).toBe('OTP_START_FAILED');
    expect((await useCase.execute(input)).error).toBe('OTP_START_FAILED');
    expect(logError).toHaveBeenNthCalledWith(1, expect.objectContaining({ msg: 'phone_verification_start_failed' }));
    expect(logError).toHaveBeenNthCalledWith(2, expect.objectContaining({ msg: 'phone_verification_start_failed' }));
  });
});
