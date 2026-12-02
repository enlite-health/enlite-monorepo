/**
 * `start` com `claim: true` (login do app, init devolveu claim_available): primeiro envio do claim. A ficha é achada no SERVIDOR pelo
 * e-mail do token; o cliente não manda id de ficha, telefone nem desafio. Port, repositórios e canal = dublês (nenhum Twilio real).
 */
import { Result } from '@shared/utils/Result';
import { StartPhoneVerificationUseCase } from '../StartPhoneVerificationUseCase';

jest.mock('@shared/logging', () => ({
  logger: { child: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }) },
  reportError: jest.fn(),
  safeErrorFields: () => ({ errorName: 'Error', code: null }),
}));

const FICHA = { id: 'w-imp', authUid: 'anacareimport_abc', phone: '5491155554242', isTest: false };

function build(opts: { ficha?: unknown; own?: unknown; absorbed?: boolean } = {}) {
  const workers = {
    findByAuthUid: jest.fn().mockResolvedValue(Result.ok(opts.own ?? null)),
    findByEmail: jest.fn().mockResolvedValue(Result.ok('ficha' in opts ? opts.ficha : FICHA)),
    findByPhoneCandidates: jest.fn(),
    hasAbsorbedRealLogin: jest.fn().mockResolvedValue(Result.ok(opts.absorbed ?? false)),
    updateAuthUid: jest.fn(),
  };
  const verification = { readState: jest.fn(), claimChallengePhone: jest.fn() };
  const otp = { start: jest.fn().mockResolvedValue({ challengeId: 'ch-9' }), check: jest.fn(), cancel: jest.fn() };
  const useCase = new StartPhoneVerificationUseCase(workers as never, verification as never, otp as never);
  return { useCase, otp, workers, verification };
}
const input = { authUid: 'uid-login-app', email: 'a@b.c', claim: true as const };

describe('start { claim: true }: primeiro envio do claim pelo e-mail do token', () => {
  it('ficha reclamável com telefone: OTP claim ao telefone DA FICHA; devolve challengeId e phoneHint (sem telefone inteiro); não liga auth_uid', async () => {
    const { useCase, otp, workers } = build();
    const r = await useCase.execute(input);

    expect(r.getValue()).toMatchObject({ status: 'SENT', code: 'CLAIM_PENDING', challengeId: 'ch-9', phoneHint: { countryCode: '+54', last4: '4242' } });
    expect(JSON.stringify(r.getValue())).not.toContain('5491155554242');
    expect(otp.start).toHaveBeenCalledTimes(1);
    expect(otp.start).toHaveBeenCalledWith(expect.objectContaining({
      workerId: 'w-imp', purpose: 'claim', phoneE164: '+5491155554242', requesterUid: 'uid-login-app', ctx: expect.objectContaining({ tokenEmail: 'a@b.c' }),
    }));
    expect(workers.updateAuthUid).not.toHaveBeenCalled();
  });

  it.each([
    ['e-mail sem ficha', { ficha: null }, 'CANDIDATE_NOT_FOUND'],
    ['ficha sem telefone', { ficha: { ...FICHA, phone: undefined } }, 'CANDIDATE_NOT_FOUND'],
    ['a ficha do e-mail é a PRÓPRIA conta', { own: { ...FICHA, id: 'w-imp' } }, 'CANDIDATE_NOT_FOUND'],
    ['ficha com login real (não reclamável)', { ficha: { ...FICHA, authUid: 'uid-firebase-da-dona' } }, 'NOT_IMPORTABLE'],
    ['ficha talentum_ (não reclamável)', { ficha: { ...FICHA, authUid: 'talentum_9f8e' } }, 'NOT_IMPORTABLE'],
    ['sobrevivente que absorveu login real', { absorbed: true }, 'NOT_IMPORTABLE'],
  ])('%s: %s, nenhum código enviado', async (_c, opts, erro) => {
    const { useCase, otp } = build(opts as never);
    const r = await useCase.execute(input);
    expect(r.error).toBe(erro);
    expect(otp.start).not.toHaveBeenCalled();
  });

  it('o reenvio por challengeId segue como antes: sem phoneHint na resposta', async () => {
    const { useCase, verification } = build();
    verification.claimChallengePhone.mockResolvedValue('5491155554242');
    const r = await useCase.execute({ authUid: 'uid-login-app', email: 'a@b.c', challengeId: 'ch-1' });
    expect(r.getValue()).toMatchObject({ status: 'SENT', code: 'CLAIM_PENDING' });
    expect(r.getValue()).not.toHaveProperty('phoneHint');
  });

  it('limite do canal (otp.start recusa RATE_LIMITED): sobe o mesmo código', async () => {
    const { useCase, otp } = build();
    otp.start.mockRejectedValue(new Error('RATE_LIMITED'));
    const r = await useCase.execute(input);
    expect(r.error).toBe('RATE_LIMITED');
  });
});
