/**
 * Spec 120 (entrada na raiz) — `GET /api/workers/me/prescreening/open` pela borda (HTTP real + Postgres real; token de worker do mock auth).
 * Massa sintética (e-mails @e2e.test, paciente "Ficticia"), apagada no afterAll. Só leitura; nenhum canal externo.
 * Mata (sabotagem → vermelho): tirar o filtro de worker · olhar qualquer recibo em vez do ÚLTIMO da sessão · tirar `received_at` do desempate ·
 * tirar `vacancyApplicableSql` (vaga apagada/despublicada/sem cópia vira destino) · pegar a mais antiga em vez da mais recente.
 */
import { Pool } from 'pg';
import { AxiosInstance } from 'axios';
import { createApiClient, waitForBackend } from './helpers';
import { createWorker, getWorkerToken, type JourneyWorker } from './worker-onboarding-journey.helpers';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

describe('spec 120 — questionário de pré-seleção aberto da própria prestadora (GET pela borda) @integration', () => {
  const api: AxiosInstance = createApiClient();
  let pool: Pool;
  let me: JourneyWorker, other: JourneyWorker;
  let token: string;
  let patientId: string;
  const postingIds: string[] = [];
  const vaga: Record<string, string> = {};
  const bearer = () => ({ headers: { Authorization: `Bearer ${token}` }, validateStatus: () => true });
  let seq = 0;

  async function criarVaga(key: string, opts: { status?: string; deleted?: boolean; semCopia?: boolean; draft?: boolean } = {}): Promise<void> {
    const { rows } = await pool.query(
      `INSERT INTO job_postings (title, patient_id, status, is_draft, country, is_test, case_number, deleted_at)
       VALUES ($1,$2,$3,$4,'AR',true,$5, ${opts.deleted ? 'now()' : 'NULL'}) RETURNING id`,
      [`QA 120 aberto ${RUN} ${key}`, patientId, opts.status ?? 'SEARCHING', opts.draft ?? false, 950000000 + ++seq],
    );
    vaga[key] = rows[0].id;
    postingIds.push(rows[0].id);
    if (!opts.semCopia) await pool.query(`INSERT INTO prescreening_questionnaire_load (job_posting_id) VALUES ($1)`, [rows[0].id]);
  }

  /** Recibo da sessão `sessao` na vaga `key`; `occ`/`rec` em segundos a partir de um instante fixo (negativo = antes). */
  async function recibo(sessao: string, key: string, tipo: string, occ: number, rec = occ, worker = me): Promise<void> {
    await pool.query(
      `INSERT INTO prescreening_event_receipt (event_id, session_id, worker_id, job_posting_id, event_type, source, occurred_at, received_at, card_outcome)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, 'engine', TIMESTAMPTZ '2026-12-10 12:00:00+00' + make_interval(secs => $5),
               TIMESTAMPTZ '2026-12-10 12:00:00+00' + make_interval(secs => $6), 'CARD_SAME_STAGE')`,
      [sessao, worker.id, vaga[key], tipo, occ, rec],
    );
  }
  const sess = (n: string) => `00000000-0000-4000-8120-${n.padStart(12, '0')}`;
  const aberta = async () => (await api.get('/api/workers/me/prescreening/open', bearer()));

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    me = await createWorker(api, '120q');
    other = await createWorker(api, '120qo');
    token = await getWorkerToken(api, me);
    patientId = (await pool.query(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, is_test) VALUES ($1,'Ficticia','Teste','AR',true) RETURNING id`,
      [`e2e-120q-${RUN}`])).rows[0].id;
    await criarVaga('a');
    await criarVaga('b');
    await criarVaga('apagada', { deleted: true });
    await criarVaga('semCopia', { semCopia: true });
    await criarVaga('deBaja', { status: 'DE_BAJA' });
    await criarVaga('rascunho', { draft: true });
  }, 90000);

  beforeEach(async () => {
    await pool.query(`DELETE FROM prescreening_event_receipt WHERE worker_id = ANY($1::uuid[])`, [[me.id, other.id]]);
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM prescreening_event_receipt WHERE worker_id = ANY($1::uuid[])`, [[me.id, other.id]]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [postingIds]);
    await pool.query(`DELETE FROM patients WHERE id = $1`, [patientId]);
    for (const w of [me, other]) await pool.query(`DELETE FROM workers WHERE id = $1`, [w.id]).catch(() => {});
    await pool.end();
  });

  it('401 sem token', async () => {
    expect((await api.get('/api/workers/me/prescreening/open', { validateStatus: () => true })).status).toBe(401);
  });

  it('sem recibo nenhum: { jobPostingId: null } (e só esse campo)', async () => {
    const r = await aberta();
    expect([r.status, r.data]).toEqual([200, { jobPostingId: null }]);
  });

  it('INITIATED e IN_PROGRESS como último evento = aberta', async () => {
    await recibo(sess('1'), 'a', 'INITIATED', 0);
    expect((await aberta()).data).toEqual({ jobPostingId: vaga.a });
    await recibo(sess('1'), 'a', 'IN_PROGRESS', 10);
    expect((await aberta()).data).toEqual({ jobPostingId: vaga.a });
  });

  it.each(['ANALYZED', 'COMPLETED', 'WITHDRAWN', 'EXPIRED', 'STATUS_CHANGED'])('último evento %s fecha a sessão', async (tipo) => {
    await recibo(sess('2'), 'a', 'INITIATED', 0);
    await recibo(sess('2'), 'a', 'IN_PROGRESS', 10);
    await recibo(sess('2'), 'a', tipo, 20);
    expect((await aberta()).data).toEqual({ jobPostingId: null });
  });

  it('o último é por occurred_at, não por ordem de chegada; empate em occurred_at desempata por received_at', async () => {
    // ANALYZED ocorreu DEPOIS mas chegou ANTES: a sessão está fechada
    await recibo(sess('3'), 'a', 'ANALYZED', 20, 5);
    await recibo(sess('3'), 'a', 'IN_PROGRESS', 10, 30);
    expect((await aberta()).data).toEqual({ jobPostingId: null });
    // mesmo occurred_at: quem chegou por último vale
    await recibo(sess('4'), 'b', 'INITIATED', 50, 50);
    await recibo(sess('4'), 'b', 'WITHDRAWN', 50, 40);
    expect((await aberta()).data).toEqual({ jobPostingId: vaga.b });
  });

  it('mais de uma aberta: a mais recente; fechar a mais recente devolve a outra', async () => {
    await recibo(sess('5'), 'a', 'INITIATED', 0);
    await recibo(sess('6'), 'b', 'INITIATED', 100);
    expect((await aberta()).data).toEqual({ jobPostingId: vaga.b });
    await recibo(sess('6'), 'b', 'EXPIRED', 200);
    expect((await aberta()).data).toEqual({ jobPostingId: vaga.a });
  });

  it('vaga apagada, sem cópia carregada, DE_BAJA ou rascunho não é destino: cai na seguinte aberta (ou null)', async () => {
    await recibo(sess('7'), 'a', 'INITIATED', 0);
    for (const k of ['apagada', 'semCopia', 'deBaja', 'rascunho']) await recibo(sess(`8${k.length}`), k, 'INITIATED', 500);
    expect((await aberta()).data).toEqual({ jobPostingId: vaga.a });
    await recibo(sess('7'), 'a', 'WITHDRAWN', 600);
    expect((await aberta()).data).toEqual({ jobPostingId: null });
  });

  it('recibo de OUTRA prestadora não aparece; o token decide quem é', async () => {
    await recibo(sess('9'), 'a', 'INITIATED', 0, 0, other);
    expect((await aberta()).data).toEqual({ jobPostingId: null });
  });
});
