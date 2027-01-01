/** Spec 148, DF-6: the three deletion use cases read the person BEFORE the deletion and revoke AFTER the account is gone. */
import * as admin from 'firebase-admin';
import { Result } from '@shared/utils/Result';
import { DeleteUserUseCase } from '../DeleteUserUseCase';
import { DeleteAdminUserUseCase } from '../DeleteAdminUserUseCase';
import { DeleteUserByEmailUseCase } from '../DeleteUserByEmailUseCase';

jest.mock('../../infrastructure/AdminRepository', () => ({
  AdminRepository: jest.fn().mockImplementation(() => ({
    isLastManager: async () => false,
    deleteByFirebaseUid: async () => { steps.push('database'); },
  })),
}));
jest.mock('firebase-admin', () => ({ auth: jest.fn() }));

const UID = 'uid-synthetic';
const ROOT = '00000000-0000-0000-0000-000000000148';
const steps: string[] = [];
const step = <T>(name: string, value: T) => async (): Promise<T> => { steps.push(name); return value; };

const repo = { existsByFirebaseUid: jest.fn(), deleteUserComplete: jest.fn(), findByEmail: jest.fn() };
const google = { deleteUser: jest.fn(), deleteUserByEmail: jest.fn() };
const loginRemoval = { markDeleted: jest.fn() };
const chatAccess = { personToRevoke: jest.fn(), afterRemoval: jest.fn() };

beforeEach(() => {
  steps.length = 0;
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  repo.existsByFirebaseUid.mockReset().mockResolvedValue(Result.ok(true));
  repo.deleteUserComplete.mockReset().mockImplementation(step('database', Result.ok()));
  repo.findByEmail.mockReset().mockResolvedValue(Result.ok({ firebase_uid: UID }));
  google.deleteUser.mockReset().mockImplementation(step('identity', Result.ok()));
  google.deleteUserByEmail.mockReset().mockImplementation(step('identity', Result.ok()));
  loginRemoval.markDeleted.mockReset().mockImplementation(step('markDeleted', undefined));
  chatAccess.personToRevoke.mockReset().mockImplementation(step('read', ROOT));
  chatAccess.afterRemoval.mockReset().mockImplementation(step('revoke', undefined));
  (admin.auth as unknown as jest.Mock).mockReturnValue({ deleteUser: step('identity', undefined) });
});

const email = 'x@example.test';
const self = () => new DeleteUserUseCase(repo as never, google as never, loginRemoval, chatAccess as never).execute({ authUid: UID });
const staff = () => new DeleteAdminUserUseCase(loginRemoval, chatAccess as never).execute(UID);
const byEmail = () => new DeleteUserByEmailUseCase(repo as never, google as never, loginRemoval, chatAccess as never).execute({ email });

describe.each([
  ['DeleteUserUseCase', self],
  ['DeleteAdminUserUseCase', staff],
  ['DeleteUserByEmailUseCase', byEmail],
])('%s', (_name, run) => {
  it('reads the person first, revokes right after the login is marked removed', async () => {
    expect((await run()).isSuccess).toBe(true);
    expect(steps).toEqual(['read', 'identity', 'markDeleted', 'revoke', 'database']);
    expect(chatAccess.personToRevoke).toHaveBeenCalledWith(UID);
    expect(chatAccess.afterRemoval).toHaveBeenCalledWith(ROOT, UID);
  });

  it('the person cannot be read → nothing is deleted', async () => {
    chatAccess.personToRevoke.mockRejectedValue(new Error('db'));
    expect((await run()).isFailure).toBe(true);
    expect(steps).toEqual([]);
  });

  it('the login cannot be marked removed → no revocation', async () => {
    loginRemoval.markDeleted.mockRejectedValue(new Error('db'));
    expect((await run()).isFailure).toBe(true);
    expect(chatAccess.afterRemoval).not.toHaveBeenCalled();
  });
});

describe('DeleteUserByEmailUseCase, Firebase failed and the account leaves the database only', () => {
  beforeEach(() => google.deleteUserByEmail.mockImplementation(step('identity', Result.fail('x'))));

  it('revokes after the database delete succeeded', async () => {
    expect((await byEmail()).isSuccess).toBe(true);
    expect(steps).toEqual(['read', 'identity', 'database', 'revoke']);
    expect(chatAccess.afterRemoval).toHaveBeenCalledWith(ROOT, UID);
  });

  it('the database delete failed → the account is still there, no revocation', async () => {
    repo.deleteUserComplete.mockResolvedValue(Result.fail('x'));
    expect((await byEmail()).isFailure).toBe(true);
    expect(chatAccess.afterRemoval).not.toHaveBeenCalled();
  });
});
