jest.mock('@shared/logging', () => ({ reportError: jest.fn(), toSafeError: (e: unknown) => e, logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@shared/database/DatabaseConnection', () => ({ DatabaseConnection: { getInstance: () => ({ getPool: () => ({}) }) } }));

import { Request, Response } from 'express';
import { MyOpenPrescreeningController } from '../MyOpenPrescreeningController';
import type { GetMyOpenPrescreening } from '../../../application/GetMyOpenPrescreening';

function mk(user: unknown, headers: Record<string, string> = {}): [Request, Response] {
  const json = jest.fn().mockReturnThis();
  const status = jest.fn().mockReturnValue({ json });
  return [{ user, headers } as unknown as Request, { json, status } as unknown as Response];
}
const statusOf = (res: Response) => (res.status as unknown as jest.Mock).mock.calls[0][0];
const bodyOf = (res: Response) => ((res.status as unknown as jest.Mock).mock.results[0].value.json as jest.Mock).mock.calls[0][0];

describe('MyOpenPrescreeningController.getMine (spec 120)', () => {
  const execute = jest.fn();
  const ctrl = new MyOpenPrescreeningController({ execute } as unknown as GetMyOpenPrescreening);
  beforeEach(() => jest.clearAllMocks());

  it('200 com { jobPostingId } e o uid do TOKEN (header de identidade alheio é ignorado)', async () => {
    execute.mockResolvedValueOnce({ jobPostingId: 'j1' });
    const [req, res] = mk({ uid: 'uid-token' }, { 'x-auth-uid': 'OUTRO' });
    await ctrl.getMine(req, res);
    expect([statusOf(res), bodyOf(res)]).toEqual([200, { jobPostingId: 'j1' }]);
    expect(execute).toHaveBeenCalledWith('uid-token');
  });

  it('401 sem uid no token, sem tocar o use case', async () => {
    const [req, res] = mk(undefined);
    await ctrl.getMine(req, res);
    expect(statusOf(res)).toBe(401);
    expect(execute).not.toHaveBeenCalled();
  });

  it('500 sem detalhe em erro inesperado', async () => {
    execute.mockRejectedValueOnce(new Error('segredo interno'));
    const [req, res] = mk({ uid: 'uid-token' });
    await ctrl.getMine(req, res);
    expect(statusOf(res)).toBe(500);
    expect(JSON.stringify(bodyOf(res))).not.toContain('segredo');
  });
});
