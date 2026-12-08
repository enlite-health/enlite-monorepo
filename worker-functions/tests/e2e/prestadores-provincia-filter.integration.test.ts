/**
 * prestadores-provincia-filter.integration.test.ts
 *
 * Filtro de PROVINCIA da listagem de prestadores (GET /api/admin/workers?state=)
 * contra Postgres REAL. Defeito medido em prd (02/12/2026): o dropdown oferecia
 * "Buenos Aires" e "Provincia de Buenos Aires" como opções separadas e o filtro
 * comparava a grafia literal — escolher uma não trazia os workers gravados na outra.
 *
 *   1. Provincia de Buenos Aires (qualquer grafia/alias) volta as 3 grafias da PBA
 *      e NÃO volta CABA, outra província nem quem não tem state.
 *   2. CABA volta "Ciudad Autónoma…" e o "Buenos Aires" cru com city=Buenos Aires.
 *   3. Outra província ("Córdoba") volta também a grafia inglesa "Córdoba Province".
 *   4. O dropdown (mesma função do getFilterOptions) tem UMA opção por província.
 *
 * Rodar isolado (o CI roda no job backend-e2e):
 *   cd worker-functions && npm run test:e2e:docker -- prestadores-provincia-filter
 */

import { Pool } from 'pg';
import { buildWorkerListWhereClause } from '../../src/modules/worker/interfaces/controllers/AdminWorkersListHelpers';
import { canonicalProvinceOption } from '../../src/shared/utils/normalizeLocationValue';

const DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';

const pool = new Pool({ connectionString: DATABASE_URL });

const SUFFIX = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
const EMAIL_LIKE = `prov-${SUFFIX}-%`;
const WORKER_IDS: string[] = [];

type Tag =
  | 'pbaCanon' | 'pbaBare' | 'pbaEn' | 'cabaCanon' | 'cabaBare' | 'cba' | 'cbaEn' | 'semState';
const W = {} as Record<Tag, string>;

const SEED: Array<[Tag, string | null, string]> = [
  ['pbaCanon', 'Provincia de Buenos Aires', 'Lanús'],
  ['pbaBare', 'Buenos Aires', 'Lanús'],
  ['pbaEn', 'Buenos Aires Province', 'Quilmes'],
  ['cabaCanon', 'Ciudad Autónoma de Buenos Aires', 'Palermo'],
  ['cabaBare', 'Buenos Aires', 'Buenos Aires'],
  ['cba', 'Córdoba', 'Villa Carlos Paz'],
  ['cbaEn', 'Córdoba Province', 'Cosquín'],
  ['semState', null, 'Lanús'],
];

async function makeWorkerWithArea(tag: Tag, state: string | null, city: string): Promise<void> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO workers (auth_uid, email, status, country, timezone)
     VALUES ($1, $2, 'REGISTERED', 'AR', 'America/Argentina/Buenos_Aires') RETURNING id`,
    [`uid-prov-${SUFFIX}-${tag}`, `prov-${SUFFIX}-${tag}@filter.test`],
  );
  W[tag] = rows[0].id;
  WORKER_IDS.push(rows[0].id);
  await pool.query(
    `INSERT INTO worker_service_areas (worker_id, city, state, country) VALUES ($1, $2, $3, 'AR')`,
    [rows[0].id, city, state],
  );
}

/** Roda o WHERE real da lista, restrito aos workers semeados aqui. */
async function idsMatchingState(state: string): Promise<string[]> {
  const { whereClause, params } = buildWorkerListWhereClause({ state, limit: '50', offset: '0' });
  const { rows } = await pool.query<{ id: string }>(
    `SELECT w.id FROM workers w ${whereClause} AND w.email LIKE $${params.length + 1}`,
    [...params, EMAIL_LIKE],
  );
  return rows.map((r) => r.id);
}

beforeAll(async () => {
  for (const [tag, state, city] of SEED) await makeWorkerWithArea(tag, state, city);
});

afterAll(async () => {
  if (WORKER_IDS.length) {
    await pool.query(`DELETE FROM worker_service_areas WHERE worker_id = ANY($1::uuid[])`, [WORKER_IDS]);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [WORKER_IDS]);
  }
  await pool.end();
});

describe('Prestadores — filtro de Provincia (banco real)', () => {
  it.each(['Provincia de Buenos Aires', 'Buenos Aires', 'Buenos Aires Province'])(
    'state=%s volta as 3 grafias da PBA e nenhum falso-positivo',
    async (state) => {
      const ids = await idsMatchingState(state);
      expect(ids.sort()).toEqual([W.pbaCanon, W.pbaBare, W.pbaEn].sort());
    },
  );

  it.each(['CABA', 'Ciudad Autónoma de Buenos Aires'])(
    'state=%s volta CABA, inclusive o "Buenos Aires" cru com city=Buenos Aires, e não a PBA',
    async (state) => {
      const ids = await idsMatchingState(state);
      expect(ids.sort()).toEqual([W.cabaCanon, W.cabaBare].sort());
    },
  );

  it('state=Córdoba volta "Córdoba" e "Córdoba Province"', async () => {
    const ids = await idsMatchingState('Córdoba');
    expect(ids.sort()).toEqual([W.cba, W.cbaEn].sort());
  });

  it('dropdown: uma opção por província (sem "Buenos Aires" solta nem "<X> Province")', async () => {
    const { rows } = await pool.query<{ state: string; city: string | null }>(
      `SELECT DISTINCT wsa.state, wsa.city FROM worker_service_areas wsa
       JOIN workers w ON w.id = wsa.worker_id
       WHERE w.email LIKE $1 AND wsa.state IS NOT NULL AND btrim(wsa.state) <> ''`,
      [EMAIL_LIKE],
    );
    const options = rows.map((r) => canonicalProvinceOption(r.state, r.city)).filter((v) => v !== null);
    expect([...new Set(options)].sort()).toEqual(['CABA', 'Córdoba', 'Provincia de Buenos Aires']);
  });
});
