import type { Request, Response } from 'express';
import { PhoneVerificationController } from '../PhoneVerificationController';
import { Result } from '@shared/utils/Result';

jest.mock('@shared/logging', () => {
  const l = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { logger: { child: () => l }, reportError: jest.fn() };
});

async function start(body: unknown) {
  const startUc = { execute: jest.fn().mockResolvedValue(Result.ok({ status: 'SENT' })) };
  const status = jest.fn().mockReturnThis();
  const json = jest.fn();
  const res = { status, json } as unknown as Response;
  const req = { body, user: { uid: 'uid-teste-1', email: 'a@exemplo.test' }, headers: {} } as unknown as Request;
  await new PhoneVerificationController(startUc as never, {} as never).start(req, res);
  return { status, json, startUc };
}

describe('POST /phone-verification/start com { claim: true }', () => {
  it('só identidade do token + claim: um id/telefone alheio no corpo não entra no use case', async () => {
    const { startUc, status } = await start({ claim: true, workerId: 'ficha-alheia', candidateWorkerId: 'x' });
    expect(startUc.execute).toHaveBeenCalledWith({ authUid: 'uid-teste-1', email: 'a@exemplo.test', claim: true });
    expect(status).toHaveBeenCalledWith(200);
  });

  it('repassa consentAcceptedAt (texto) ao use case; o que não é texto vira vazio (INVALID_CONSENT_AT lá)', async () => {
    const hora = '2026-12-02T10:00:00Z';
    expect((await start({ claim: true, consentAcceptedAt: hora })).startUc.execute).toHaveBeenCalledWith(expect.objectContaining({ claim: true, consentAcceptedAt: hora }));
    expect((await start({ claim: true, consentAcceptedAt: 123 })).startUc.execute).toHaveBeenCalledWith(expect.objectContaining({ claim: true, consentAcceptedAt: '' }));
  });

  it('CONSENT_REQUIRED do use case vira 400 com o code', async () => {
    const startUc = { execute: jest.fn().mockResolvedValue(Result.fail('CONSENT_REQUIRED')) };
    const status = jest.fn().mockReturnThis();
    const json = jest.fn();
    const req = { body: { claim: true }, user: { uid: 'u', email: 'a@exemplo.test' }, headers: {} } as unknown as Request;
    await new PhoneVerificationController(startUc as never, {} as never).start(req, { status, json } as unknown as Response);
    expect(status).toHaveBeenCalledWith(400);
    expect(json).toHaveBeenCalledWith({ success: false, error: 'CONSENT_REQUIRED', code: 'CONSENT_REQUIRED' });
  });

  it.each([[{}], [{ claim: 'true' }], [{ claim: false }]])('corpo %j (sem phone, challengeId nem claim === true) segue 400 e não chama o use case', async (body) => {
    const { startUc, status } = await start(body);
    expect(status).toHaveBeenCalledWith(400);
    expect(startUc.execute).not.toHaveBeenCalled();
  });
});
