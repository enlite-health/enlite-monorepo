/**
 * Spec 123 T037 — rota pública GET/POST /regua/acao (link assinado do e-mail) contra Postgres real.
 * Router montado em processo com os adapters reais; nenhum e-mail sai (nem se envia aqui). Fixture sintética.
 */
import express from 'express';
import request from 'supertest';
import { Pool } from 'pg';
import { PgReguaRepository } from '../../src/modules/regua/infrastructure/PgReguaRepository';
import { PgReguaLinkActions } from '../../src/modules/regua/infrastructure/PgReguaLinkActions';
import { HmacActionTokens } from '../../src/modules/regua/infrastructure/HmacActionTokens';
import { createReguaActionHandlers } from '../../src/modules/regua/interfaces/reguaActionRoutes';
import { ACTION_TOKEN_TTL_SECONDS, type LinkAction } from '../../src/modules/regua/domain/actionToken';
import type { ReguaLinkActions } from '../../src/modules/regua/application/actionPorts';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const TAG = 'regua-acao-qa';
const SECRET = 'test-only-regua-e2e';

describe('GET/POST /regua/acao (DF-21, SUP-17)', () => {
  let pool: Pool;
  let repo: PgReguaRepository;
  let now = new Date();
  const workerIds: string[] = [];
  const postingIds: string[] = [];
  const tokens = new HmacActionTokens(SECRET);
  const spy: { calls: Array<[string, LinkAction]> } = { calls: [] };

  const build = (opts: { secret?: boolean; throws?: boolean } = {}) => {
    const real = new PgReguaLinkActions(pool, repo);
    // declinar/agendar ainda não têm efeito real (T039/T057): o espião prova que o POST chega com a ação certa.
    const actions: ReguaLinkActions = {
      run: (id, a, i) => {
        spy.calls.push([id, a]);
        return opts.throws ? Promise.reject(new Error('falhou para ficticio.qa@example.test')) : real.run(id, a, i);
      },
    };
    const h = createReguaActionHandlers({
      tokens: opts.secret === false ? null : tokens, steps: repo, actions, clock: { now: () => now },
    });
    const app = express();
    app.use(express.urlencoded({ extended: false }));
    app.get('/regua/acao', h.show);
    app.post('/regua/acao', h.execute);
    return request(app);
  };

  async function novoPasso(medium: 'EMAIL' | 'WHATSAPP' = 'EMAIL', slots?: Date[]) {
    const n = `${TAG}-${Date.now()}-${workerIds.length}`;
    const w = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, phone, country, timezone, status, occupation)
       VALUES ($1, $2, $3, 'AR', 'America/Argentina/Buenos_Aires', 'REGISTERED', 'AT') RETURNING id`,
      [`uid-${n}`, `${n}@regua-acao.e2e`, `+54110000${String(workerIds.length).padStart(4, '0')}`],
    );
    const workerId = w.rows[0].id;
    workerIds.push(workerId);
    const v = await pool.query<{ id: string }>(`INSERT INTO job_postings (title, country) VALUES ($1, 'AR') RETURNING id`, [`${TAG}-vaga`]);
    postingIds.push(v.rows[0].id);
    const inst = await repo.openInstance({ regua: 'R01_INVITE', workerId, jobPostingId: v.rows[0].id, startedAt: new Date(Date.now() - 60_000) });
    const [step] = await repo.scheduleSteps(inst!.id, [{
      stepCode: slots ? 'S2' : 'C0', medium, variant: 'NONE', dueAt: new Date(Date.now() + 3_600_000), ...(slots ? { offeredSlots: slots } : {}),
    }]);
    return { workerId, jobPostingId: v.rows[0].id, stepId: step.id };
  }

  const optOutRow = async (workerId: string) =>
    (await pool.query(`SELECT reason, source, opted_out_at FROM messaging_opt_out WHERE worker_id = $1`, [workerId])).rows;

  beforeAll(() => {
    pool = new Pool({ connectionString: DATABASE_URL });
    repo = new PgReguaRepository(pool);
  });
  beforeEach(() => { now = new Date(); spy.calls = []; });
  afterAll(async () => {
    if (workerIds.length) await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [workerIds]);
    if (postingIds.length) await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [postingIds]);
    await pool.end();
  });

  it('GET válido -> 200 com formulário e 0 efeito no banco', async () => {
    const { workerId, stepId } = await novoPasso();
    const t = tokens.issue(stepId, 'baixa', now);
    const res = await build().get('/regua/acao').query({ t });
    expect(res.status).toBe(200);
    expect(res.text).toContain('<form method="post"');
    expect(await optOutRow(workerId)).toEqual([]);
    expect(spy.calls).toEqual([]);
  });

  it('resposta sem Set-Cookie e sem <script src= de terceiro; token fora do Referer', async () => {
    const { stepId } = await novoPasso();
    const res = await build().get('/regua/acao').query({ t: tokens.issue(stepId, 'baixa', now) });
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.text).not.toMatch(/<script/i);
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['content-type']).toMatch(/text\/html/);
  });

  it('POST de baixa grava messaging_opt_out user_request/regua_email_link e responde 200', async () => {
    const { workerId, stepId } = await novoPasso();
    const res = await build().post('/regua/acao').type('form').send({ t: tokens.issue(stepId, 'baixa', now) });
    expect(res.status).toBe(200);
    const rows = await optOutRow(workerId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reason: 'user_request', source: 'regua_email_link' });
  });

  it('2º POST -> 200 "já registrado" e nada muda (opted_out_at igual)', async () => {
    const { workerId, stepId } = await novoPasso();
    const app = build();
    const t = tokens.issue(stepId, 'baixa', now);
    await app.post('/regua/acao').type('form').send({ t });
    const antes = await optOutRow(workerId);
    const res = await app.post('/regua/acao').type('form').send({ t });
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/Ya estaba registrado/);
    expect(await optOutRow(workerId)).toEqual(antes);
  });

  it('pt-BR por Accept-Language', async () => {
    const { stepId } = await novoPasso();
    const res = await build().get('/regua/acao').set('Accept-Language', 'pt-BR').query({ t: tokens.issue(stepId, 'baixa', now) });
    expect(res.text).toContain('Você confirma');
  });

  it('token adulterado -> 400; ausente -> 400', async () => {
    const { workerId, stepId } = await novoPasso();
    const t = tokens.issue(stepId, 'baixa', now);
    const adulterado = `${t.slice(0, -2)}xx`;
    expect((await build().post('/regua/acao').type('form').send({ t: adulterado })).status).toBe(400);
    expect((await build().get('/regua/acao')).status).toBe(400);
    expect(await optOutRow(workerId)).toEqual([]);
  });

  it('token expirado (> 7 d) -> 410 e nenhum efeito', async () => {
    const { workerId, stepId } = await novoPasso();
    const t = tokens.issue(stepId, 'baixa', now);
    now = new Date(now.getTime() + (ACTION_TOKEN_TTL_SECONDS + 60) * 1000);
    expect((await build().post('/regua/acao').type('form').send({ t })).status).toBe(410);
    expect(await optOutRow(workerId)).toEqual([]);
  });

  it('SUP-17: sem REGUA_LINK_HMAC_SECRET a rota responde 503 (GET e POST), sem efeito', async () => {
    const { workerId, stepId } = await novoPasso();
    const t = tokens.issue(stepId, 'baixa', now);
    const app = build({ secret: false });
    expect((await app.get('/regua/acao').query({ t })).status).toBe(503);
    expect((await app.post('/regua/acao').type('form').send({ t })).status).toBe(503);
    expect(await optOutRow(workerId)).toEqual([]);
  });

  it('passo inexistente com assinatura válida -> 404', async () => {
    const t = tokens.issue('00000000-0000-4000-8000-000000000000', 'baixa', now);
    expect((await build().get('/regua/acao').query({ t })).status).toBe(404);
  });

  it('motivo: grava no declínio e o 2º POST é "já registrado"; motivo inválido -> 400', async () => {
    const { workerId, jobPostingId, stepId } = await novoPasso();
    const a = await pool.query<{ id: string }>(
      `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage) VALUES ($1, $2, 'REJECTED') RETURNING id`,
      [workerId, jobPostingId],
    );
    await pool.query(
      `INSERT INTO worker_job_application_stage_history (application_id, field_name, old_value, new_value, reason_category)
       VALUES ($1, 'application_funnel_stage', 'INVITED', 'REJECTED', 'WORKER_DECLINED')`, [a.rows[0].id],
    );
    const app = build();
    const t = tokens.issue(stepId, 'motivo', now);
    expect((await app.post('/regua/acao').type('form').send({ t, reason: 'XYZ' })).status).toBe(400);
    expect((await app.post('/regua/acao').type('form').send({ t, reason: 'DISTANCIA' })).status).toBe(200);
    const { rows } = await pool.query(`SELECT reason FROM invite_decline_reasons WHERE stage_history_id IN
      (SELECT id FROM worker_job_application_stage_history WHERE application_id = $1)`, [a.rows[0].id]);
    expect(rows).toEqual([{ reason: 'DISTANCIA' }]);
    expect((await app.post('/regua/acao').type('form').send({ t, reason: 'HORARIO' })).text).toMatch(/Ya estaba registrado/);
  });

  it('declinar e agendar: POST chega com a ação certa e responde 501 até a máquina ser ligada; agendar valida o horário', async () => {
    const slots = [60, 120, 180].map((m) => new Date(Date.now() + m * 60_000));
    const { stepId } = await novoPasso('WHATSAPP', slots);
    const app = build();
    const d = await app.post('/regua/acao').type('form').send({ t: tokens.issue(stepId, 'declinar', now) });
    expect(d.status).toBe(501);
    const tAg = tokens.issue(stepId, 'agendar', now);
    expect((await app.post('/regua/acao').type('form').send({ t: tAg, slot: '4' })).status).toBe(400);
    expect((await app.get('/regua/acao').query({ t: tAg })).text).toMatch(/name="slot" value="3"/);
    expect((await app.post('/regua/acao').type('form').send({ t: tAg, slot: '2' })).status).toBe(501);
    expect(spy.calls.map((c) => c[1])).toEqual(['declinar', 'agendar']);
  });

  it('ação que lança erro: nunca 500 — página neutra no idioma (es-AR / pt-BR), sem eco do erro', async () => {
    const { stepId } = await novoPasso();
    const app = build({ throws: true });
    const es = await app.post('/regua/acao').type('form').send({ t: tokens.issue(stepId, 'baixa', now) });
    expect({ status: es.status, neutral: es.text.includes('No pudimos completar tu pedido en este momento.') }).toEqual({ status: 200, neutral: true });
    expect(es.text).not.toContain('example.test');
    const pt = await app.post('/regua/acao').set('Accept-Language', 'pt-BR').type('form').send({ t: tokens.issue(stepId, 'baixa', now) });
    expect({ status: pt.status, neutral: pt.text.includes('Não conseguimos concluir seu pedido agora.') }).toEqual({ status: 200, neutral: true });
  });
});
