/**
 * Rota #305 (`DELETE /api/admin/users/by-email`) — porta do Google Identity Toolkit (card #72, T287).
 * O adapter vem de FORA (`new AdminController(identity)`); o `GoogleIdentityService` real só nasce na montagem (`src/index.ts`).
 * Apagar conta no Google é efeito real e irreversível: aqui NADA toca a rede. O módulo do adapter é mockado só para CONTAR
 * construções (exigimos 0) e o `fetch` global é espiado (exigimos 0). Banco e login-removal são mockados no módulo.
 */
const mockFindByEmail = jest.fn();
const mockDeleteComplete = jest.fn();
const mockMarkDeleted = jest.fn();
const mockRealCtor = jest.fn();

jest.mock('../../../infrastructure/GoogleIdentityService', () => ({ GoogleIdentityService: mockRealCtor }));
jest.mock('../../../infrastructure/UserRepository', () => ({
  UserRepository: jest.fn().mockImplementation(() => ({ findByEmail: mockFindByEmail, deleteUserComplete: mockDeleteComplete })),
}));
jest.mock('../../../infrastructure/PgLoginRemovalRepository', () => ({
  PgLoginRemovalRepository: jest.fn().mockImplementation(() => ({ markDeleted: mockMarkDeleted })),
}));
jest.mock('../../../infrastructure/AdminRepository', () => ({ AdminRepository: jest.fn() }));
jest.mock('../../../application/CreateAdminUserUseCase', () => ({ CreateAdminUserUseCase: jest.fn() }));
jest.mock('../../../application/ListAdminUsersUseCase', () => ({ ListAdminUsersUseCase: jest.fn() }));
jest.mock('../../../application/DeleteAdminUserUseCase', () => ({ DeleteAdminUserUseCase: jest.fn(), LAST_MANAGER: 'last_manager' }));
jest.mock('../../../application/ResetAdminPasswordUseCase', () => ({ ResetAdminPasswordUseCase: jest.fn() }));
jest.mock('../../../application/GetAdminProfileUseCase', () => ({ GetAdminProfileUseCase: jest.fn() }));

import type { Request, Response } from 'express';
import { AdminController } from '../AdminController';
import type { GoogleIdentityService } from '../../../infrastructure/GoogleIdentityService';
import { Result } from '@shared/utils/Result';

function res(): Response & { status: jest.Mock; json: jest.Mock } {
  const r = { status: jest.fn(), json: jest.fn() } as unknown as Response & { status: jest.Mock; json: jest.Mock };
  r.status.mockReturnValue(r);
  return r;
}
const req = (body: unknown) => ({ body, user: { uid: 'uid-staff' } }) as unknown as Request;

describe('AdminController.deleteUserByEmail — adapter do Identity Toolkit injetado (#305)', () => {
  let fetchSpy: jest.SpyInstance;
  beforeEach(() => {
    [mockFindByEmail, mockDeleteComplete, mockMarkDeleted].forEach((m) => m.mockReset());
    mockFindByEmail.mockResolvedValue(Result.ok({ firebase_uid: 'uid-alvo' }));
    mockDeleteComplete.mockResolvedValue(Result.ok());
    mockMarkDeleted.mockResolvedValue(undefined);
    fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('rede proibida no teste');
    });
  });
  afterEach(() => fetchSpy.mockRestore());

  it('usa o stub injetado com o e-mail do body, 200, e nunca constrói o adapter real nem chama a rede', async () => {
    const deleteUserByEmail = jest.fn().mockResolvedValue(Result.ok());
    const controller = new AdminController({ deleteUserByEmail } as unknown as GoogleIdentityService);
    const r = res();
    await controller.deleteUserByEmail(req({ email: 'alvo@enlite.health' }), r);

    expect(deleteUserByEmail).toHaveBeenCalledTimes(1);
    expect(deleteUserByEmail).toHaveBeenCalledWith('alvo@enlite.health');
    expect(r.status).toHaveBeenCalledWith(200);
    expect(mockMarkDeleted).toHaveBeenCalledWith('uid-alvo', 'uid-staff');
    expect(mockRealCtor).toHaveBeenCalledTimes(0); // controle: morre se o adapter real voltar a nascer no controller/handler
    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });

  it('falha do adapter segue o tratamento de antes: continua o delete no banco, não marca login removido, 200', async () => {
    const deleteUserByEmail = jest.fn().mockResolvedValue(Result.fail('Google Identity credentials not configured'));
    const controller = new AdminController({ deleteUserByEmail } as unknown as GoogleIdentityService);
    const r = res();
    await controller.deleteUserByEmail(req({ email: 'alvo@enlite.health' }), r);

    expect(deleteUserByEmail).toHaveBeenCalledTimes(1);
    expect(mockMarkDeleted).not.toHaveBeenCalled();
    expect(mockDeleteComplete).toHaveBeenCalledWith('uid-alvo');
    expect(r.status).toHaveBeenCalledWith(200);
    expect(mockRealCtor).toHaveBeenCalledTimes(0);
    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });
});
