/**
 * Spec 119 (T101) — trava de BANCO da migration 612: resposta do prestador na participação + canais de watch do Calendar.
 * Sem app, sem HTTP, sem canal real. Dados sintéticos (e-mails @example.test, nomes cifrados fictícios), limpos no afterAll.
 * Mata (sabotagem → vermelho): tirar o CHECK de domínio · tirar o CHECK de par · tirar o CHECK do rsvp_seen · tirar o CHECK
 * expires_at > created_at · tirar o índice de canal vivo · apagar um COMMENT · deixar o DELETE concedido.
 */
import fs from 'fs';
import path from 'path';
import { Pool } from 'pg';

const DATABASE_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const MIGRATION = path.join(__dirname, '../../migrations/612_enquadre_participant_worker_response.sql');
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

interface PgErr { code?: string; constraint?: string }
async function erroDe(fn: () => Promise<unknown>): Promise<PgErr | null> {
  try { await fn(); return null; } catch (e) { return e as PgErr; }
}

describe('spec 119 — migration 612 (resposta do prestador + canais de watch): banco', () => {
  let pool: Pool;
  let patientId: string, postingId: string, workerId: string, eventId: string, partId: string;

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    patientId = (await pool.query(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, is_test) VALUES ($1,'Ficticia','Teste','AR',true) RETURNING id`,
      [`e2e-119m-${RUN}`])).rows[0].id;
    postingId = (await pool.query(
      `INSERT INTO job_postings (title, patient_id, status, is_draft, country, is_test, case_number)
       VALUES ($1,$2,'SEARCHING',false,'AR',true,$3) RETURNING id`,
      [`QA 119 migration ${RUN}`, patientId, Math.floor(Math.random() * 1e8) + 900000000])).rows[0].id;
    workerId = (await pool.query(
      `INSERT INTO workers (auth_uid, email, country, timezone, status, first_name_encrypted, last_name_encrypted, is_test)
       VALUES ($1,$2,'AR','America/Argentina/Buenos_Aires','REGISTERED','cipher','cipher',true) RETURNING id`,
      [`enq119m-${RUN}`, `w.e2e119m.${RUN}@example.test`])).rows[0].id;
    eventId = (await pool.query(
      `INSERT INTO enquadre_events (job_posting_id, country, host_email, host_display_name, starts_at, ends_at, event_code, created_by_uid)
       VALUES ($1,'AR',$2,'Entrevistadora Uno', now() + interval '1 day', now() + interval '1 day 1 hour', $3, 'uid-e2e-119m') RETURNING id`,
      [postingId, `host.e2e119m.${RUN}@example.test`, `ENC-${RUN.slice(-6).toUpperCase().padStart(6, '0')}`])).rows[0].id;
    partId = (await pool.query(
      `INSERT INTO enquadre_event_participants (event_id, job_posting_id, worker_id, added_by_uid) VALUES ($1,$2,$3,'uid-e2e-119m') RETURNING id`,
      [eventId, postingId, workerId])).rows[0].id;
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM calendar_watch_channels WHERE calendar_id = $1`, [`cal-119m-${RUN}@example.test`]);
    await pool.query(`DELETE FROM enquadre_events WHERE id = $1`, [eventId]); // CASCADE leva a participação
    await pool.query(`DELETE FROM job_postings WHERE id = $1`, [postingId]);
    await pool.query(`DELETE FROM workers WHERE id = $1`, [workerId]);
    await pool.query(`DELETE FROM patients WHERE id = $1`, [patientId]);
    await pool.end();
  });

  const setResp = (resp: string | null, at: string | null) =>
    pool.query(`UPDATE enquadre_event_participants SET worker_response = $2, worker_responded_at = $3::timestamptz WHERE id = $1`,
      [partId, resp, at]);

  it('A1 idempotente: reaplicar o arquivo da migration 2× seguidas não dá erro', async () => {
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    for (let i = 0; i < 2; i++) {
      await pool.query('BEGIN'); // o runner envolve em transação (SET LOCAL)
      try { await pool.query(sql); await pool.query('COMMIT'); } catch (e) { await pool.query('ROLLBACK'); throw e; }
    }
  });

  it('A2 CA-3: valor fora do domínio é recusado pelo CHECK', async () => {
    const e = await erroDe(() => setResp('maybe', new Date().toISOString()));
    expect(e?.code).toBe('23514');
    expect(e?.constraint).toBe('enquadre_participant_worker_response_chk');
  });

  it('A3 CA-3: worker_response sem worker_responded_at (e o inverso) é recusado pelo CHECK de par', async () => {
    const a = await erroDe(() => setResp('confirmed', null));
    expect(a?.constraint).toBe('enquadre_participant_worker_response_pair_chk');
    const b = await erroDe(() => setResp(null, new Date().toISOString()));
    expect(b?.constraint).toBe('enquadre_participant_worker_response_pair_chk');
  });

  it('A4 valores válidos passam e voltar a NULL/NULL passa', async () => {
    expect(await erroDe(() => setResp('confirmed', new Date().toISOString()))).toBeNull();
    expect(await erroDe(() => setResp('declined', new Date().toISOString()))).toBeNull();
    expect(await erroDe(() => setResp(null, null))).toBeNull();
  });

  it('A5 calendar_rsvp_seen: só os 4 status do Google ou NULL', async () => {
    const upd = (v: string | null) => pool.query(`UPDATE enquadre_event_participants SET calendar_rsvp_seen = $2 WHERE id = $1`, [partId, v]);
    expect((await erroDe(() => upd('maybe')))?.constraint).toBe('enquadre_participant_calendar_rsvp_seen_chk');
    for (const v of ['needsAction', 'accepted', 'declined', 'tentative', null]) expect(await erroDe(() => upd(v))).toBeNull();
  });

  it('A6 canais de watch: expires_at > created_at e um só canal vivo por agenda', async () => {
    const cal = `cal-119m-${RUN}@example.test`;
    const ins = (ch: string, exp: string) => pool.query(
      `INSERT INTO calendar_watch_channels (calendar_id, channel_id, resource_id, token_sha256, expires_at)
       VALUES ($1,$2,'res','hash',$3::timestamptz)`, [cal, `${ch}-${RUN}`, exp]);
    expect((await erroDe(() => ins('ch0', '2000-01-01T00:00:00Z')))?.constraint).toBe('calendar_watch_channels_expiry_chk');
    expect(await erroDe(() => ins('ch1', '2999-01-01T00:00:00Z'))).toBeNull();
    expect((await erroDe(() => ins('ch2', '2999-01-01T00:00:00Z')))?.constraint).toBe('calendar_watch_channels_one_live');
  });

  it('A7 COMMENT: 1 na tabela nova e todas as 9 colunas dela + as 3 novas da participação', async () => {
    const r = await pool.query<{ t: string; n: string }>(
      `SELECT 'tabela' AS t, count(*)::text AS n FROM pg_description d JOIN pg_class c ON c.oid = d.objoid
        WHERE c.relname = 'calendar_watch_channels' AND d.objsubid = 0 AND d.description <> ''
       UNION ALL
       SELECT 'colunas', count(*)::text FROM pg_description d JOIN pg_class c ON c.oid = d.objoid
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = d.objsubid
        WHERE (c.relname = 'calendar_watch_channels'
           OR (c.relname = 'enquadre_event_participants' AND a.attname IN ('worker_response','worker_responded_at','calendar_rsvp_seen')))
          AND d.objsubid > 0 AND d.description <> ''`);
    expect(Object.fromEntries(r.rows.map((x) => [x.t, Number(x.n)]))).toEqual({ tabela: 1, colunas: 12 });
  });

  it('A8 o runtime não apaga canal (DELETE revogado), mas lê/grava', async () => {
    const r = await pool.query<{ p: string; ok: boolean }>(
      `SELECT p, has_table_privilege(role, 'calendar_watch_channels', p) AS ok
         FROM unnest(ARRAY['app_runtime','app_system']) AS role,
              unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) AS p
        WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role)`);
    expect(r.rows.length).toBeGreaterThan(0);
    for (const x of r.rows) expect(x.ok).toBe(x.p !== 'DELETE');
  });
});
