/**
 * 133-informe-segue-merge.e2e.test.ts @integration — spec 133 C3: o informe diário resolve o uid de uma conta ABSORVIDA numa
 * união para a ficha sobrevivente, contra Postgres REAL. Sem a correção, o uid devolve o casco e a guarda (já reapontada para
 * a sobrevivente) some. Dono do banco (bypassa RLS): prova o SQL do caminho, não a RLS. Dado 100% sintético.
 */
import { Pool } from 'pg';
import { GetReportTemplatesUseCase } from '../../src/modules/case/application/dailyReport/GetReportTemplatesUseCase';
import { PgDailyReportRepository } from '../../src/modules/case/infrastructure/PgDailyReportRepository';
import { semearGuarda, limparGuarda, hojeAr, somaDias, type Guarda } from './helpers/seedDailyReport092';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const TAG = `e2e133-c3-${Date.now()}`;

describe('informe diário segue o merge (133 C3) @integration', () => {
  const pool = new Pool({ connectionString: DATABASE_URL, max: 3 });
  const repo = new PgDailyReportRepository(pool);
  let g: Guarda;
  let seq = 0;

  async function worker(opts: { status?: string; mergedInto?: string } = {}): Promise<{ id: string; uid: string }> {
    const uid = `${TAG}-w${++seq}`;
    const r = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, status, country, merged_into_id) VALUES ($1, $2, $3, 'AR', $4) RETURNING id`,
      [uid, `${uid}@e2e.local`, opts.status ?? 'REGISTERED', opts.mergedInto ?? null],
    );
    return { id: r.rows[0].id, uid };
  }

  const resolve = (uid: string) => repo.run((tx) => tx.workerIdByUid(uid));

  beforeAll(async () => { g = await semearGuarda(pool, TAG); });
  afterAll(async () => {
    await limparGuarda(pool, TAG);
    await pool.end();
  });

  it('uid absorvido → ficha sobrevivente', async () => {
    const survivor = await worker();
    const absorbed = await worker({ mergedInto: survivor.id });
    expect(await resolve(absorbed.uid)).toBe(survivor.id);
  });

  it('cadeia de duas fusões (A → B → C) → a viva final', async () => {
    const c = await worker();
    const b = await worker({ mergedInto: c.id });
    const a = await worker({ mergedInto: b.id });
    expect(await resolve(a.uid)).toBe(c.id);
  });

  it('ficha não unificada não muda; uid desconhecido e sobrevivente DISABLED → null', async () => {
    const alone = await worker();
    const disabled = await worker({ status: 'DISABLED' });
    const absorbed = await worker({ mergedInto: disabled.id });
    expect(await resolve(alone.uid)).toBe(alone.id);
    expect(await resolve(`${TAG}-nobody`)).toBeNull();
    expect(await resolve(absorbed.uid)).toBeNull();
  });

  it('moldes do informe com o uid absorvido = os da sobrevivente (a guarda não some)', async () => {
    const absorbed = await worker({ mergedInto: g.workerId });
    const today = await hojeAr(pool);
    const until = await somaDias(pool, today, 7);
    const templates = (uid: string) => new GetReportTemplatesUseCase(repo).execute({ uid, from: today, to: until, today });
    const own = await templates(g.authUid);
    expect(own.items.length).toBeGreaterThan(0);
    expect(await templates(absorbed.uid)).toEqual(own);
  });
});
