/**
 * regua-sinais.e2e.test.ts @integration — spec 123 T061 (E047 E048 E067 E068 E075 E076), banco REAL + API REAL (stack `regua123`).
 *
 * O sinal do recrutador (DF-14) aparece no card do Kanban (`GET /api/admin/vacancies/:id/funnel` → `reguaSignals`) sem mover coluna;
 * o botão chama `POST /api/admin/vacancies/:id/regua-signals/:signalId/resolve`:
 *   CALL_DONE  (R02, CALL_PROFILE)    → o F sai 24 h depois da ligação (adianta o F do teto de 48 h);
 *   APPROVED   (R04, VALIDATE_SHIFTS) → o S2 nasce com os 3 horários do recrutador;
 *   DISMISSED                         → só fecha o sinal.
 * 2× o mesmo sinal → 409; resolução que o sinal não aceita → 422; sinal de outra vaga → 404.
 *
 * "Sem permissão → 403" é provado EM PROCESSO (a família `admin.vacancies` não está em PERMISSION_ENFORCED_ROUTES no stack): a rota
 * real, montada pelo `registerReguaSignalRoutes`, com a cadeia de middlewares de produção e um grupo SEM `funnel:update`.
 *
 * Side-effects: Twilio do outbox aponta para 127.0.0.1 (nada sai), SendGrid sem chave (sink), Calendar/Meet = dublê, Cloud Tasks = log.
 * Sabotagem: o código da API vai DENTRO da imagem; desfazer o `perm.require` só vale no caso em processo (que roda o `src/`), mas
 * qualquer mudança no `src/` da API exige `docker compose -p regua123 ... up -d --build api` antes de rodar este arquivo.
 * Massa SINTÉTICA (e-mails @example.test), sem PII real.
 */
import { randomUUID } from 'crypto';
import type { Router } from 'express';
import { Pool } from 'pg';
import { createApiClient, getMockToken, waitForBackend } from './helpers';
import { PgReguaRepository } from '../../src/modules/regua/infrastructure/PgReguaRepository';
import { PgReguaSignalStore } from '../../src/modules/regua/infrastructure/PgReguaSignalStore';
import { ResolveReguaSignalUseCase } from '../../src/modules/regua/application/ResolveReguaSignalUseCase';
import { registerReguaSignalRoutes } from '../../src/modules/regua/interfaces/reguaSignalRoutes';
import { insertInterviewHost, deleteInterviewHosts } from './helpers/interviewHostFixture';
import { completeWorkerProfile, cleanWorkerProfile } from './helpers/aptoWorkerFixture';
import { grupoComCelulas, limparIamFixtures, montarAppDeFamilia, tokenMock, TENANT_E2E, type AppDeFamilia } from './helpers/permissionFamilyHarness';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const SECRET = { headers: { 'X-Internal-Secret': process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only' } };
const RUN = Date.now().toString(36);
const HOST_EMAIL = `recrutadora.regua123s.${RUN}@example.test`;
const BA = 'America/Argentina/Buenos_Aires';
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');
const HOUR = 3_600_000;

/** DF-10: a janela 8–21 h é do fuso da VAGA; escolhe um fuso em que agora cai no meio dela, qualquer que seja a hora da máquina. */
function zoneInsideWindow(): string {
  const zones = [BA, 'Asia/Tokyo', 'Europe/London', 'America/Los_Angeles', 'Australia/Sydney', 'Asia/Kolkata'];
  const hour = (tz: string) => Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: tz }).format(new Date()));
  const z = zones.find((tz) => hour(tz) >= 10 && hour(tz) <= 18);
  if (!z) throw new Error('nenhum fuso candidato com agora entre 10 h e 18 h');
  return z;
}

type Card = { id: string; workerId: string; internalStage: string | null; reguaSignals: Array<{ id: string; kind: string; createdAt: string }> };

