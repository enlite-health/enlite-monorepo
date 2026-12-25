/**
 * prescreening-answers-route.e2e.test.ts @integration — spec 116 (T307, D-23).
 *
 * `GET .../vacancies/:vacancyId/workers/:workerId/prescreening-answers`: controller + cliente HTTP REAIS, banco real e um
 * prescreening-service FALSO (servidor local). Monta o controller em processo (o serviço falso precisa estar no mesmo
 * host que o teste; a célula `prescreening_answers:read` é provada em adminVacanciesRoutes.test.ts). Fixture inventada; canal real: nenhum.
 */
import http from 'http';
import { randomUUID } from 'crypto';
import type { AddressInfo } from 'net';
import express from 'express';
import axios from 'axios';
import { Pool } from 'pg';
import { PrescreeningAnswersController } from '../../src/modules/matching/interfaces/controllers/PrescreeningAnswersController';
import { HttpPrescreeningAnswersClient } from '../../src/modules/matching/infrastructure/HttpPrescreeningAnswersClient';
import { PgTalentumAnswersReader } from '../../src/modules/matching/infrastructure/PgTalentumAnswersReader';
import { PgPrescreeningReceiptReader } from '../../src/modules/matching/infrastructure/PgPrescreeningReceiptReader';
import { GetPrescreeningAnswersForApplicationUseCase } from '../../src/modules/matching/application/prescreening/GetPrescreeningAnswersForApplicationUseCase';
import type { PrescreeningAnswersGateway } from '../../src/modules/matching/application/ports/PrescreeningAnswersPorts';
import { resolveCanonicalWorkerId } from '../../src/shared/database/resolveCanonicalWorkerId';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const RUN = Date.now().toString(36);
const controllerFor = (pool: Pool, gateway: PrescreeningAnswersGateway) =>
  new PrescreeningAnswersController(new GetPrescreeningAnswersForApplicationUseCase(new PgPrescreeningReceiptReader(() => pool), gateway, (id) => resolveCanonicalWorkerId(pool, id), new PgTalentumAnswersReader(() => pool)));

const body = (sessionId: string) => ({
  sessionId,
  verdict: 'NOT_QUALIFIED',
  questions: [{
    questionId: randomUUID(), position: 1, text: 'Pergunta inventada 1', answer: 'Resposta inventada 1', status: 'GRADED',
    grade: { cumple: 'no', motivo: 'contradice' },
  }],
});

