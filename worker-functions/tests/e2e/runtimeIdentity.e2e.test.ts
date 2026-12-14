import { randomBytes } from 'crypto';
import { Client } from 'pg';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';

/**
 * Card #57 (DEC PR-2E, S57.dev.1): o LOGIN de runtime não é dono e não manda no cluster.
 *
 * Motivo: dono de tabela ignora RLS sem FORCE, e quem tem CREATEROLE (ou é membro de cloudsqlsuperuser) cria role e
 * troca posse. Este teste cria um login com o formato do alvo — LOGIN, membro SÓ de app_runtime — e prova, conectado
 * COMO ELE, os dois negativos. O oráculo é o Postgres (SQLSTATE 42501 + mensagem), não uma lista no código.
 *
 * ⚠️ O CI roda como superuser e o banco local não tem o usuário IAM real: o que se prova aqui é a CLASSE de identidade
 * (membro de grupo, sem CREATEROLE, sem posse). Que o usuário IAM do Cloud SQL tem exatamente esse formato é medição
 * em Cloud SQL (S57.infra.4), não deste teste.
 */
const LOGIN = `rt_identity_${randomBytes(4).toString('hex')}`;
const SENHA = randomBytes(16).toString('hex'); // só deste teste, só deste banco descartável
const ROLE_ALVO = `rt_alvo_${randomBytes(4).toString('hex')}`;

function comoLogin(): Client {
  const u = new URL(DATABASE_URL);
  return new Client({ host: u.hostname, port: Number(u.port || 5432), database: u.pathname.slice(1), user: LOGIN, password: SENHA });
}

describe('identidade de runtime não-dono (banco real)', () => {
  let admin: Client;
  let rt: Client;

  beforeAll(async () => {
    admin = new Client({ connectionString: DATABASE_URL });
    await admin.connect();
    await admin.query(`CREATE ROLE ${LOGIN} LOGIN PASSWORD '${SENHA}' NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS`);
    await admin.query(`GRANT app_runtime TO ${LOGIN}`);
    rt = comoLogin();
    await rt.connect();
  });

  afterAll(async () => {
    await rt?.end();
    await admin?.query(`DROP ROLE IF EXISTS ${ROLE_ALVO}`);
    await admin?.query(`DROP ROLE IF EXISTS ${LOGIN}`);
    await admin?.end();
  });

  it('o login conectado é o de runtime, membro de app_runtime (não de app_system), sem CREATEROLE e sem posse de tabela', async () => {
    const r = await rt.query(
      `SELECT current_user AS u,
              pg_has_role(current_user, 'app_runtime', 'MEMBER') AS membro,
              pg_has_role(current_user, 'app_system', 'MEMBER') AS membro_sistema,
              (SELECT rolcreaterole OR rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) AS poderoso,
              (SELECT count(*)::int FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user) AS tabelas_proprias`,
    );
    expect(r.rows[0]).toEqual({ u: LOGIN, membro: true, membro_sistema: false, poderoso: false, tabelas_proprias: 0 });
  });

  it('RESET ROLE; CREATE ROLE x → permission denied', async () => {
    await rt.query('RESET ROLE');
    await expect(rt.query(`CREATE ROLE ${ROLE_ALVO}`)).rejects.toThrow(/permission denied/);
  });

  it('ALTER TABLE patients OWNER TO <runtime> → must be owner', async () => {
    await rt.query('RESET ROLE');
    await expect(rt.query(`ALTER TABLE patients OWNER TO ${LOGIN}`)).rejects.toThrow(/must be owner/);
  });

  it('controle: o MESMO CREATE ROLE funciona para quem tem CREATEROLE (o teste enxerga a diferença)', async () => {
    await admin.query(`CREATE ROLE ${ROLE_ALVO}`);
    const r = await admin.query(`SELECT 1 FROM pg_roles WHERE rolname = $1`, [ROLE_ALVO]);
    expect(r.rowCount).toBe(1);
  });
});
