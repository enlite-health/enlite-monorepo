import type { Pool } from 'pg';
import { CedarClientPolicyEngine } from '../CedarClientPolicyEngine';
import { ClientEntityLoader, type ClientOwnershipReader, type PersonBootstrap } from '../ClientEntityLoader';
import { ClientRouteAuthorizationEngine, governsAction } from '../createClientPolicyEngine';
import { staffGroupGoverns } from '../StaffOrClientEngine';
import type { AreaRegistryReader } from '../../application/ListPersonAreasUseCase';
import type { AuthContext } from '../../domain/Auth';
import { CLIENT_POLICIES as POLICIES, CLIENT_SCHEMA as schema } from '../policies';

// `VerifyOwnPhone`: o login SEM ficha (zero áreas) passa pela porta do OTP; `worker:update` segue negando esse mesmo login.
// Dados 100% sintéticos.
const P1 = '00000000-0000-4000-8000-000000000001';
const SEM_FICHA = 'uid-sem-ficha';
const bootstrap: PersonBootstrap = { ensurePerson: async (uid) => (uid === SEM_FICHA ? P1 : null) };
const registry: AreaRegistryReader = { hasWorkerInTree: async () => false, storedMemberships: async () => [] };
const ownership: ClientOwnershipReader = { rootOf: async (pid) => pid, workerOwnerRoot: async () => null };
const ctx = (uid: string) => ({ principal: { id: uid, roles: [], accountType: 'worker' } }) as unknown as AuthContext;

const route = () =>
  new ClientRouteAuthorizationEngine(
    new CedarClientPolicyEngine({ schema, policies: POLICIES, entityProvider: new ClientEntityLoader(bootstrap, registry, ownership) }),
    { query: async () => ({ rows: [] }) } as unknown as Pool, // sem ficha: o lookup da ficha própria volta vazio
  );

describe('ação VerifyOwnPhone (account:verify_phone) — porta do OTP para login sem ficha', () => {
  it('login SEM ficha e SEM área care:worker → allowed, pela política da Account', async () => {
    const d = await route().checkPermission(ctx(SEM_FICHA), { type: 'account' }, 'verify_phone');
    expect(d.allowed).toBe(true);
  });

  it('CONTROLE: o MESMO login em worker:update continua negado (é por isso que a rota precisava da ação nova)', async () => {
    const d = await route().checkPermission(ctx(SEM_FICHA), { type: 'worker' }, 'update');
    expect(d.allowed).toBe(false);
  });

  it('login desconhecido (sem pessoa) → negado, nunca allowed', async () => {
    const d = await route().checkPermission(ctx('uid-desconhecido'), { type: 'account' }, 'verify_phone');
    expect(d.allowed).toBe(false);
  });

  it('STAFF que também é prestador (com ficha e care:worker): passava em worker:update e continua passando em account:verify_phone', async () => {
    const W1 = '00000000-0000-4000-8000-0000000000a1';
    const staffCtx = { principal: { id: SEM_FICHA, roles: ['admin'], accountType: 'staff' } } as unknown as AuthContext;
    const comFicha = new ClientRouteAuthorizationEngine(
      new CedarClientPolicyEngine({
        schema,
        policies: POLICIES,
        entityProvider: new ClientEntityLoader(bootstrap, { hasWorkerInTree: async () => true, storedMemberships: async () => [] }, { rootOf: async (p) => p, workerOwnerRoot: async () => P1 }),
      }),
      { query: async () => ({ rows: [{ id: W1 }] }) } as unknown as Pool,
    );
    expect((await comFicha.checkPermission(staffCtx, { type: 'worker' }, 'update')).allowed).toBe(true); // antes
    expect((await comFicha.checkPermission(staffCtx, { type: 'account' }, 'verify_phone')).allowed).toBe(true); // depois
  });

  it('o Cedar governa o par; o staff-group NÃO o declara/governa (conta staff segue no mesmo caminho do user:delete)', () => {
    expect(governsAction({ type: 'account' }, 'verify_phone')).toBe(true);
    expect(staffGroupGoverns(() => true)('account', 'verify_phone')).toBe(false);
  });
});
