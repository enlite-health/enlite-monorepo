import type { Request, Response, NextFunction } from 'express';
import { requireBearerApiKey } from '../requireBearerApiKey';

const KEY_CTX = {
  principal: { id: 'service:triage-service', type: 'service' },
  credentials: { type: 'api_key', token: 'k', scopes: [] },
  metadata: {},
} as never;

async function call(authorization: string | undefined, lookup: (t: string) => unknown) {
  const req = { headers: authorization ? { authorization } : {} } as unknown as Request;
  const res = { status: jest.fn().mockReturnThis(), end: jest.fn().mockReturnThis() } as unknown as Response;
  const next = jest.fn() as NextFunction;
  await requireBearerApiKey({ tryAuthenticateAsApiKey: lookup as never })(req, res, next);
  return { req, res, next };
}

describe('requireBearerApiKey — só a chave de serviço, nunca token de pessoa', () => {
  it('chave de serviço válida no Bearer: segue, com o authContext do serviço', async () => {
    const { req, next } = await call('Bearer luz-key', (t) => (t === 'luz-key' ? KEY_CTX : null));
    expect(next).toHaveBeenCalledTimes(1);
    expect((req as unknown as { authContext: unknown }).authContext).toBe(KEY_CTX);
  });

  it('token de staff (não é chave cadastrada): 401, sem tentar outro caminho', async () => {
    const { res, next } = await call('Bearer firebase-staff-token', () => null);
    expect((res.status as jest.Mock).mock.calls[0][0]).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('sem Authorization: 401', async () => {
    const { res, next } = await call(undefined, () => KEY_CTX);
    expect((res.status as jest.Mock).mock.calls[0][0]).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });
});
