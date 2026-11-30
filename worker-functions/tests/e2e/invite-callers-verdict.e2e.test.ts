/**
 * invite-callers-verdict.e2e.test.ts — spec 106: os DOIS chamadores (POST individual e automático) leem o MESMO veredito.
 * CA-11 (recusa auditada) · CA-14 (status/telefone só no veredito) · CA-19 (dublê desligado) · CA-21 (C2 no número que recebe) ·
 * CA-22 (sem PII no log) · CA-23 (falha ambígua barra o Reenviar) · CA-24 (KMS que lança).
 *
 * Postgres REAL; o controller e o handler rodam em processo, com o dublê do Twilio (TwilioStubMessagingService) apontado
 * para o stub HTTP local (`twilioStub`). Envios reais = 0: a contagem de chamadas no stub é a prova. O KMS é dublê (base64).
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import type { Request, Response } from 'express';

process.env.DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';

jest.mock('@modules/identity', () => ({
  AuthMiddleware: { getAuthContext: jest.fn().mockReturnValue({ principal: { id: 'admin-106', type: 'admin', roles: ['admin'] } }) },
}));
jest.mock('../../src/modules/notification/application/BuildVacancyMatchVariablesUseCase', () => ({
  BuildVacancyMatchVariablesUseCase: jest.fn().mockImplementation(() => ({
    execute: jest.fn().mockResolvedValue({ worker_name: 'x', patient_zone: 'z', vacancy_url: 'u' }),
  })),
}));
jest.mock('../../src/modules/matching/infrastructure/MatchmakingService', () => ({
  MatchmakingService: jest.fn().mockImplementation(() => ({ matchWorkersForJob: (global as any).__matchMock })),
}));
jest.mock('../../src/modules/notification/infrastructure/TokenService', () => ({
  TokenService: jest.fn().mockImplementation(() => ({ generate: jest.fn().mockResolvedValue('tk_abc'), resolveVariables: jest.fn().mockImplementation(async (v: Record<string, string>) => v) })),
}));

import { MessagingController } from '../../src/modules/notification/interfaces/controllers/MessagingController';
import { TwilioStubMessagingService, TWILIO_TEST_DOUBLE_UNREACHABLE } from '../../src/modules/notification/infrastructure/doubles/TwilioStubMessagingService';
import { OutboxProcessor } from '../../src/modules/notification/infrastructure/OutboxProcessor';
import { createVacancyAutoInviteHandler } from '../../src/shared/events/handlers/VacancyAutoInviteHandler';
import { assertVacancyInviteAllowed } from '../../src/modules/notification/application/VacancyInviteGuard';
import { startTwilioStub, TwilioStub } from './helpers/twilioStub';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
let phoneSeq = Math.floor(Math.random() * 1e6) * 10;
const uniqPhone = (prefix: string) => `${prefix}${String(++phoneSeq).padStart(8, '0')}`;
const SLUG = 'ar_vacancy_match_complete';

const seeded = { workers: [] as string[], jobs: [] as string[] };
let stub: TwilioStub;
let controller: MessagingController;

async function mkWorker(o: { status?: string; country?: string; phone?: string | null; wa?: string | null; linked?: boolean; mergedInto?: string; optOut?: boolean } = {}) {
  const id = randomUUID();
  const phone = o.phone === null ? null : uniqPhone(o.phone ?? '+54911');
  await pool.query(
    `INSERT INTO workers (id, auth_uid, email, phone, whatsapp_phone_encrypted, status, country, terms_accepted_at, merged_into_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id, `uid-106c-${id}`, `c-${id}@e2e.test`, phone, o.wa ? b64(o.wa) : null, o.status ?? 'REGISTERED', o.country ?? 'AR',
     (o.linked ?? true) ? new Date() : null, o.mergedInto ?? null]);
  if (o.optOut) await pool.query(`INSERT INTO messaging_opt_out (worker_id, phone) VALUES ($1, 'x')`, [id]);
  seeded.workers.push(id);
  return { id, phone };
}
async function mkJob() {
  const id = randomUUID();
  await pool.query(`INSERT INTO job_postings (id, title) VALUES ($1, 'vaga 106c')`, [id]);
  seeded.jobs.push(id);
  return id;
}
const res = () => {
  const r: any = { statusCode: 0, body: undefined as any };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  return r as Response & { statusCode: number; body: any };
};
const post = (body: Record<string, unknown>) => controller.sendVacancyMatch({ body } as unknown as Request, res() as Response);
async function call(body: Record<string, unknown>) {
  const r = res();
  await controller.sendVacancyMatch({ body } as unknown as Request, r as Response);
  return r;
}
const auditRows = (w: string) => pool.query(`SELECT outcome, skip_reason, source FROM worker_message_audit WHERE worker_id=$1 ORDER BY created_at`, [w]).then((x) => x.rows);

beforeAll(async () => {
  stub = await startTwilioStub(0);
  stub.mode = 'accept';
  const messaging = new TwilioStubMessagingService({} as never, null, `http://127.0.0.1:${stub.port}/twilio-stub`);
  controller = new MessagingController(messaging as never, {} as never);
});

afterAll(async () => {
  const w = seeded.workers;
  await pool.query(`DELETE FROM worker_message_audit WHERE worker_id = ANY($1)`, [w]);
  await pool.query(`DELETE FROM messaging_outbox WHERE worker_id = ANY($1)`, [w]);
  await pool.query(`DELETE FROM whatsapp_bulk_dispatch_logs WHERE worker_id = ANY($1)`, [w]);
  await pool.query(`DELETE FROM messaging_opt_out WHERE worker_id = ANY($1)`, [w]);
  await pool.query(`UPDATE workers SET merged_into_id = NULL WHERE id = ANY($1)`, [w]);
  await pool.query(`DELETE FROM workers WHERE id = ANY($1)`, [w]);
  await pool.query(`DELETE FROM job_postings WHERE id = ANY($1)`, [seeded.jobs]);
  await stub.close();
  await pool.end();
});

describe('CA-21 — a C2 confere o número que DE FATO recebe (POST individual, dublê do Twilio)', () => {
  it('phone +54, WhatsApp cifrado +55 → 422 NOT_AR_CONTACT e 0 chamadas no stub', async () => {
    const w = await mkWorker({ wa: '+5511999990001' });
    const r = await call({ workerId: w.id, jobPostingId: await mkJob() });
    expect(r.statusCode).toBe(422);
    expect(r.body.error).toBe('NOT_AR_CONTACT');
    expect(stub.callsFor('+5511999990001')).toHaveLength(0);
    expect(stub.callsFor(w.phone as string)).toHaveLength(0);
  });
  it('controle: WhatsApp +54 → 200, 1 chamada no stub e o `to` recebido é o WhatsApp (mesma função do envio)', async () => {
    const w = await mkWorker({ wa: '+5491155550777' });
    const r = await call({ workerId: w.id, jobPostingId: await mkJob() });
    expect(r.statusCode).toBe(200);
    expect(stub.callsFor('+5491155550777')).toHaveLength(1);
    expect(stub.callsFor(w.phone as string)).toHaveLength(0);
  });
  it('sem WhatsApp, phone +55 → NOT_AR_CONTACT', async () => {
    const w = await mkWorker({ phone: '+5511' });
    const r = await call({ workerId: w.id, jobPostingId: await mkJob() });
    expect(r.body.error).toBe('NOT_AR_CONTACT');
    expect(stub.callsFor(w.phone as string)).toHaveLength(0);
  });
});

describe('CA-23 — a falha ambígua desta vaga barra o Reenviar (P2)', () => {
  const failedAt = async (w: string, job: string, agoMs: number) =>
    pool.query(
      `INSERT INTO messaging_outbox (worker_id, job_posting_id, template_slug, status, error, created_at, processed_at)
       VALUES ($1,$2,$3,'failed','unknown outcome: provider no response',$4,$4)`, [w, job, SLUG, new Date(Date.now() - agoMs)]);
  it('há 1 h → 422 RESEND_COOLDOWN com until e 0 chamadas', async () => {
    const w = await mkWorker(); const job = await mkJob();
    await failedAt(w.id, job, 3600_000);
    const r = await call({ workerId: w.id, jobPostingId: job, resend: true });
    expect(r.statusCode).toBe(422);
    expect(r.body.error).toBe('RESEND_COOLDOWN');
    expect(new Date(r.body.until).getTime()).toBeGreaterThan(Date.now());
    expect(stub.callsFor(w.phone as string)).toHaveLength(0);
  });
  it('controle: há 30 h (fora da janela) → 200 e 1 chamada', async () => {
    const w = await mkWorker(); const job = await mkJob();
    await failedAt(w.id, job, 30 * 3600_000);
    const r = await call({ workerId: w.id, jobPostingId: job, resend: true });
    expect(r.statusCode).toBe(200);
    expect(stub.callsFor(w.phone as string)).toHaveLength(1);
  });
});

describe('CA-24 — KMS que lança (D3)', () => {
  it('POST → 422 VERDICT_UNAVAILABLE, 0 chamadas; automático → 0 linhas na outbox e 1 auditoria skipped/VERDICT_UNAVAILABLE', async () => {
    const w = await mkWorker({ wa: '+5491155550888' });
    const other = await mkWorker();
    const job = await mkJob();
    (controller as any).encryptionService = { decrypt: jest.fn().mockRejectedValue(new Error('KMS down')) };
    const r = await call({ workerId: w.id, jobPostingId: job });
    expect(r.statusCode).toBe(422);
    expect(r.body.error).toBe('VERDICT_UNAVAILABLE');
    expect(stub.callsFor('+5491155550888')).toHaveLength(0);
    expect(stub.callsFor(w.phone as string)).toHaveLength(0); // nunca cai no phone

    // automático: o handler cria o próprio KMSEncryptionService (NODE_ENV=test → base64); injeto a falha pelo mock da classe
    const { KMSEncryptionService } = require('../../src/shared/security/KMSEncryptionService');
    const spy = jest.spyOn(KMSEncryptionService.prototype, 'decrypt').mockRejectedValue(new Error('KMS down'));
    (global as any).__matchMock = jest.fn().mockResolvedValue({ candidates: [
      { workerId: w.id, workerStatus: 'REGISTERED', alreadyApplied: false },
    ] });
    const cloudTasks = { schedule: jest.fn() };
    await createVacancyAutoInviteHandler(pool as never, cloudTasks as never)({ jobPostingId: job });
    spy.mockRestore();
    expect((await pool.query(`SELECT 1 FROM messaging_outbox WHERE worker_id=$1`, [w.id])).rowCount).toBe(0);
    expect(cloudTasks.schedule).not.toHaveBeenCalled();
    expect(await auditRows(w.id)).toEqual(expect.arrayContaining([expect.objectContaining({ outcome: 'skipped', skip_reason: 'VERDICT_UNAVAILABLE', source: 'system' })]));

    // outro prestador, mesma request: veredito normal (a falha é por linha)
    (controller as any).encryptionService = { decrypt: async (c: string) => Buffer.from(c, 'base64').toString() };
    expect((await assertVacancyInviteAllowed(pool, other.id, job, { enc: { decrypt: async (c) => Buffer.from(String(c), 'base64').toString() } })).allowed).toBe(true);
  });
});

describe('CA-11 e CA-14 — status e telefone só no veredito, recusa auditada', () => {
  beforeEach(() => { (global as any).__matchMock = undefined; });

  it('opt-out pelo POST → 1 linha skipped/OPTED_OUT; DISABLED → 0 linhas e só o log', async () => {
    const o = await mkWorker({ optOut: true });
    const r1 = await call({ workerId: o.id, jobPostingId: await mkJob() });
    expect(r1.body.error).toBe('OPTED_OUT');
    expect(await auditRows(o.id)).toEqual([expect.objectContaining({ outcome: 'skipped', skip_reason: 'OPTED_OUT', source: 'individual' })]);

    const d = await mkWorker({ status: 'DISABLED' });
    const r2 = await call({ workerId: d.id, jobPostingId: await mkJob() });
    expect(r2.body.error).toBe('WORKER_STATUS_INVALID');
    expect(await auditRows(d.id)).toHaveLength(0);
  });

  it('prestador com os dois telefones vazios → WORKER_NO_PHONE; inexistente → 404', async () => {
    const n = await mkWorker({ phone: null });
    expect((await call({ workerId: n.id, jobPostingId: await mkJob() })).body.error).toBe('WORKER_NO_PHONE');
    expect((await call({ workerId: randomUUID(), jobPostingId: await mkJob() })).statusCode).toBe(404);
  });

  it('prestador MESCLADO → o envio sai (stub do Twilio, nunca pelo Periskope)', async () => {
    const survivor = await mkWorker();
    const merged = await mkWorker({ mergedInto: survivor.id });
    const r = await call({ workerId: merged.id, jobPostingId: await mkJob() });
    expect(r.statusCode).toBe(200);
    expect(stub.callsFor(merged.phone as string)).toHaveLength(1);
  });

  it('automático com DISABLED, sem telefone e sem vínculo → 0 linhas na outbox para os 3', async () => {
    const a = await mkWorker({ status: 'DISABLED' });
    const b = await mkWorker({ phone: null });
    const c = await mkWorker({ linked: false });
    const job = await mkJob();
    (global as any).__matchMock = jest.fn().mockResolvedValue({ candidates: [a, b, c].map((x) => ({ workerId: x.id, workerStatus: 'REGISTERED', alreadyApplied: false })) });
    const cloudTasks = { schedule: jest.fn() };
    await createVacancyAutoInviteHandler(pool as never, cloudTasks as never)({ jobPostingId: job });
    expect((await pool.query(`SELECT 1 FROM messaging_outbox WHERE worker_id = ANY($1)`, [[a.id, b.id, c.id]])).rowCount).toBe(0);
    expect(cloudTasks.schedule).not.toHaveBeenCalled();
    expect((await auditRows(b.id))[0]).toMatchObject({ skip_reason: 'WORKER_NO_PHONE' });
    expect((await auditRows(c.id))[0]).toMatchObject({ skip_reason: 'NO_VERIFIABLE_LINK' });
  });
});

describe('CA-19 — dublê desligado: recusa determinística, nunca COOLDOWN', () => {
  it('processById com o stub fora do ar → linha volta a pending com attempts+1; veredito = INVITE_IN_PROGRESS, não COOLDOWN', async () => {
    const w = await mkWorker(); const job = await mkJob();
    const down = new TwilioStubMessagingService({} as never, null, 'http://127.0.0.1:1/twilio-stub'); // porta sem ninguém
    const ins = await pool.query(
      `INSERT INTO messaging_outbox (worker_id, job_posting_id, template_slug, status, variables) VALUES ($1,$2,$3,'pending','{}') RETURNING id`, [w.id, job, SLUG]);
    await new OutboxProcessor(down as never, pool).processById(ins.rows[0].id);
    const row = (await pool.query(`SELECT status, attempts, error FROM messaging_outbox WHERE id=$1`, [ins.rows[0].id])).rows[0];
    expect(row).toMatchObject({ status: 'pending', attempts: 1, error: TWILIO_TEST_DOUBLE_UNREACHABLE });
    expect(String(row.error)).not.toContain('unknown outcome');
    const other = await mkJob();
    const v = await assertVacancyInviteAllowed(pool, w.id, other, { enc: { decrypt: async () => '' } });
    expect(v).toMatchObject({ allowed: false, code: 'INVITE_IN_PROGRESS' });
  });
});

describe('CA-22 — a decifração não deixa o telefone no log', () => {
  it('veredito + envio dos casos do CA-21 e um decrypt que lança: nenhum telefone semeado (nem 4 últimos) no texto capturado', async () => {
    const out: string[] = [];
    const cap = (s: unknown) => { out.push(String(s)); return true; };
    const spies = [
      jest.spyOn(process.stdout, 'write').mockImplementation(cap as never),
      jest.spyOn(process.stderr, 'write').mockImplementation(cap as never),
      jest.spyOn(console, 'log').mockImplementation(cap),
      jest.spyOn(console, 'warn').mockImplementation(cap),
      jest.spyOn(console, 'error').mockImplementation(cap),
    ];
    const secretWa = '+5491155554321';
    const w = await mkWorker({ wa: secretWa });
    const job = await mkJob();
    await call({ workerId: w.id, jobPostingId: job });
    (controller as any).encryptionService = { decrypt: jest.fn().mockRejectedValue(new Error('KMS down')) };
    const w2 = await mkWorker({ wa: '+5491155559876' });
    await call({ workerId: w2.id, jobPostingId: await mkJob() });
    (controller as any).encryptionService = { decrypt: async (c: string) => Buffer.from(c, 'base64').toString() };
    // controle positivo: o MESMO casador acha o telefone numa linha plantada
    console.log(`plantado ${secretWa}`);
    spies.forEach((s) => s.mockRestore());
    const text = out.join('\n');
    expect(text).toContain('4321'); // o casador enxerga (só a linha plantada)
    const semPlantado = out.filter((l) => !l.startsWith('plantado')).join('\n');
    for (const n of ['5491155554321', '4321', '5491155559876', '9876']) expect(semPlantado).not.toContain(n);
  });
});
