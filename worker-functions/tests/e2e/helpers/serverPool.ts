/**
 * serverPool — the server's own pool (`DatabaseConnection`), as each environment configures it (backend-stg.yml, backend-prd.yml),
 * over a database of `createPlainOwnerDb`.
 */
import type { Pool } from 'pg';
import { DatabaseConnection } from '../../../src/shared/database/DatabaseConnection';
import { criarEscopoDeEnv } from './admissionHarnessKit';
import { ensureLoginRole, urlFor } from './loginRoles';

const PASSWORD = 'e2e-synthetic';

export const SERVER_POOLS = [
  { name: 'stage: country RLS on, one system connection', tag: 'stage', rls: true, poolMax: '3', systemPoolMax: '1' },
  { name: 'production: country RLS off, connects as the owner', tag: 'prod', rls: false, poolMax: '5', systemPoolMax: '2' },
];

export interface ServerPoolTarget {
  /** Superuser of the cluster: creates the logins. */
  admin: Pool;
  database: string;
  runtimeLogin: string;
  systemLogin: string;
}

/** Whoever calls drops the two logins at the end. */
export async function openServerPool(
  config: (typeof SERVER_POOLS)[number],
  { admin, database, runtimeLogin, systemLogin }: ServerPoolTarget,
): Promise<{ pool: Pool; close(): Promise<void> }> {
  await ensureLoginRole(admin, runtimeLogin, PASSWORD, 'app_runtime');
  await ensureLoginRole(admin, systemLogin, PASSWORD, 'app_system');
  const url = new URL(process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e');
  url.pathname = `/${database}`;
  const env = criarEscopoDeEnv();
  env.setAll({
    DATABASE_URL: urlFor(url.toString(), config.rls ? runtimeLogin : 'enlite_app', PASSWORD),
    DATABASE_SYSTEM_URL: urlFor(url.toString(), systemLogin, PASSWORD),
    COUNTRY_RLS_ENABLED: String(config.rls),
    DB_POOL_MAX: config.poolMax,
    DB_SYSTEM_POOL_MAX: config.systemPoolMax,
  });
  const connection = DatabaseConnection.getInstance();
  return {
    pool: connection.getPool(),
    close: async () => {
      await connection.close();
      (DatabaseConnection as unknown as { instance?: DatabaseConnection }).instance = undefined; // the next environment builds its own
      env.restaurar();
    },
  };
}
