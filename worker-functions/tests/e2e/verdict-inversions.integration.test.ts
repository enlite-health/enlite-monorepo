/**
 * verdict-inversions.integration.test.ts @integration — spec 116 (T309, CA-7, D-16 / D-23).
 *
 * `listVerdictInversions` contra banco real, 11 casos, EXATAMENTE 2 inversões (as duas primeiras), uma delas pelo worker
 * canônico (cadastro fundido). Só humano do painel (`staff:`) inverte; sync, NULL, '', luz, worker_self, system não.
 * Fixture inventada; só ids e enums; canal real: nenhum.
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { actorSourceFromChangedBy, actorSourceSql } from '../../src/shared/audit/actorSource';
import { listVerdictInversions } from '../../src/modules/matching/infrastructure/VerdictInversionReadRepository';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const RUN = Date.now().toString(36);
const RECIBO_EM = '2026-12-01T10:00:00Z';
const MOVEU_EM = '2026-12-02T10:00:00Z';

describe('inversão do veredito do motor pelo humano (spec 116, CA-7) @integration', () => {
  let pool: Pool;
  let job: string;
  const workers: string[] = [];
  const sessions: Record<string, string> = {};

  const mkWorker = async (tag: string, mergedInto: string | null = null) => {
    const id = (await pool.query(
      `INSERT INTO workers (auth_uid, email, status, country, timezone, merged_into_id)
       VALUES ($1, $2, 'REGISTERED', 'AR', 'America/Argentina/Buenos_Aires', $3) RETURNING id`,
      [`uid-g116i-${tag}-${RUN}`, `g116i-${tag}-${RUN}@e2e.test`, mergedInto],
    )).rows[0].id as string;
    workers.push(id);
    return id;
  };
  const mkApp = async (worker: string) =>
    (await pool.query(
      `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'INVITED', 'talentum') RETURNING id`,
      [worker, job],
    )).rows[0].id as string;
  const receipt = async (name: string, worker: string, verdict: string, o: { outcome?: string; at?: string } = {}) => {
    const session = (sessions[name] ??= randomUUID());
    await pool.query(
      `INSERT INTO prescreening_event_receipt (event_id, session_id, worker_id, job_posting_id, event_type, verdict, score, source, occurred_at, received_at, card_outcome)
       VALUES ($1, $2, $3, $4, 'ANALYZED', $5, 7.50, 'engine', $6, $6, $7)`,
      [randomUUID(), session, worker, job, verdict, o.at ?? RECIBO_EM, o.outcome ?? 'CARD_MOVED'],
    );
  };
  const move = (appId: string, by: string | null, from: string, to: string) =>
    pool.query(
      `INSERT INTO worker_job_application_stage_history (application_id, field_name, old_value, new_value, changed_by, created_at)
       VALUES ($1, 'application_funnel_stage', $2, $3, $4, $5)`,
      [appId, from, to, by, MOVEU_EM],
    );
  // Caso simples: um worker, uma candidatura, um recibo, um movimento.
  const caso = async (name: string, verdict: string, by: string | null, from: string, to: string, o: { outcome?: string } = {}) => {
    const w = await mkWorker(name);
    const a = await mkApp(w);
    await receipt(name, w, verdict, o);
    await move(a, by, from, to);
    return w;
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    job = (await pool.query(`INSERT INTO job_postings (title, description, status) VALUES ($1, 'test', 'SEARCHING') RETURNING id`, [`CASO G116I ${RUN}`])).rows[0].id;

    // 1) NQ arrastado para fora de REJECTED pelo painel: INVERSÃO.
    await caso('c1', 'NOT_QUALIFIED', 'staff:u1', 'REJECTED', 'PRE_INTERVIEW');
    // 2) Q arrastado para recusado pelo painel, com o recibo no id do cadastro FUNDIDO e a candidatura no canônico: INVERSÃO.
    const vivo = await mkWorker('c2-vivo');
    const fundido = await mkWorker('c2-fundido', vivo);
    await receipt('c2', fundido, 'QUALIFIED');
    await move(await mkApp(vivo), 'staff:u2', 'PRE_INTERVIEW', 'REJECTED');
    // 3..8) quem não é humano do painel não inverte (todos QUALIFIED indo para REJECTED).
    await caso('c3', 'QUALIFIED', 'sync:prescreening-service', 'PRE_INTERVIEW', 'REJECTED');
    await caso('c4', 'QUALIFIED', null, 'PRE_INTERVIEW', 'REJECTED');
    await caso('c5', 'QUALIFIED', '', 'PRE_INTERVIEW', 'REJECTED');
    await caso('c6', 'QUALIFIED', 'luz:apply', 'PRE_INTERVIEW', 'REJECTED');
    await caso('c7', 'QUALIFIED', `worker_self:${RUN}`, 'PRE_INTERVIEW', 'REJECTED');
    await caso('c8', 'QUALIFIED', 'system:no-show', 'PRE_INTERVIEW', 'REJECTED');
    // 9) worker fundido, humano, mas o movimento NÃO contraria o veredito: não inverte.
    const vivo9 = await mkWorker('c9-vivo');
    const fundido9 = await mkWorker('c9-fundido', vivo9);
    await receipt('c9', fundido9, 'QUALIFIED');
    await move(await mkApp(vivo9), 'staff:u9', 'PRE_SCREENING', 'PRE_INTERVIEW');
    // 10) recibo SKIPPED_*: fora, mesmo com humano contrariando.
    await caso('c10', 'QUALIFIED', 'staff:u10', 'PRE_INTERVIEW', 'REJECTED', { outcome: 'SKIPPED_NO_VERDICT' });
    // 11) 2 sessões no par: vale a mais recente (QUALIFIED); o humano tirou de REJECTED, o que não contraria QUALIFIED.
    const w11 = await mkWorker('c11');
    await receipt('c11-velha', w11, 'NOT_QUALIFIED', { at: '2026-11-30T10:00:00Z' });
    await receipt('c11-nova', w11, 'QUALIFIED');
    await move(await mkApp(w11), 'staff:u11', 'REJECTED', 'PRE_INTERVIEW');
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM prescreening_event_receipt WHERE job_posting_id = $1`, [job]);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [[...workers].reverse()]);
    await pool.query(`DELETE FROM job_postings WHERE id = $1`, [job]);
    await pool.end();
  });

  it('CA-7: 11 casos → exatamente 2 inversões, a segunda pelo worker canônico', async () => {
    const mine = (await listVerdictInversions(pool)).filter((r) => r.job_posting_id === job);
    expect(mine.map((r) => r.session_id).sort()).toEqual([sessions.c1, sessions.c2].sort());
    const c2 = mine.find((r) => r.session_id === sessions.c2)!;
    expect(c2.worker_id).toBe(workers[1]); // o vivo, não o id cru do recibo
    expect(c2).toMatchObject({ engine_verdict: 'QUALIFIED', old_value: 'PRE_INTERVIEW', new_value: 'REJECTED', origem: 'admin_panel' });
    expect(Object.keys(c2)).not.toContain('changed_by');
  });

  it('o predicado do banco decide autoria como actorSourceFromChangedBy', async () => {
    for (const v of ['staff:x', 'luz:x', 'worker_self:x', 'system:x', 'sync:x', '', null]) {
      const r = await pool.query(`SELECT ${actorSourceSql('$1::text')} AS s`, [v]);
      expect(r.rows[0].s).toBe(actorSourceFromChangedBy(v));
    }
  });
});
