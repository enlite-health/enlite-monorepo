const mockLoggerError = jest.fn();
jest.mock('@shared/logging/Logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: mockLoggerError },
}));

import { PermissionDbQueryAccessGuard } from '../PermissionDbQueryAccessGuard';

const authz = (status: string, permissions: string[]) => ({
  resolve: jest.fn().mockResolvedValue({ status, permissions, groups: ['g'] }),
});
const staff = (found: boolean) => ({
  findByEmail: jest.fn().mockResolvedValue(found ? { firebaseUid: 'uid-1' } : null),
});

describe('PermissionDbQueryAccessGuard', () => {
  beforeEach(() => jest.clearAllMocks());

  it('staff ACTIVE com a célula -> true', async () => {
    const a = authz('ACTIVE', ['mcp_db_query:read']);
    const g = new PermissionDbQueryAccessGuard(staff(true), a);
    await expect(g.canQuery('a@x.com')).resolves.toBe(true);
    expect(a.resolve).toHaveBeenCalledWith('uid-1', expect.any(String));
  });

  it('staff sem a célula -> false', async () => {
    const g = new PermissionDbQueryAccessGuard(staff(true), authz('ACTIVE', ['worker:read']));
    await expect(g.canQuery('a@x.com')).resolves.toBe(false);
  });

  it('conta não ACTIVE com a célula -> false', async () => {
    const g = new PermissionDbQueryAccessGuard(staff(true), authz('SUSPENDED', ['mcp_db_query:read']));
    await expect(g.canQuery('a@x.com')).resolves.toBe(false);
  });

  it('email desconhecido -> false sem consultar permissão', async () => {
    const a = authz('ACTIVE', ['mcp_db_query:read']);
    const g = new PermissionDbQueryAccessGuard(staff(false), a);
    await expect(g.canQuery('x@x.com')).resolves.toBe(false);
    expect(a.resolve).not.toHaveBeenCalled();
  });

  it('erro -> false (fail-closed) e log sem o email', async () => {
    const g = new PermissionDbQueryAccessGuard(
      { findByEmail: jest.fn().mockRejectedValue(new Error('boom a@x.com')) },
      authz('ACTIVE', []),
    );
    await expect(g.canQuery('a@x.com')).resolves.toBe(false);
    expect(JSON.stringify(mockLoggerError.mock.calls)).not.toContain('a@x.com');
  });
});