describe('prescreening-service: respostas da pré-seleção no monólito @integration', () => {
  let pool: Pool;
  let fake: http.Server;
  let app: http.Server;
  let fakeUrl: string;
  let appUrl: string;
  let job: string;
  const workers: string[] = [];
  const serviceCalls: string[] = [];
  let serviceMode: 'ok' | '404' | 'down' = 'ok';

  const mkWorker = async (tag: string, mergedInto: string | null = null) => {
    const id = (await pool.query(
      `INSERT INTO workers (auth_uid, email, status, country, timezone, merged_into_id)
       VALUES ($1, $2, 'REGISTERED', 'AR', 'America/Argentina/Buenos_Aires', $3) RETURNING id`,
      [`uid-g116-${tag}-${RUN}`, `g116-${tag}-${RUN}@e2e.test`, mergedInto],
    )).rows[0].id as string;
    workers.push(id);
    return id;
  };
  const receipt = async (sessionId: string, workerId: string, o: { type?: string; source?: string; at?: string } = {}) =>
    pool.query(
      `INSERT INTO prescreening_event_receipt (event_id, session_id, worker_id, job_posting_id, event_type, verdict, score, source, occurred_at, card_outcome)
       VALUES ($1, $2, $3, $4, $5, 'QUALIFIED', 7.50, $6, $7, 'CARD_MOVED')`,
      [randomUUID(), sessionId, workerId, job, o.type ?? 'ANALYZED', o.source ?? 'engine', o.at ?? '2026-12-11T10:00:00Z'],
    );
  const get = (workerId: string) =>
    axios.get(`${appUrl}/vacancies/${job}/workers/${workerId}/prescreening-answers`, { validateStatus: () => true });

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    job = (await pool.query(`INSERT INTO job_postings (title, description, status) VALUES ($1, 'test', 'SEARCHING') RETURNING id`, [`CASO G116 ${RUN}`])).rows[0].id;

    fake = http.createServer((req, res) => {
      const m = /^\/internal\/v1\/sessions\/([^/]+)\/answers$/.exec(req.url ?? '');
      if (req.method !== 'GET' || !m) { res.statusCode = 400; res.end(); return; }
      serviceCalls.push(m[1]);
      if (serviceMode === '404') { res.statusCode = 404; res.end('{}'); return; }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(body(m[1])));
    });
    await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
    fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;

    const controller = controllerFor(pool, new HttpPrescreeningAnswersClient({ baseUrl: fakeUrl, authNone: true, timeoutMs: 1000 }));
    const a = express();
    a.get('/vacancies/:vacancyId/workers/:workerId/prescreening-answers', (req, res) => controller.get(req, res));
    app = http.createServer(a);
    await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
    appUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((r) => app.close(r));
    await new Promise((r) => fake.close(r));
    await pool.query(`DELETE FROM prescreening_event_receipt WHERE job_posting_id = $1`, [job]);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [[...workers].reverse()]);
    await pool.query(`DELETE FROM job_postings WHERE id = $1`, [job]);
    await pool.end();
  });

  beforeEach(() => { serviceMode = 'ok'; serviceCalls.length = 0; });

  it('com recibo do motor e serviço de pé → 200 SERVICE com o corpo do serviço', async () => {
    const w = await mkWorker('feliz');
    const session = randomUUID();
    await receipt(session, w);
    const res = await get(w);
    expect(res.status).toBe(200);
    expect(res.data.source).toBe('SERVICE');
    expect(res.data.sessionId).toBe(session);
    expect(res.data.questions[0]).toMatchObject({ answer: 'Resposta inventada 1', grade: { cumple: 'no', motivo: 'contradice' } });
    expect(serviceCalls).toEqual([session]);
  });

  it('sem recibo nenhum → 200 NONE e 0 chamada ao serviço', async () => {
    const res = await get(await mkWorker('nenhum'));
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ source: 'NONE' });
    expect(serviceCalls).toEqual([]);
  });

  it('quem parou no meio (só recibo IN_PROGRESS da prestadora) → SERVICE', async () => {
    const w = await mkWorker('parou');
    const session = randomUUID();
    await receipt(session, w, { type: 'IN_PROGRESS', source: 'worker' });
    expect((await get(w)).data).toMatchObject({ source: 'SERVICE', sessionId: session });
  });

  it('respondeu pela Talentum → 200 TALENTUM na ordem de resposta, sem chamar o serviço', async () => {
    const w = await mkWorker('talentum');
    const pre = (await pool.query(
      `INSERT INTO talentum_prescreenings (talentum_prescreening_id, talentum_profile_id, worker_id, job_posting_id, job_case_name, status)
       VALUES ($1, $1, $2, $3, 'CASO inventado', 'NOT_QUALIFIED') RETURNING id`, [`g116-${RUN}`, w, job])).rows[0].id;
    const perguntas: string[] = [];
    for (const [n, at] of [[2, '2026-05-01T10:02:00Z'], [1, '2026-05-01T10:01:00Z']] as const) {
      const q = (await pool.query(
        `INSERT INTO talentum_questions (question_id, question, response_type) VALUES ($1, $2, 'text') RETURNING id`, [`g116-${RUN}-${n}`, `Pergunta antiga ${n}`])).rows[0].id;
      perguntas.push(q);
      await pool.query(
        `INSERT INTO talentum_prescreening_responses (prescreening_id, question_id, answer, response_source, created_at) VALUES ($1, $2, $3, 'prescreening', $4)`,
        [pre, q, `Resposta antiga ${n}`, at]);
    }
    try {
      const res = await get(w);
      expect(res.status).toBe(200);
      expect(res.data).toMatchObject({
        source: 'TALENTUM', verdict: 'NOT_QUALIFIED',
        questions: [{ position: 1, text: 'Pergunta antiga 1', answer: 'Resposta antiga 1' }, { position: 2, text: 'Pergunta antiga 2', answer: 'Resposta antiga 2' }],
      });
      expect(serviceCalls).toEqual([]);
    } finally {
      await pool.query(`DELETE FROM talentum_prescreenings WHERE id = $1`, [pre]);
      await pool.query(`DELETE FROM talentum_questions WHERE id = ANY($1::uuid[])`, [perguntas]);
    }
  });

  it('recibo existe e o serviço está parado → 502 UNAVAILABLE (nunca NONE)', async () => {
    const w = await mkWorker('parado');
    await receipt(randomUUID(), w);
    const down = new HttpPrescreeningAnswersClient({ baseUrl: 'http://127.0.0.1:1', authNone: true, timeoutMs: 500 });
    const a = express();
    a.get('/vacancies/:vacancyId/workers/:workerId/prescreening-answers', (req, res) => controllerFor(pool, down).get(req, res));
    const s = http.createServer(a);
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    try {
      const res = await axios.get(`http://127.0.0.1:${(s.address() as AddressInfo).port}/vacancies/${job}/workers/${w}/prescreening-answers`, { validateStatus: () => true });
      expect(res.status).toBe(502);
      expect(res.data).toEqual({ source: 'UNAVAILABLE' });
    } finally {
      await new Promise((r) => s.close(r));
    }
  });

  it('404 do serviço para sessão que tem recibo → 502 UNAVAILABLE (nunca NONE)', async () => {
    const w = await mkWorker('404');
    await receipt(randomUUID(), w);
    serviceMode = '404';
    const res = await get(w);
    expect(res.status).toBe(502);
    expect(res.data).toEqual({ source: 'UNAVAILABLE' });
  });

  it('recibo com o worker_id cru de um cadastro fundido e candidatura no canônico → SERVICE', async () => {
    const canonico = await mkWorker('canon');
    const fundido = await mkWorker('fundido', canonico);
    const session = randomUUID();
    await receipt(session, fundido);
    const res = await get(canonico);
    expect(res.status).toBe(200);
    expect(res.data.source).toBe('SERVICE');
    expect(serviceCalls).toEqual([session]);
  });

  it('vários recibos do mesmo worker → o mais recente', async () => {
    const w = await mkWorker('recente');
    const velha = randomUUID();
    const nova = randomUUID();
    await receipt(velha, w, { at: '2026-12-01T10:00:00Z' });
    await receipt(nova, w, { at: '2026-12-10T10:00:00Z' });
    expect((await get(w)).data.sessionId).toBe(nova);
  });

  it('id que não é uuid → 400', async () => {
    const res = await axios.get(`${appUrl}/vacancies/${job}/workers/nao-e-uuid/prescreening-answers`, { validateStatus: () => true });
    expect(res.status).toBe(400);
  });
});
