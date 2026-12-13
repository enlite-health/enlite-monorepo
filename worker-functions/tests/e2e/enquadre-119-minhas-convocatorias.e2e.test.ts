/**
 * Spec 119 (T105, CA-1 e CA-2) — `GET /api/workers/me/enquadres` e `PUT /api/workers/me/enquadres/:eventId/response` pela borda
 * (HTTP real + Postgres real; token de worker do mock auth). Massa sintética (e-mails @e2e.test, paciente "Ficticia"), apagada no
 * afterAll. Nenhum canal externo. Mata (sabotagem → vermelho): tirar `ends_at > now()` do GET · tirar o helper de participação
 * ativa · aceitar workerId de fora · trocar a ordem 1-4 das recusas · gravar fora de evento aberto.
 */
import { Pool } from 'pg';
import { AxiosInstance } from 'axios';
import { createApiClient, waitForBackend } from './helpers';
import { createWorker, getWorkerToken, type JourneyWorker } from './worker-onboarding-journey.helpers';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const UID = 'uid-e2e-119r';

describe('spec 119 — minhas convocatórias de encuadre (GET/PUT pela borda) @integration', () => {
  const api: AxiosInstance = createApiClient();
  let pool: Pool;
  let me: JourneyWorker, other: JourneyWorker;
  let token: string;
  let patientId: string, caseNumber: number;
  const postingIds: string[] = [];
  const ev: Record<string, string> = {};
  const bearer = () => ({ headers: { Authorization: `Bearer ${token}` }, validateStatus: () => true });
  let seq = 0;

  async function evento(
    key: string, startsSql: string, endsSql: string, opts: { status?: string; workerId?: string; released?: 'removed' | 'cancelled' } = {},
  ): Promise<void> {
    const cancelled = opts.status === 'cancelled';
    // a trava 518 é "um evento aberto por prestador × vaga": cada cenário tem a sua vaga
    const postingId = (await pool.query(
      `INSERT INTO job_postings (title, patient_id, status, is_draft, country, is_test, case_number)
       VALUES ($1,$2,'SEARCHING',false,'AR',true,$3) RETURNING id`, [`QA 119 resposta ${RUN} ${key}`, patientId, caseNumber])).rows[0].id;
    postingIds.push(postingId);
    ev[key] = (await pool.query(
      `INSERT INTO enquadre_events (job_posting_id, country, host_email, host_display_name, starts_at, ends_at, event_code, created_by_uid,
                                    meet_link, status, cancelled_at, cancelled_by_uid)
       VALUES ($1,'AR',$2,'Entrevistadora Uno', ${startsSql}, ${endsSql}, $3, $4, $5, $6, ${cancelled ? 'now()' : 'NULL'}, ${cancelled ? '$4' : 'NULL'}) RETURNING id`,
      [postingId, `host.e2e119r.${RUN}@e2e.test`, `ENC-${RUN.slice(-4).toUpperCase()}${String(++seq).padStart(2, '0')}`, UID,
        key === 'futuro' ? 'https://meet.example.invalid/x' : null, opts.status ?? 'open'])).rows[0].id;
    await pool.query(
      `INSERT INTO enquadre_event_participants (event_id, job_posting_id, worker_id, added_by_uid, released_at, release_kind)
       VALUES ($1,$2,$3,$4, ${opts.released ? 'now()' : 'NULL'}, $5)`,
      [ev[key], postingId, opts.workerId ?? me.id, UID, opts.released ?? null]);
  }

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    me = await createWorker(api, '119r');
    other = await createWorker(api, '119ro');
    token = await getWorkerToken(api, me);
    caseNumber = Math.floor(Math.random() * 1e6) + 940000000;
    patientId = (await pool.query(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, is_test) VALUES ($1,'Ficticia','Teste','AR',true) RETURNING id`,
      [`e2e-119r-${RUN}`])).rows[0].id;
    await evento('futuro', `now() + interval '1 day'`, `now() + interval '1 day 1 hour'`);
    await evento('depois', `now() + interval '2 days'`, `now() + interval '2 days 1 hour'`);
    await evento('iniciado', `now() - interval '1 hour'`, `now() + interval '1 hour'`);
    await evento('terminado', `now() - interval '3 hours'`, `now() - interval '2 hours'`);
    await evento('cancelado', `now() + interval '3 days'`, `now() + interval '3 days 1 hour'`, { status: 'cancelled', released: 'cancelled' });
    await evento('removido', `now() + interval '4 days'`, `now() + interval '4 days 1 hour'`, { released: 'removed' });
    await evento('alheio', `now() + interval '5 days'`, `now() + interval '5 days 1 hour'`, { workerId: other.id });
  }, 90000);

  afterAll(async () => {
    await pool.query(`DELETE FROM enquadre_event_participants WHERE job_posting_id = ANY($1::uuid[])`, [postingIds]);
    await pool.query(`DELETE FROM enquadre_events WHERE job_posting_id = ANY($1::uuid[])`, [postingIds]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [postingIds]);
    await pool.query(`DELETE FROM patients WHERE id = $1`, [patientId]);
    for (const w of [me, other]) await pool.query(`DELETE FROM workers WHERE id = $1`, [w.id]).catch(() => {});
    await pool.end();
  });

  it('401 sem token (GET e PUT)', async () => {
    expect((await api.get('/api/workers/me/enquadres', { validateStatus: () => true })).status).toBe(401);
    expect((await api.put(`/api/workers/me/enquadres/${ev.futuro}/response`, { response: 'confirmed' }, { validateStatus: () => true })).status).toBe(401);
  });

  it('CA-1: GET lista só as participações ativas e não terminadas, por início crescente, só as do token', async () => {
    const r = await api.get('/api/workers/me/enquadres', bearer());
    expect(r.status).toBe(200);
    expect(r.data.enquadres.map((e: { eventId: string }) => e.eventId)).toEqual([ev.iniciado, ev.futuro, ev.depois]);
    const f = r.data.enquadres.find((e: { eventId: string }) => e.eventId === ev.futuro);
    expect(f).toEqual({
      eventId: ev.futuro, startsAt: expect.any(String), endsAt: expect.any(String), caseNumber: String(caseNumber),
      meetLink: 'https://meet.example.invalid/x', workerResponse: null, workerRespondedAt: null,
    });
    expect(Object.keys(f).sort()).toEqual(['caseNumber', 'endsAt', 'eventId', 'meetLink', 'startsAt', 'workerRespondedAt', 'workerResponse']);
    expect(r.data.enquadres.find((e: { eventId: string }) => e.eventId === ev.depois).meetLink).toBeNull();
  });

  it('CA-2: PUT grava, devolve o item no formato do GET e a resposta pode ser trocada até o início', async () => {
    const a = await api.put(`/api/workers/me/enquadres/${ev.futuro}/response`, { response: 'confirmed' }, bearer());
    expect(a.status).toBe(200);
    expect(a.data).toMatchObject({ eventId: ev.futuro, workerResponse: 'confirmed', caseNumber: String(caseNumber) });
    expect(typeof a.data.workerRespondedAt).toBe('string');
    const b = await api.put(`/api/workers/me/enquadres/${ev.futuro}/response`, { response: 'declined' }, bearer());
    expect(b.status).toBe(200);
    expect(b.data.workerResponse).toBe('declined');
    const g = (await api.get('/api/workers/me/enquadres', bearer())).data.enquadres.find((e: { eventId: string }) => e.eventId === ev.futuro);
    expect(g.workerResponse).toBe('declined');
  });

  it('recusas: 400 corpo inválido · 404 evento alheio/removido/inexistente/não-uuid · 409 cancelado · 409 iniciado', async () => {
    const put = (id: string, body: unknown) => api.put(`/api/workers/me/enquadres/${id}/response`, body, bearer());
    const inv = await put(ev.futuro, { response: 'maybe' });
    expect([inv.status, inv.data.code]).toEqual([400, 'INVALID_RESPONSE']);
    expect((await put(ev.futuro, {})).data.code).toBe('INVALID_RESPONSE');
    expect([(await put(ev.alheio, { response: 'confirmed' })).status, (await put(ev.alheio, { response: 'confirmed' })).data.code]).toEqual([404, 'ENQUADRE_NOT_FOUND']);
    expect((await put(ev.removido, { response: 'confirmed' })).data.code).toBe('ENQUADRE_NOT_FOUND');
    expect((await put('00000000-0000-4000-8000-000000000000', { response: 'confirmed' })).status).toBe(404);
    expect((await put('nao-e-uuid', { response: 'confirmed' })).data.code).toBe('ENQUADRE_NOT_FOUND');
    const can = await put(ev.cancelado, { response: 'confirmed' });
    expect([can.status, can.data.code]).toEqual([409, 'ENQUADRE_NOT_OPEN']);
    const ini = await put(ev.iniciado, { response: 'confirmed' });
    expect([ini.status, ini.data.code]).toEqual([409, 'ENQUADRE_STARTED']);
    const ter = await put(ev.terminado, { response: 'confirmed' });
    expect([ter.status, ter.data.code]).toEqual([409, 'ENQUADRE_STARTED']);
  });

  it('as recusas não gravam nada, e o workerId do corpo/consulta é ignorado (identidade só pelo token)', async () => {
    await api.put(`/api/workers/me/enquadres/${ev.alheio}/response?workerId=${other.id}`, { response: 'confirmed', workerId: other.id }, bearer());
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM enquadre_event_participants WHERE job_posting_id = ANY($1::uuid[]) AND worker_response IS NOT NULL AND event_id <> $2`,
      [postingIds, ev.futuro]);
    expect(rows[0].n).toBe(0);
  });
});
