/**
 * PgDailyReportExistence contra POSTGRES REAL: "esta guarda já tem informe?" (D840). Controle positivo: informe semeado (cifrado, marcador CIFRADO-ESPIA)
 * é visto; guarda sem informe, outro dia e outro prestador NÃO são. Dado 100% sintético.
 *   DATABASE_URL=... npx jest --config jest.config.repo.js PgDailyReportExistence --maxWorkers=2
 */
import { Pool } from 'pg';
import { v4 as uuidv4 } from 'uuid';
import { PgDailyReportExistence } from '../../src/modules/case/infrastructure/PgDailyReportExistence';
import { catalogoItens, inserirPti, semearGuarda, limparGuarda, type Guarda } from '../e2e/helpers/seedDailyReport092';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@127.0.0.1:5461/enlite_e2e';
const TAG = 'e2e599-exist';

describe('PgDailyReportExistence (Postgres real)', () => {
  let pool: Pool;
  let g: Guarda;
  let g2: Guarda;

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 3 });
    await limparGuarda(pool, TAG);
    const cat = await catalogoItens(pool);
    g = await semearGuarda(pool, `${TAG}-a`);
    g2 = await semearGuarda(pool, `${TAG}-b`);
    const pti = await inserirPti(pool, { patientId: g.patientId, serviceId: g.serviceId, start: '2026-01-01', end: '2027-12-31', objectiveIds: [cat.objSn], activityIds: [cat.actSn] });
    await pool.query(
      `INSERT INTO daily_reports (id, worker_id, slot_id, on_date, pti_version_id, narrative_encrypted, narrative_source, device_submitted_at, app_version)
       VALUES ($1, $2, $3, $4, $5, 'CIFRADO-ESPIA', 'TYPED', now(), '1.0.0')`,
      [uuidv4(), g.workerId, g.slotSegId, g.onDate, pti],
    );
  });
  afterAll(async () => {
    await limparGuarda(pool, TAG);
    await pool.end();
  });

  it('guarda COM informe → a chave vem; guarda de outro prestador, outro dia e lista vazia → não', async () => {
    const existence = new PgDailyReportExistence(pool);
    const keys = await existence.submittedKeys([
      { workerId: g.workerId, slotId: g.slotSegId, onDate: g.onDate },
      { workerId: g2.workerId, slotId: g2.slotSegId, onDate: g2.onDate },
      { workerId: g.workerId, slotId: g.slotSegId, onDate: '2020-01-06' },
    ]);
    expect([...keys]).toEqual([`${g.workerId}|${g.slotSegId}|${g.onDate}`]);
    expect((await existence.submittedKeys([])).size).toBe(0);
  });
});
