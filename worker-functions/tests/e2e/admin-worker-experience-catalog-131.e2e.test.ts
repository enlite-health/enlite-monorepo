/**
 * admin-worker-experience-catalog-131.e2e.test.ts
 *
 * Spec 131 / fase 0 (T005) — BO-05: a API do admin aceita `sin_experiencia` misturado com outro valor e
 * valor fora do catálogo. Os casos (1) e (2) nascem VERMELHOS: o conserto (catálogo no domínio + schema
 * que recusa) vem na T105.
 *
 *   (1) ['sin_experiencia','adicciones'] -> 400 E `experience_types` no banco igual ao de antes
 *   (2) ['sin_experiencia','valor_inventado'] -> 400
 *   controles (verdes): ['sin_experiencia'] -> 200 · ['adicciones'] -> 200 ·
 *     prestadora semeada com valor legado fora do catálogo (`ELDERLY_CARE`) re-salva o mesmo valor -> 200
 *
 * Catálogo = os 11 valores de `TRASTORNO_OPTIONS` (GeneralInfoFormFields.tsx) + `sin_experiencia`.
 * Massa sintética: linha crua em `workers`, e-mail fictício, sem PII real. Usa MockAuth (stack local).
 */

import { Pool } from 'pg';
import { createApiClient, getMockToken, waitForBackend } from './helpers';

const DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';

const SUFFIX = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

describe('PATCH /api/admin/workers/:id/profile — catálogo de experiência (spec 131: BO-05)', () => {
  const api = createApiClient();
  let pool: Pool;
  let adminToken: string;
  const ids: string[] = [];

  const authHeaders = () => ({ headers: { Authorization: `Bearer ${adminToken}` } });

  async function seedWorker(tag: string, experienceTypes: string[]): Promise<string> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, status, country, timezone, profession, experience_types)
       VALUES ($1, $2, 'REGISTERED', 'AR', 'America/Argentina/Buenos_Aires', 'CAREGIVER', $3::text[])
       RETURNING id`,
      [`uid-w131-exp-${SUFFIX}-${tag}`, `w131-exp-${SUFFIX}-${tag}@w131.test`, experienceTypes],
    );
    ids.push(rows[0].id);
    return rows[0].id;
  }

  async function storedExperience(id: string): Promise<string[]> {
    const { rows } = await pool.query<{ experience_types: string[] }>(
      'SELECT experience_types FROM workers WHERE id = $1',
      [id],
    );
    return rows[0].experience_types;
  }

  const patch = (id: string, experienceTypes: string[]) =>
    api.patch(`/api/admin/workers/${id}/profile`, { experienceTypes }, authHeaders());

  beforeAll(async () => {
    await waitForBackend(api);
    adminToken = await getMockToken(api, {
      uid: 'w131-exp-admin-e2e',
      email: 'w131-exp-admin@e2e.local',
      role: 'admin',
    });
    pool = new Pool({ connectionString: DATABASE_URL });
  }, 60000);

  afterAll(async () => {
    if (pool) {
      if (ids.length > 0) {
        await pool.query('DELETE FROM worker_admin_audit_log WHERE worker_id = ANY($1::uuid[])', [ids]);
        await pool.query('DELETE FROM workers WHERE id = ANY($1::uuid[])', [ids]);
      }
      await pool.end();
    }
  });

  describe('recusa (vermelho hoje)', () => {
    it("(1) ['sin_experiencia','adicciones'] -> 400 e o banco não muda", async () => {
      const id = await seedWorker('mix', ['TEA']);
      const before = await storedExperience(id);

      const res = await patch(id, ['sin_experiencia', 'adicciones']);

      expect(res.status).toBe(400);
      expect(await storedExperience(id)).toEqual(before);
    });

    it("(2) ['sin_experiencia','valor_inventado'] -> 400", async () => {
      const id = await seedWorker('invented', ['TEA']);

      const res = await patch(id, ['sin_experiencia', 'valor_inventado']);

      expect(res.status).toBe(400);
    });
  });

  describe('controles (verdes hoje, devem continuar verdes)', () => {
    it("['sin_experiencia'] -> 200", async () => {
      const id = await seedWorker('only-sin', ['TEA']);

      const res = await patch(id, ['sin_experiencia']);

      expect(res.status).toBe(200);
      expect(await storedExperience(id)).toEqual(['sin_experiencia']);
    });

    it("['adicciones'] -> 200", async () => {
      const id = await seedWorker('only-adic', ['TEA']);

      const res = await patch(id, ['adicciones']);

      expect(res.status).toBe(200);
      expect(await storedExperience(id)).toEqual(['adicciones']);
    });

    it("prestadora com valor legado ELDERLY_CARE re-salva ['ELDERLY_CARE'] -> 200", async () => {
      const id = await seedWorker('legacy', ['ELDERLY_CARE']);

      const res = await patch(id, ['ELDERLY_CARE']);

      expect(res.status).toBe(200);
      expect(await storedExperience(id)).toEqual(['ELDERLY_CARE']);
    });
  });
});
