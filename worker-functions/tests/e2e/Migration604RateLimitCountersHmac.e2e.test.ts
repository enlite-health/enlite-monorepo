/**
 * Migration 604 — apaga os contadores `otp-phone-*` (sha256 puro, órfãos após o HMAC) e corrige o COMMENT de rate_limit_counters.
 * Contra POSTGRES REAL, como o runner (BEGIN; sql; COMMIT). Só chaves sintéticas; nenhum telefone, nenhum canal real.
 */
import fs from 'fs';
import path from 'path';
import { Pool } from 'pg';

const DATABASE_URL =
  process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const SQL_604 = fs.readFileSync(path.join(__dirname, '..', '..', 'migrations', '604_rate_limit_counters_hmac_e_comment.sql'), 'utf8');
const SINTETICAS = ['otp-phone-win:t604-a', 'otp-phone-day:t604-b', 'otp-ddi:t604-598:2030-01-01', 'pv-start-uid:t604-c'];

describe('migration 604 — rate_limit_counters', () => {
  let pool: Pool;
  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool.query(`DELETE FROM rate_limit_counters WHERE key LIKE '%t604-%'`); await pool.end(); });

  async function aplica(): Promise<void> {
    const c = await pool.connect();
    try { await c.query('BEGIN'); await c.query(SQL_604); await c.query('COMMIT'); } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  }

  it('apaga só otp-phone-win/otp-phone-day; as outras chaves ficam; roda 2x', async () => {
    for (const k of SINTETICAS) {
      await pool.query(`INSERT INTO rate_limit_counters (key, hits, reset_at) VALUES ($1, 1, NOW() + interval '1 hour') ON CONFLICT (key) DO NOTHING`, [k]);
    }
    await aplica();
    await aplica();
    const { rows } = await pool.query<{ key: string }>(`SELECT key FROM rate_limit_counters WHERE key LIKE '%t604-%' ORDER BY key`, []);
    expect(rows.map((r) => r.key)).toEqual(['otp-ddi:t604-598:2030-01-01', 'pv-start-uid:t604-c']);
    const left = await pool.query(`SELECT 1 FROM rate_limit_counters WHERE key LIKE 'otp-phone-%'`);
    expect(left.rowCount).toBe(0);
  });

  it('o COMMENT não diz mais "sem PII" e nomeia pepper e expurgo', async () => {
    await aplica();
    const { rows } = await pool.query<{ t: string; c: string }>(
      `SELECT obj_description('rate_limit_counters'::regclass, 'pg_class') AS t, col_description('rate_limit_counters'::regclass, 1) AS c`,
    );
    expect(rows[0].t).not.toMatch(/sem PII/i);
    expect(rows[0].t).toMatch(/OTP_PHONE_PEPPER/);
    expect(rows[0].t).toMatch(/MessagingRetentionService/);
    expect(rows[0].c).toMatch(/HMAC/);
  });
});
