/**
 * worker-relink-check.e2e.test.ts @integration — 24 h after a login refused for an unverified e-mail, Cloud Tasks calls the internal route,
 * which says whether the record is still stuck. Real HTTP + real Postgres; synthetic data.
 */
import axios from 'axios';
import { Pool } from 'pg';
import { resourceIdHash } from '../../src/shared/audit/resourceAccessLog';

const API_URL = process.env.API_URL || 'http://localhost:8080';
const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const SECRET = process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only';
const TAG = `relink-check-${Date.now()}`;

describe('worker relink check @integration', () => {
  const pool = new Pool({ connectionString: DATABASE_URL, max: 2 });
  const http = axios.create({ baseURL: API_URL, validateStatus: () => true });
  let n = 0;

  async function newRecord(set = '', status = 'INCOMPLETE_REGISTER'): Promise<{ workerId: string; loginHash: string }> {
    n += 1;
    const uid = `anacareimport_${TAG}-${n}`;
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, country, status) VALUES ($1, $2, 'AR', $3) RETURNING id`, [uid, `${TAG}-${n}@e2e.local`, status]);
    if (set) await pool.query(`UPDATE workers SET ${set} WHERE id = $1`, [rows[0].id]);
    return { workerId: rows[0].id, loginHash: resourceIdHash(uid) };
  }
  const check = (body: unknown, secret: string | null = SECRET) =>
    http.post('/api/internal/workers/relink-check', body, { headers: secret ? { 'X-Internal-Secret': secret } : {} });

  afterAll(async () => {
    await pool.query(`UPDATE workers SET merged_into_id = NULL WHERE email LIKE $1`, [`${TAG}%`]);
    await pool.query(`DELETE FROM workers WHERE email LIKE $1`, [`${TAG}%`]);
    await pool.end();
  });

  it('same login as when it was blocked → still blocked', async () => {
    const r = await check(await newRecord());
    expect([r.status, r.data]).toEqual([200, { success: true, data: { stillBlocked: true } }]);
  });

  it('the person got in (login changed) → not blocked', async () => {
    const block = await newRecord();
    await pool.query(`UPDATE workers SET auth_uid = $2 WHERE id = $1`, [block.workerId, `${TAG}-real-login`]);
    expect((await check(block)).data.data).toEqual({ stillBlocked: false });
  });

  it('merged, disabled, deleted, test or missing record → not blocked', async () => {
    const survivor = await newRecord();
    const gone = [
      await newRecord(`merged_into_id = '${survivor.workerId}'`),
      await newRecord('', 'DISABLED'),
      await newRecord('deleted_at = NOW()'),
      await newRecord('is_test = true'),
      { workerId: '00000000-0000-4000-8000-000000000000', loginHash: survivor.loginHash },
    ];
    for (const block of gone) expect((await check(block)).data).toEqual({ success: true, data: { stillBlocked: false } });
  });

  it('no secret or wrong secret → refused; invalid body → 400', async () => {
    const block = await newRecord();
    expect((await check(block, null)).status).toBe(403);
    expect((await check(block, 'wrong')).status).toBe(403);
    expect((await check({ workerId: 'x' })).status).toBe(400);
  });
});
