/**
 * `DocExpiryRepository.findExpiringSoon` contra o esquema REAL das migrations (sem mock): a view
 * `workers_docs_expiry_alert` expõe `*_status` (096), e a consulta lia colunas booleanas que não existem.
 * Só precisa do banco. Dados sintéticos.
 */
import { Pool } from 'pg';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const TAG = `docexp-${Date.now()}`;

describe('workers_docs_expiry_alert × findExpiringSoon (esquema real)', () => {
  const pool = new Pool({ connectionString: DATABASE_URL });
  const ids: Record<string, string> = {};

  /** `dias` = deslocamento de cada validade em relação a CURRENT_DATE; null = sem data. */
  async function prestador(nome: string, dias: [number | null, number | null, number | null], status = 'REGISTERED'): Promise<void> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, country, timezone, status, is_test)
       VALUES ($1, $2, 'AR', 'America/Argentina/Buenos_Aires', $3, true) RETURNING id`,
      [`${TAG}-${nome}`, `${TAG}-${nome}@e2e.test`, status],
    );
    ids[nome] = rows[0].id;
    await pool.query(
      `INSERT INTO worker_documents (worker_id, documents_status, criminal_record_expiry, insurance_expiry, professional_reg_expiry)
       VALUES ($1, 'pending', CURRENT_DATE + $2::int, CURRENT_DATE + $3::int, CURRENT_DATE + $4::int)`,
      [ids[nome], ...dias],
    );
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = DATABASE_URL;
    await prestador('vencido', [-1, null, null]);
    await prestador('a_vencer', [null, 10, 90]);
    await prestador('registro', [null, null, 0]);
    await prestador('em_dia', [90, 30, null]);
    await prestador('sem_data', [null, null, null]);
    await prestador('incompleto', [-1, -1, -1], 'INCOMPLETE_REGISTER');
  });

  afterAll(async () => {
    const todos = Object.values(ids);
    await pool.query(`DELETE FROM worker_documents WHERE worker_id = ANY($1::uuid[])`, [todos]);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [todos]);
    await pool.end();
    const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
    await DatabaseConnection.getInstance().close();
  });

  it('lista só REGISTERED com documento vencido ou a vencer, com as flags derivadas do estado', async () => {
    const { DocExpiryRepository } = await import('../../src/modules/audit/infrastructure/AuditRepositories');
    const lista = await new DocExpiryRepository().findExpiringSoon();
    const porNome = Object.fromEntries(
      Object.entries(ids).map(([nome, id]) => [nome, lista.find((d) => d.workerId === id)]),
    );
    const flags = (nome: string) => {
      const d = porNome[nome]!;
      return [
        d.criminalExpired, d.criminalExpiringSoon,
        d.insuranceExpired, d.insuranceExpiringSoon,
        d.profregExpired, d.profregExpiringSoon,
      ];
    };

    expect(flags('vencido')).toEqual([true, false, false, false, false, false]);
    expect(flags('a_vencer')).toEqual([false, false, false, true, false, false]);
    expect(flags('registro')).toEqual([false, false, false, false, false, true]);
    expect(porNome.em_dia).toBeUndefined(); // 30 dias já é VALID na view (`<`, não `<=`)
    expect(porNome.sem_data).toBeUndefined();
    expect(porNome.incompleto).toBeUndefined();
  });
});
