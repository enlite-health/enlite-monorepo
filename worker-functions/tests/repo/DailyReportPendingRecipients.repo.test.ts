/**
 * DailyReportPendingRecipients contra POSTGRES REAL: a consulta de destinatários roda (iam.effective_permissions / iam.is_master_member existem)
 * e NÃO escreve em nenhuma tabela de grupo (contagem antes = depois). O teste também não escreve: só SELECT.
 *   DATABASE_URL=... npx jest --config jest.config.repo.js DailyReportPendingRecipients --maxWorkers=2
 */
import { Pool } from 'pg';
import { DailyReportPendingRecipients } from '../../src/modules/case/infrastructure/DailyReportPendingRecipients';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@127.0.0.1:5461/enlite_e2e';
const GROUP_TABLES = ['iam.permission_groups', 'iam.group_permissions', 'iam.user_groups', 'iam.group_country_scopes', 'iam.permission_group_changes'];

describe('DailyReportPendingRecipients (Postgres real)', () => {
  let pool: Pool;
  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool.end(); });

  const counts = async (): Promise<Record<string, number>> => {
    const out: Record<string, number> = {};
    for (const t of GROUP_TABLES) out[t] = Number((await pool.query(`SELECT count(*) AS n FROM ${t}`)).rows[0].n);
    return out;
  };

  it('resolve sem erro de SQL e deixa as 5 tabelas de grupo exatamente como estavam', async () => {
    const before = await counts();
    const r = await new DailyReportPendingRecipients(pool).resolve();
    expect(Array.isArray(r)).toBe(true);
    expect(await counts()).toEqual(before);
    expect(Object.keys(before)).toHaveLength(GROUP_TABLES.length);
  });
});
