/**
 * A disposable database shaped like production: every table belongs to `enlite_app`, a login that is NOT a superuser, and the real
 * migrations ran as it. The database of the suite belongs to a superuser, which ignores row security even with FORCE and proves nothing
 * about it. Same mold as agentes-veredicto-fk-dono-078.
 */
import { execFileSync } from 'child_process';
import * as path from 'path';
import { Pool } from 'pg';
import { dropLoginRoles, ensureLoginRole, urlFor } from './loginRoles';

const BASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const RUNNER = path.join(__dirname, '..', '..', '..', 'scripts', 'run-migrations-docker.js');
const OWNER = 'enlite_app';
const PASSWORD = 'e2e-synthetic';
// The plain owner cannot create extensions; in Cloud SQL the cloudsqlsuperuser does it.
const EXTENSIONS = ['uuid-ossp', 'btree_gist', 'fuzzystrmatch', 'pg_trgm', 'postgis', 'unaccent'];

export interface PlainOwnerDb {
  /** Superuser of the cluster: seeds and reads everything back. */
  admin: Pool;
  /** Connects as production does today. */
  owner: Pool;
  /** Member of `app_runtime` with a country identity, as the stage. */
  runtime: Pool;
  drop(): Promise<void>;
}

/** `pool.end()` resolves before the server closes the backends, and FORCE would kill one still leaving: 57P01 in a client nobody listens to. Any login counts. */
async function waitForNoConnections(cluster: Pool, database: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const open = async () => (await cluster.query(`SELECT 1 FROM pg_stat_activity WHERE datname = $1 AND backend_type = 'client backend'`, [database])).rows.length;
  while ((await open()) > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
}

export async function createPlainOwnerDb(name: string): Promise<PlainOwnerDb> {
  const cluster = new Pool({ connectionString: BASE_URL, max: 1 });
  const login = `${name}_runtime`;
  const found = await cluster.query<{ strong: boolean }>(`SELECT rolsuper OR rolbypassrls AS strong FROM pg_roles WHERE rolname = $1`, [OWNER]);
  if (found.rows[0]?.strong) throw new Error(`${OWNER} ignores row security in this cluster: the test would measure nothing`);
  const createdOwner = found.rowCount === 0;
  if (createdOwner) await cluster.query(`CREATE ROLE ${OWNER} LOGIN NOSUPERUSER CREATEROLE`);
  await cluster.query(`ALTER ROLE ${OWNER} PASSWORD '${PASSWORD}'`);
  await cluster.query(`CREATE DATABASE ${name} OWNER ${OWNER}`);

  const inDb = new URL(BASE_URL);
  inDb.pathname = `/${name}`;
  const admin = new Pool({ connectionString: inDb.toString(), max: 4 });
  for (const extension of EXTENSIONS) await admin.query(`CREATE EXTENSION IF NOT EXISTS "${extension}"`);
  const ownerUrl = urlFor(inDb.toString(), OWNER, PASSWORD);
  execFileSync('node', [RUNNER], { env: { ...process.env, DATABASE_URL: ownerUrl }, stdio: 'pipe' });
  await ensureLoginRole(admin, login, PASSWORD, 'app_runtime');

  const owner = new Pool({ connectionString: ownerUrl, max: 4 });
  const runtime = new Pool({ connectionString: urlFor(inDb.toString(), login, PASSWORD), max: 4, options: '-c app.user_country=AR' });
  return {
    admin, owner, runtime,
    drop: async () => {
      await Promise.all([owner.end(), runtime.end(), admin.end()]);
      await waitForNoConnections(cluster, name);
      await cluster.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); // FORCE: last resort, for a connection the test left open
      await dropLoginRoles(cluster, [login]);
      if (createdOwner) await cluster.query(`DROP ROLE IF EXISTS ${OWNER}`).catch(() => undefined); // other databases may still use it
      await cluster.end();
    },
  };
}