describe('régua · sinais do recrutador no Kanban (spec 123 T061) @integration', () => {
  const api = createApiClient();
  const tz = zoneInsideWindow();
  let pool: Pool;
  let repo: PgReguaRepository;
  let auth: { headers: { Authorization: string } };
  let patientId: string;
  let hostUid: string;
  let jobId: string;
  let otherJobId: string;
  const wid = {} as Record<'duvida' | 'ligar' | 'prescr' | 'plain', string>;
  const sid = randomUUID();
  const workerIds: string[] = [];
  const staffUids: string[] = [];
  const grupos: string[] = [];
  let funnelBefore: Record<string, string>;

  const funnel = async (): Promise<Card[]> => {
    const res = await api.get(`/api/admin/vacancies/${jobId}/funnel`, auth);
    expect(res.status).toBe(200);
    return (Object.values(res.data.data.stages) as Card[][]).flat();
  };
  const cardOf = async (workerId: string): Promise<Card> => (await funnel()).find((c) => c.workerId === workerId) as Card;
  const columnsByWorker = async (): Promise<Record<string, string>> => {
    const res = await api.get(`/api/admin/vacancies/${jobId}/funnel`, auth);
    const out: Record<string, string> = {};
    for (const [col, cards] of Object.entries(res.data.data.stages) as Array<[string, Card[]]>) for (const c of cards) out[c.workerId] = col;
    return out;
  };
  const resolve = (signalId: string, resolution: unknown, vacancyId = jobId) =>
    api.post(`/api/admin/vacancies/${vacancyId}/regua-signals/${signalId}/resolve`, { resolution }, auth);
  const signalRow = async (id: string) =>
    (await pool.query<{ resolution: string | null; resolved_at: Date | null }>(`SELECT resolution, resolved_at FROM regua_recruiter_signals WHERE id = $1`, [id])).rows[0];
  const newWorker = async (tag: string): Promise<string> => {
    const id = (await pool.query(
      `INSERT INTO workers (auth_uid, email, phone, country, timezone, status, is_test, lgpd_consent_at)
       VALUES ($1, $2, $3, 'AR', $4, 'REGISTERED', false, now()) RETURNING id`,
      [`regua123s_${RUN}_${tag}`, `at.${tag}.${RUN}@example.test`, `+54110${String(Date.now()).slice(-6)}${workerIds.length}`, BA],
    )).rows[0].id as string;
    workerIds.push(id);
    return id;
  };
  const deliver = async (type: 'COMPLETED' | 'ANALYZED', verdict: string | null, n: number) => {
    const e = {
      eventId: randomUUID(), type, sessionId: sid, workerId: wid.duvida, jobPostingId: jobId, verdict,
      score: type === 'ANALYZED' ? 5 : null, source: 'engine', occurredAt: new Date(Date.UTC(2026, 0, 1, 10, n)).toISOString(),
    };
    const res = await api.post('/api/internal/prescreening/events', { message: { data: b64(e), messageId: '1' }, subscription: 'sub' }, SECRET);
    expect(res.status).toBe(200);
  };
  /** Sinal solto numa instância R01 encerrada (como o "fora do raio" do DF-5): não tem passo nem card. */
  const manualSignal = async (): Promise<string> => {
    const w = await newWorker(`manual${workerIds.length}`);
    const inst = await repo.openInstance({ regua: 'R01_INVITE', workerId: w, jobPostingId: jobId, startedAt: new Date(Date.now() - 60_000) });
    await repo.openSignal(inst!.id, 'MANUAL_OUT_OF_RADIUS', new Date());
    await repo.endInstance(inst!.id, 'STOPPED_BY_EVENT', new Date());
    return (await pool.query(`SELECT id FROM regua_recruiter_signals WHERE instance_id = $1`, [inst!.id])).rows[0].id as string;
  };
  const stepsOf = async (workerId: string, regua: string, code: string) =>
    (await pool.query<{ medium: string; status: string; due_at: Date; offered_slots: Date[] | null }>(
      `SELECT s.medium, s.status, s.due_at, s.offered_slots FROM regua_steps s JOIN regua_instances i ON i.id = s.instance_id
        WHERE i.worker_id = $1 AND i.regua = $2 AND s.step_code = $3 ORDER BY s.medium`, [workerId, regua, code])).rows;

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    repo = new PgReguaRepository(pool);
    auth = { headers: { Authorization: `Bearer ${await getMockToken(api, { uid: `regua123s-admin-${RUN}`, email: `regua123s-${RUN}@e2e.local`, role: 'admin' })}` } };
    const host = await insertInterviewHost(pool, { email: HOST_EMAIL, displayName: 'Recrutadora QA' });
    hostUid = host.uid as string;
    await pool.query(`INSERT INTO tactiq_links (host_email, firebase_uid, status) VALUES ($1, $2, 'linked')`, [HOST_EMAIL, hostUid]);
    patientId = (await pool.query(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, is_test) VALUES ($1, 'Ficticia', 'Sobrenomeunico QA', 'AR', false) RETURNING id`, [`regua123s-${RUN}`],
    )).rows[0].id;
    const vaga = async (n: number) => (await pool.query(
      `INSERT INTO job_postings (title, patient_id, status, is_draft, country, is_test, case_number, timezone, assignee_uid)
       VALUES ($1, $2, 'SEARCHING', false, 'AR', false, $3, $4, $5) RETURNING id`,
      [`REGUA123 T061 ${RUN} ${n}`, patientId, 930000 + Math.floor(Math.random() * 60000) + n, tz, hostUid],
    )).rows[0].id as string;
    jobId = await vaga(1);
    otherJobId = await vaga(2);
    for (const at of ['duvida', 'ligar', 'prescr', 'plain'] as const) wid[at] = await newWorker(at);
    await completeWorkerProfile(pool, wid.duvida, 'validated');
    await pool.query(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'COMPLETED', 'talentum')`, [wid.duvida, jobId]);
    for (const at of ['ligar', 'prescr', 'plain'] as const) {
      await pool.query(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'INVITED', 'manual')`, [wid[at], jobId]);
    }
    // S1b: pré-screening concluído + veredito IN_DOUBT pela rota real → R04 abre o S0 e o sinal VALIDATE_SHIFTS (E075).
    await deliver('COMPLETED', null, 1);
    await deliver('ANALYZED', 'IN_DOUBT', 2);
    // R02 (cadastro pendente): T3 venceu → sinal CALL_PROFILE; o F está no teto de T3 + 48 h, longe de agora (E047).
    const inst = await repo.openInstance({ regua: 'R02_PENDING_PROFILE', workerId: wid.ligar, jobPostingId: null, startedAt: new Date(Date.now() - 25 * HOUR) });
    const past = new Date(Date.now() - HOUR);
    await repo.scheduleSteps(inst!.id, [{ stepCode: 'T3', medium: 'TIMER', variant: 'NONE', dueAt: past }]);
    await repo.markFired((await repo.listSteps(inst!.id))[0].id);
    await repo.scheduleSteps(inst!.id, ['WHATSAPP', 'EMAIL'].map((medium) => ({ stepCode: 'F' as const, medium: medium as 'WHATSAPP' | 'EMAIL', variant: 'NONE' as const, dueAt: new Date(Date.now() + 72 * HOUR) })));
    await repo.openSignal(inst!.id, 'CALL_PROFILE', new Date());
    // R03 (pré-screening): +24 h e +48 h sem concluir viram os sinais "contato do recrutador" e "Bloqueados" (E067, E068).
    const r03 = await repo.openInstance({ regua: 'R03_PRESCREENING', workerId: wid.prescr, jobPostingId: jobId, startedAt: new Date(Date.now() - 49 * HOUR) });
    await repo.openSignal(r03!.id, 'CALL_PRESCREENING', new Date(Date.now() - 25 * HOUR));
    await repo.openSignal(r03!.id, 'BLOCKED_PRESCREENING', new Date(Date.now() - HOUR));
    funnelBefore = await columnsByWorker();
  }, 120000);

  afterAll(async () => {
    await limparIamFixtures(pool, { uids: staffUids, grupos });
    await pool.query(`DELETE FROM messaging_outbox WHERE worker_id = ANY($1::uuid[])`, [workerIds]);
    await pool.query(`DELETE FROM regua_instances WHERE worker_id = ANY($1::uuid[])`, [workerIds]); // passos e sinais caem em CASCADE
    await pool.query(`DELETE FROM prescreening_event_receipt WHERE session_id = $1`, [sid]).catch(() => undefined);
    await pool.query(`DELETE FROM domain_events WHERE payload->>'workerId' = ANY($1::text[])`, [workerIds]);
    await pool.query(`DELETE FROM encuadres WHERE worker_id = ANY($1::uuid[])`, [workerIds]);
    await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = ANY($1::uuid[])`, [workerIds]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [[jobId, otherJobId].filter(Boolean)]);
    await cleanWorkerProfile(pool, workerIds);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [workerIds]);
    if (patientId) await pool.query(`DELETE FROM patients WHERE id = $1`, [patientId]);
    await pool.query(`DELETE FROM tactiq_links WHERE lower(host_email) = lower($1)`, [HOST_EMAIL]);
    await deleteInterviewHosts(pool, [HOST_EMAIL]);
    await pool.end();
  });

  it('E047 E067 E068 E075: o sinal aberto aparece no card do AT com { id, kind, createdAt } e não move a coluna', async () => {
    const duvida = await cardOf(wid.duvida);
    expect(duvida.reguaSignals.map((s) => s.kind)).toEqual(['VALIDATE_SHIFTS']);
    expect(Object.keys(duvida.reguaSignals[0]).sort()).toEqual(['createdAt', 'id', 'kind']); // sem telefone/e-mail/nome (DF-25)
    expect(new Date(duvida.reguaSignals[0].createdAt).getTime()).toBeGreaterThan(Date.now() - 10 * 60_000);
    const ligar = await cardOf(wid.ligar);
    expect(ligar.reguaSignals.map((s) => s.kind)).toEqual(['CALL_PROFILE']); // sinal da R02 (sem vaga) aparece nas vagas do AT
    const prescr = await cardOf(wid.prescr);
    expect(prescr.reguaSignals.map((s) => s.kind)).toEqual(['CALL_PRESCREENING', 'BLOCKED_PRESCREENING']); // em ordem de abertura
    expect((await cardOf(wid.plain)).reguaSignals).toEqual([]);
    expect(funnelBefore).toEqual(await columnsByWorker());
  });

  it('E048: "Ligação feita" (CALL_DONE) fecha o sinal e adianta o F para ~24 h depois (antes do teto de 48 h), nos 2 meios', async () => {
    const [signal] = (await cardOf(wid.ligar)).reguaSignals;
    const antes = Date.now();
    const res = await resolve(signal.id, 'CALL_DONE');
    expect(res.status).toBe(200);
    const row = await signalRow(signal.id);
    expect(row.resolution).toBe('CALL_DONE');
    expect(row.resolved_at).not.toBeNull();
    const f = await stepsOf(wid.ligar, 'R02_PENDING_PROFILE', 'F');
    expect(f.map((s) => s.medium)).toEqual(['EMAIL', 'WHATSAPP']);
    for (const s of f) {
      expect(s.status).toBe('SCHEDULED');
      expect(s.due_at.getTime()).toBeGreaterThanOrEqual(antes + 24 * HOUR - 1000); // 24 h depois da ligação (ou as 8 h seguintes)
      expect(s.due_at.getTime()).toBeLessThan(antes + 36 * HOUR); // e muito antes dos 72 h do teto semeado
    }
    expect((await cardOf(wid.ligar)).reguaSignals).toEqual([]);
    expect(funnelBefore).toEqual(await columnsByWorker());
  });

  it('resolver 2× o mesmo sinal → 409 na 2ª, sem mexer no F', async () => {
    const [{ due_at: dueAntes }] = await stepsOf(wid.ligar, 'R02_PENDING_PROFILE', 'F');
    const signalId = (await pool.query<{ id: string }>(
      `SELECT s.id FROM regua_recruiter_signals s JOIN regua_instances i ON i.id = s.instance_id WHERE i.worker_id = $1`, [wid.ligar])).rows[0].id;
    const again = await resolve(signalId, 'CALL_DONE');
    expect(again.status).toBe(409);
    expect(again.data).toMatchObject({ success: false, error: 'signal_already_resolved' });
    expect((await stepsOf(wid.ligar, 'R02_PENDING_PROFILE', 'F'))[0].due_at).toEqual(dueAntes);
  });

  it('E076: "Aprovar para encuadre" (APPROVED) no S1b fecha o sinal e o S2 nasce com os 3 horários do recrutador', async () => {
    expect(await stepsOf(wid.duvida, 'R04_ENCUADRE', 'S2')).toEqual([]); // em dúvida: só o sinal, nenhum S2
    const [signal] = (await cardOf(wid.duvida)).reguaSignals;
    const res = await resolve(signal.id, 'APPROVED');
    expect(res.status).toBe(200);
    expect((await signalRow(signal.id)).resolution).toBe('APPROVED');
    const s2 = await stepsOf(wid.duvida, 'R04_ENCUADRE', 'S2');
    expect(s2.map((s) => s.medium)).toEqual(['EMAIL', 'WHATSAPP']);
    for (const s of s2) {
      expect(s.status).toBe('SCHEDULED');
      expect(s.offered_slots).toHaveLength(3);
    }
    expect((await cardOf(wid.duvida)).reguaSignals).toEqual([]);
    expect((await resolve(signal.id, 'APPROVED')).status).toBe(409);
  });

  it('E067 E068: "Ligação feita" fecha o sinal de contato e "Encerrar" o de Bloqueados, sem passo novo na R03', async () => {
    const [contato, bloqueado] = (await cardOf(wid.prescr)).reguaSignals;
    expect(contato.kind).toBe('CALL_PRESCREENING');
    expect((await resolve(contato.id, 'CALL_DONE')).status).toBe(200);
    expect((await signalRow(contato.id)).resolution).toBe('CALL_DONE');
    expect((await resolve(bloqueado.id, 'DISMISSED')).status).toBe(200);
    expect((await signalRow(bloqueado.id)).resolution).toBe('DISMISSED');
    expect((await cardOf(wid.prescr)).reguaSignals).toEqual([]);
    expect((await pool.query(`SELECT 1 FROM regua_steps s JOIN regua_instances i ON i.id = s.instance_id WHERE i.worker_id = $1`, [wid.prescr])).rowCount).toBe(0);
  });

  it('"Encerrar" (DISMISSED) só fecha o sinal; resolução que o sinal não aceita → 422; corpo ruim → 400; outra vaga → 404', async () => {
    const dispensar = await manualSignal();
    const invalida = await resolve(dispensar, 'APPROVED');
    expect(invalida.status).toBe(422);
    expect((await signalRow(dispensar)).resolved_at).toBeNull();
    expect((await resolve(dispensar, 'LIGOU')).status).toBe(400);
    expect((await resolve('nao-e-uuid', 'DISMISSED')).status).toBe(400);
    expect((await resolve(dispensar, 'DISMISSED', otherJobId)).status).toBe(404); // sinal da vaga A não se resolve pela vaga B
    expect((await signalRow(dispensar)).resolved_at).toBeNull();
    expect((await resolve(randomUUID(), 'DISMISSED')).status).toBe(404);
    const res = await resolve(dispensar, 'DISMISSED');
    expect(res.status).toBe(200);
    expect((await signalRow(dispensar)).resolution).toBe('DISMISSED');
  });

  describe('ABAC da rota (a mesma célula das escritas do Kanban: funnel:update)', () => {
    let app: AppDeFamilia;
    // O `mockAuthMiddleware` do app em processo só lê o token com USE_MOCK_AUTH, e a decisão da célula só vale com o engine ligado.
    const envAntes = { USE_MOCK_AUTH: process.env.USE_MOCK_AUTH, PERMISSION_ENGINE_ENABLED: process.env.PERMISSION_ENGINE_ENABLED };
    const mkStaff = async (tag: string, celulas: Array<[string, string]>): Promise<string> => {
      const uid = `regua123s-${tag}-${RUN}`;
      staffUids.push(uid);
      await pool.query(
        `INSERT INTO users (firebase_uid, email, display_name, role, status, is_active, tenant_id) VALUES ($1, $2, $3, 'admin', 'ACTIVE', true, $4)`,
        [uid, `${uid}@e2e.local`, `QA ${tag}`, TENANT_E2E],
      );
      const nome = `regua123s-${tag}-${RUN}`;
      grupos.push(nome);
      await grupoComCelulas(pool, { nome, uid, celulas });
      return uid;
    };
    beforeAll(async () => {
      process.env.USE_MOCK_AUTH = 'true';
      process.env.PERMISSION_ENGINE_ENABLED = 'true';
      const { Router: ExpressRouter } = await import('express');
      app = await montarAppDeFamilia({
        enforcedRoutes: 'admin.vacancies',
        montarRotas: ({ app: a, auth: authMw, permissions }) => {
          const router: Router = ExpressRouter();
          const resolver = new ResolveReguaSignalUseCase({
            signals: new PgReguaSignalStore(pool), events: { execute: async () => ({ applied: false }) }, freeSlots: async () => [],
          });
          registerReguaSignalRoutes(router, { auth: authMw, perm: permissions.family('admin.vacancies'), resolve: resolver });
          a.use('/api/admin', router);
        },
      });
    });
    afterAll(async () => {
      await app.fechar();
      for (const [k, v] of Object.entries(envAntes)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
    const post = (uid: string, signalId: string) =>
      fetch(`${app.url}/api/admin/vacancies/${jobId}/regua-signals/${signalId}/resolve`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: tokenMock(uid, 'admin', 'AR') }, body: JSON.stringify({ resolution: 'DISMISSED' }),
      });

    it('staff com funnel:read mas SEM funnel:update → 403 e o sinal segue aberto', async () => {
      const uid = await mkStaff('leitor', [['funnel', 'read']]);
      const signalId = await manualSignal();
      expect((await post(uid, signalId)).status).toBe(403);
      expect((await signalRow(signalId)).resolved_at).toBeNull();
    });

    it('staff com funnel:update → 200 e o sinal fecha', async () => {
      const uid = await mkStaff('editor', [['funnel', 'update']]);
      const signalId = await manualSignal();
      expect((await post(uid, signalId)).status).toBe(200);
      expect((await signalRow(signalId)).resolution).toBe('DISMISSED');
    });
  });
});
