/**
 * POST /api/internal/prescreening/reminders (spec 120 T608 / CA-9) pela borda HTTP (supertest) com POSTGRES REAL e Twilio STUB.
 *   DATABASE_URL=postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e npx jest --config jest.config.e2e.js prescreening-reminder- --maxWorkers=1
 * Canal: o único "Twilio" é o dublê abaixo (conta chamadas); nada real é enviado. Fixture inventada, sem PII real.
 */
const mockVerify = jest.fn();
jest.mock('google-auth-library', () => ({ OAuth2Client: jest.fn().mockImplementation(() => ({ verifyIdToken: mockVerify })) }));

jest.mock('../../src/shared/logging', () => ({ ...jest.requireActual('../../src/shared/logging'), reportError: jest.fn() }));
// T9 no teste de corrida: o nome vem de um dublê (nada de KMS).
jest.mock('../../src/modules/notification/infrastructure/TokenService', () => ({
  TokenService: jest.fn().mockImplementation(() => ({
    generate: jest.fn().mockResolvedValue('tk_t612'),
    resolveVariables: jest.fn().mockResolvedValue({ worker_name: 'Persona Inventada' }),
  })),
}));

import express from 'express';
import request from 'supertest';
import { Pool } from 'pg';
import { randomUUID, createHash } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Result } from '../../src/shared/utils/Result';
import type { IMessagingService, SendWhatsAppOptions } from '../../src/modules/notification/domain/IMessagingService';
import { SendPrescreeningReminderUseCase, PRESCREENING_REMINDER_SLUG } from '../../src/modules/notification/application/SendPrescreeningReminderUseCase';
import { BulkDispatchTalentumIncompleteUseCase, TALENTUM_INCOMPLETE_QUERY } from '../../src/modules/notification/application/BulkDispatchTalentumIncompleteUseCase';
import { acquireDailyReminderLock } from '../../src/modules/notification/application/dailyReminderLock';
import { reportError } from '../../src/shared/logging';
import { FcmReminderPushSender } from '../../src/modules/identity/infrastructure/FcmReminderPushSender';
import { createPrescreeningReminderInternalRoutes, type IPrescreeningReminderSender } from '../../src/modules/matching/interfaces/routes/prescreeningReminderInternalRoutes';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const SA = 'prescreening-inventada@p-inventado.iam.gserviceaccount.com';
const PATH = '/api/internal/prescreening/reminders';

describe('lembrete do pré-screening (Postgres real, Twilio stub)', () => {
  let pool: Pool;
  const workers: string[] = [];
  const sends: SendWhatsAppOptions[] = [];
  const twilioStub: IMessagingService = {
    sendWhatsApp: async (o) => { sends.push(o); return Result.ok({ externalId: 'SMstub', status: 'queued', to: o.to }); },
    sendWithContentSid: async () => { throw new Error('não usado'); },
  };
  // FCM é só dublê: nada vai à rede. Cipher passthrough (token em claro no teste).
  const pushes: Array<Record<string, unknown>> = [];
  // Código FCM que o dublê lança (null = envia). Transitório: messaging/internal-error; permanente: messaging/registration-token-not-registered.
  let pushFailCode: string | null = null;
  let decryptFails = false;
  const TRANSIENT = 'messaging/internal-error';
  const PERMANENT = 'messaging/registration-token-not-registered';
  const fcmStub = { send: async (m: Record<string, unknown>) => { pushes.push(m); if (pushFailCode) throw Object.assign(new Error('fcm'), { code: pushFailCode }); return 'm1'; } };
  const cipherStub = { decrypt: async (c: string) => { if (decryptFails) throw new Error('kms indisponivel'); return c; } };
  const pushSender = (p: Pool) => new FcmReminderPushSender(p, cipherStub, () => fcmStub);
  let app: express.Express;
  let job: string;
  const env = { ...process.env };

  async function seed(opts: { isTest?: boolean; status?: string; optOut?: boolean; undelivered?: number } = {}): Promise<string> {
    const id = randomUUID();
    workers.push(id);
    const phone = `+54${Math.floor(Math.random() * 1e11).toString().padStart(11, '0')}`;
    await pool.query(`INSERT INTO workers (id, auth_uid, email, phone, status, is_test) VALUES ($1,$2,$3,$4,'REGISTERED',$5)`, [id, `t608-${id}`, `t608-${id}@exemplo.invalid`, phone, opts.isTest ?? false]);
    if (opts.status) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query(`SELECT set_config('app.status_flow', 'ADMIN_STATUS_CHANGE', true)`);
        await c.query(`UPDATE workers SET status = $2 WHERE id = $1`, [id, opts.status]);
        await c.query('COMMIT');
      } finally { c.release(); }
    }
    if (opts.optOut) await pool.query(`INSERT INTO messaging_opt_out (worker_id, phone) VALUES ($1,$2)`, [id, phone]);
    for (let i = 0; i < (opts.undelivered ?? 0); i++) {
      await pool.query(`INSERT INTO whatsapp_bulk_dispatch_logs (worker_id, triggered_by, template_slug, status, delivery_status, dispatched_at) VALUES ($1,'t608','outro','sent','undelivered',NOW())`, [id]);
    }
    return id;
  }
  const addDevice = (w: string) => pool.query(`INSERT INTO worker_devices (worker_id, installation_id, public_key, fcm_token_enc) VALUES ($1,$2,'pk-inventada','tok-inventado')`, [w, randomUUID()]);
  const post = (workerId: string, body?: object) =>
    request(app).post(PATH).set('Authorization', 'Bearer oidc-inventado').send(body ?? { sessionId: randomUUID(), workerId, jobPostingId: job, whatsapp_allowed: true });
  // UPSERT, não UPDATE: o tests/e2e/setup.ts faz TRUNCATE message_templates antes de cada arquivo e apaga a linha semeada pela migration 617;
  // um UPDATE em 0 linhas passa calado e a rota responde template_not_approved em todo caso "com template aprovado".
  const setSid = (sid: string | null) => pool.query(
    `INSERT INTO message_templates (slug, name, body, category, is_active, content_sid, language, base_name)
     VALUES ($2::text, 'Lembrete de pré-screening incompleto', '¡Hola {{worker_name}}! Retomala desde acá: {{vacancy_link}}', 'auto_reminder', true, $1, 'es-AR', $2::text)
     ON CONFLICT (slug) DO UPDATE SET content_sid = EXCLUDED.content_sid, is_active = true`,
    [sid, PRESCREENING_REMINDER_SLUG],
  );

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    job = (await pool.query<{ id: string }>(`INSERT INTO job_postings (title) VALUES ('vaga-t608') RETURNING id`)).rows[0].id;
    process.env.PRESCREENING_ALLOWED_SAS = SA;
    process.env.CLOUD_RUN_SERVICE_URL = 'https://wf-inventado.example.test';
    mockVerify.mockResolvedValue({ getPayload: () => ({ email: SA, email_verified: true }) });
    app = express();
    app.use(express.json());
    app.use('/api/internal', createPrescreeningReminderInternalRoutes(new SendPrescreeningReminderUseCase(pool, twilioStub, async () => ({ worker_name: 'Persona Inventada' }), pushSender(pool))));
  });
  beforeEach(() => { sends.length = 0; pushes.length = 0; pushFailCode = null; decryptFails = false; (reportError as jest.Mock).mockClear(); });
  afterAll(async () => {
    await setSid(null);
    await pool.query(`DELETE FROM whatsapp_bulk_dispatch_logs WHERE worker_id = ANY($1::uuid[])`, [workers]);
    await pool.query(`DELETE FROM worker_message_audit WHERE worker_id = ANY($1::uuid[])`, [workers]);
    await pool.query(`DELETE FROM worker_reminder_state WHERE worker_id = ANY($1::uuid[])`, [workers]);
    await pool.query(`DELETE FROM worker_devices WHERE worker_id = ANY($1::uuid[])`, [workers]);
    await pool.query(`DELETE FROM talentum_prescreenings WHERE job_posting_id = $1`, [job]);
    await pool.query(`DELETE FROM job_postings WHERE id = $1`, [job]);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [workers]);
    await pool.end();
    process.env = env;
  });

  it('template sem content_sid → 200 skipped template_not_approved e 0 envio (nada de texto livre, trava não consumida)', async () => {
    await setSid(null);
    const w = await seed();
    const res = await post(w);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ skipped: true, reason: 'template_not_approved' });
    expect(sends).toHaveLength(0);
    expect((await pool.query(`SELECT 1 FROM worker_reminder_state WHERE worker_id = $1`, [w])).rowCount).toBe(0);
  });

  describe('com template aprovado', () => {
    beforeAll(() => setSid('HXinventado0000000000000000000000'));

    it('CA-9: elegível recebe 1 envio (Twilio, link da vaga) e a 2ª chamada no mesmo dia → 200 skipped, 0 envio novo', async () => {
      const w = await seed({ undelivered: 2 });
      const first = await post(w);
      expect(first.body).toEqual({ skipped: false, status: 'sent', channel: 'whatsapp' });
      expect(sends).toHaveLength(1);
      expect(sends[0]).toMatchObject({ templateSlug: PRESCREENING_REMINDER_SLUG, channel: 'twilio', variables: { vacancy_link: `https://app.enlite.health/vacantes/${job}/prescreening` } });
      const st = await pool.query(`SELECT status FROM worker_reminder_state WHERE worker_id = $1 AND template_slug = $2`, [w, PRESCREENING_REMINDER_SLUG]);
      expect(st.rows).toEqual([{ status: 'sent' }]);
      const second = await post(w);
      expect(second.status).toBe(200);
      // a guarda do dia (NOT EXISTS) barra antes da trava: o motivo real é not_eligible; already_sent_today só aparece em corrida
      expect(second.body).toEqual({ skipped: true, reason: 'not_eligible' });
      expect(sends).toHaveLength(1);
    });

    it('DF-13: is_test → 200 skipped com reason is_test (distinto de not_eligible), 0 envio', async () => {
      const res = await post(await seed({ isTest: true }));
      expect(res.body).toEqual({ skipped: true, reason: 'is_test' });
      expect(sends).toHaveLength(0);
    });

    it('DF-8: quem recebeu hoje o lembrete do T9 (talentum_incomplete_reminder) → not_eligible, 0 envio', async () => {
      const w = await seed();
      await pool.query(`INSERT INTO worker_reminder_state (worker_id, template_slug) VALUES ($1,'talentum_incomplete_reminder')`, [w]);
      expect((await post(w)).body).toEqual({ skipped: true, reason: 'not_eligible' });
      expect(sends).toHaveLength(0);
    });

    it('D1: resolveName lançando → 500, 0 linha pending; a 2ª chamada (retry) envia', async () => {
      let boom = true;
      const flaky = express();
      flaky.use(express.json());
      flaky.use('/api/internal', createPrescreeningReminderInternalRoutes(new SendPrescreeningReminderUseCase(pool, twilioStub, async () => {
        if (boom) throw new Error('kms indisponivel');
        return { worker_name: 'Persona Inventada' };
      })));
      const w = await seed();
      const call = () => request(flaky).post(PATH).set('Authorization', 'Bearer oidc-inventado').send({ sessionId: randomUUID(), workerId: w, jobPostingId: job, whatsapp_allowed: true });
      expect((await call()).status).toBe(500);
      expect((await pool.query(`SELECT 1 FROM worker_reminder_state WHERE worker_id = $1`, [w])).rowCount).toBe(0);
      boom = false;
      expect((await call()).body).toEqual({ skipped: false, status: 'sent', channel: 'whatsapp' });
      expect(sends).toHaveLength(1);
    });

    it('D1: envio lançando depois da trava → 500, trava removida; o retry envia', async () => {
      const w = await seed();
      const spy = jest.spyOn(twilioStub, 'sendWhatsApp').mockRejectedValueOnce(new Error('rede'));
      expect((await post(w)).status).toBe(500);
      spy.mockRestore();
      expect((await pool.query(`SELECT 1 FROM worker_reminder_state WHERE worker_id = $1`, [w])).rowCount).toBe(0);
      expect((await post(w)).body).toEqual({ skipped: false, status: 'sent', channel: 'whatsapp' });
    });

    it('CA-9: opt-out, undelivered >= 3 e DISABLED → 200 skipped e 0 envio', async () => {
      const out = [await seed({ optOut: true }), await seed({ undelivered: 3 }), await seed({ status: 'DISABLED' })];
      for (const w of out) {
        const res = await post(w);
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ skipped: true, reason: 'not_eligible' });
      }
      expect(sends).toHaveLength(0);
    });

    describe('T613: push no app primeiro, WhatsApp de reserva só com aceite', () => {
      const noAllow = (w: string) => post(w, { sessionId: randomUUID(), workerId: w, jobPostingId: job });
      it('aparelho ativo → 1 push (deep link, sem dado pessoal) e 0 WhatsApp; 2ª chamada no dia → skipped', async () => {
        const w = await seed();
        await addDevice(w);
        expect((await post(w)).body).toEqual({ skipped: false, status: 'sent', channel: 'push' });
        expect(pushes).toHaveLength(1);
        expect(pushes[0]).toMatchObject({ token: 'tok-inventado', data: { url: `https://app.enlite.health/vacantes/${job}/prescreening` } });
        expect(JSON.stringify(pushes[0])).not.toMatch(/Persona|\+54/);
        expect(sends).toHaveLength(0);
        expect((await post(w)).body).toEqual({ skipped: true, reason: 'not_eligible' });
        expect(pushes).toHaveLength(1);
      });
      it('sem aparelho e whatsapp_allowed=true → 0 push, 1 WhatsApp', async () => {
        const res = await post(await seed());
        expect(res.body).toEqual({ skipped: false, status: 'sent', channel: 'whatsapp' });
        expect(pushes).toHaveLength(0);
        expect(sends).toHaveLength(1);
      });
      it('sem aparelho e sem whatsapp_allowed → no_channel, 0 envio, trava não fica', async () => {
        const w = await seed();
        expect((await noAllow(w)).body).toEqual({ skipped: true, reason: 'no_channel' });
        expect(pushes).toHaveLength(0);
        expect(sends).toHaveLength(0);
        expect((await pool.query(`SELECT 1 FROM worker_reminder_state WHERE worker_id = $1`, [w])).rowCount).toBe(0);
      });
      it('push falha PERMANENTE + allowed → WhatsApp de reserva; push falha PERMANENTE sem allowed → failed no push e 0 WhatsApp', async () => {
        pushFailCode = PERMANENT;
        const a = await seed(); await addDevice(a);
        expect((await post(a)).body).toEqual({ skipped: false, status: 'sent', channel: 'whatsapp' });
        expect(pushes).toHaveLength(1);
        expect(sends).toHaveLength(1);
        const b = await seed(); await addDevice(b);
        expect((await noAllow(b)).body).toEqual({ skipped: false, status: 'failed', channel: 'push' });
        expect(sends).toHaveLength(1);
      });
      it('T612 menor 3: falha TRANSITÓRIA do FCM sem WhatsApp permitido → 500, trava removida; o retry (FCM de volta) envia o push', async () => {
        pushFailCode = TRANSIENT;
        const w = await seed(); await addDevice(w);
        expect((await noAllow(w)).status).toBe(500);
        expect((await pool.query(`SELECT 1 FROM worker_reminder_state WHERE worker_id = $1`, [w])).rowCount).toBe(0);
        expect(sends).toHaveLength(0);
        pushFailCode = null;
        expect((await noAllow(w)).body).toEqual({ skipped: false, status: 'sent', channel: 'push' });
      });
      it('T612 menor 3: KMS decrypt falhando (transitório) sem WhatsApp permitido → 500 e trava removida; com WhatsApp permitido → reserva envia', async () => {
        decryptFails = true;
        const a = await seed(); await addDevice(a);
        expect((await noAllow(a)).status).toBe(500);
        expect((await pool.query(`SELECT 1 FROM worker_reminder_state WHERE worker_id = $1`, [a])).rowCount).toBe(0);
        const b = await seed(); await addDevice(b);
        expect((await post(b)).body).toEqual({ skipped: false, status: 'sent', channel: 'whatsapp' });
        expect(pushes).toHaveLength(0);
      });
    });

    describe('T612', () => {
      it('menor 4: o DELETE da trava falhando NÃO é engolido: reportError e a chamada falha', async () => {
        const failingDelete = { query: (sql: string, params?: unknown[]) => (sql.startsWith('DELETE FROM worker_reminder_state') ? Promise.reject(new Error('db caiu')) : pool.query(sql, params)), connect: () => pool.connect() } as unknown as Pool;
        const useCase = new SendPrescreeningReminderUseCase(failingDelete, twilioStub, async () => ({ worker_name: 'Persona Inventada' }));
        const w = await seed();
        await expect(useCase.execute({ sessionId: randomUUID(), workerId: w, jobPostingId: job, whatsappAllowed: false })).rejects.toThrow('db caiu');
        expect(reportError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ source: 'SendPrescreeningReminder:releaseLock', workerId: w }));
      });

      it('menor 5: a trava, chamada ao MESMO tempo pelos dois slugs, dá exatamente 1 true por prestador/dia (sem serialização os dois passam)', async () => {
        const ids = await Promise.all(Array.from({ length: 12 }, () => seed()));
        const res = await Promise.all(ids.map(async (w) => Promise.all([
          acquireDailyReminderLock(pool, w, 'talentum_incomplete_reminder', randomUUID()),
          acquireDailyReminderLock(pool, w, PRESCREENING_REMINDER_SLUG, randomUUID()),
        ])));
        res.forEach(([a, b]) => expect([a, b].filter(Boolean)).toHaveLength(1));
        for (const w of ids) expect((await pool.query(`SELECT 1 FROM worker_reminder_state WHERE worker_id = $1`, [w])).rowCount).toBe(1);
      });

      it('menor 5: T9 e lembrete do serviço CONCORRENTES para o mesmo prestador → 1 envio só (trava atômica entre os 2 slugs)', async () => {
        const w = await seed();
        const phone = (await pool.query<{ phone: string }>(`SELECT phone FROM workers WHERE id = $1`, [w])).rows[0].phone;
        // card Talentum parado há 3 dias: o T9 o enxerga
        await pool.query(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, updated_at) VALUES ($1,$2,'IN_PROGRESS', NOW() - INTERVAL '3 days')`, [w, job]);
        await pool.query(`INSERT INTO talentum_prescreenings (talentum_prescreening_id, talentum_profile_id, worker_id, job_posting_id, job_case_name, status) VALUES ($1,$1,$2,$3,'caso-t612','INITIATED')`, [`t612-${w}`, w, job]);
        process.env.BULK_DISPATCH_DELAY_MS = '0';
        // O serviço passa nas guardas e DEMORA no nome: é a janela em que o T9 inteiro roda. Sem trava atômica, os dois enviam.
        const slow = new SendPrescreeningReminderUseCase(pool, twilioStub, async () => { await new Promise(r => setTimeout(r, 400)); return { worker_name: 'Persona Inventada' }; });
        // O T9 só enxerga ESTE prestador (a query de elegibilidade é filtrada): não toca o que outras suítes semearam no mesmo banco.
        const onlyW = { query: async (sql: string, params?: unknown[]) => { const r = await pool.query(sql, params); return sql === TALENTUM_INCOMPLETE_QUERY ? { ...r, rows: r.rows.filter(x => x.worker_id === w) } : r; }, connect: () => pool.connect() } as unknown as Pool;
        const [svc] = await Promise.all([
          slow.execute({ sessionId: randomUUID(), workerId: w, jobPostingId: job, whatsappAllowed: true }),
          new Promise(r => setTimeout(r, 50)).then(() => new BulkDispatchTalentumIncompleteUseCase(onlyW, twilioStub).execute('t612')),
        ]);
        expect(sends.filter(s => s.to === phone)).toHaveLength(1);
        expect(svc).toEqual({ skipped: true, reason: 'already_sent_today' });
        expect((await pool.query(`SELECT template_slug FROM worker_reminder_state WHERE worker_id = $1`, [w])).rows).toEqual([{ template_slug: 'talentum_incomplete_reminder' }]);
      });
    });

    it('guarda de serviço: sem token → 403; corpo inválido → 400', async () => {
      expect((await request(app).post(PATH).send({})).status).toBe(403);
      expect((await post('x', { workerId: 'nao-uuid' })).status).toBe(400);
      expect(sends).toHaveLength(0);
    });
  });
});

// T615: a fixture do corpo que o serviço MANDA (cópia idêntica à de contracts/fixtures do prescreening-service). O sha literal
// é o MESMO escrito no spec do cliente do serviço: mexer em 1 byte de uma cópia derruba o spec daquela cópia. Sem o assert de
// chegada, divergência de nome (whatsappAllowed camelCase) seria descartada em silêncio (schema não estrito) e o WhatsApp nunca sairia.
describe('lembrete do pré-screening: fixture compartilhada com o serviço (T615)', () => {
  const FIXTURE = join(__dirname, '..', 'fixtures', 'reminder.request.sample.json');
  const FIXTURE_SHA256 = 'a8e8651257f619bd7a12c7bb2b2c8ff201c8b42c6f53ff27bce149a62abbda67';
  const env2 = { ...process.env };
  beforeAll(() => {
    process.env.PRESCREENING_ALLOWED_SAS = SA;
    process.env.CLOUD_RUN_SERVICE_URL = 'https://wf-inventado.example.test';
    mockVerify.mockResolvedValue({ getPayload: () => ({ email: SA, email_verified: true }) });
  });
  afterAll(() => { process.env = env2; });

  it('a cópia do monólito tem o sha256 literal da cópia do serviço', () => {
    expect(createHash('sha256').update(readFileSync(FIXTURE)).digest('hex')).toBe(FIXTURE_SHA256);
  });

  it('whatsapp_allowed:true da fixture chega como whatsappAllowed:true no sender, com os 3 ids', async () => {
    const body = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { sessionId: string; workerId: string; jobPostingId: string; whatsapp_allowed: boolean };
    expect(body.whatsapp_allowed).toBe(true);
    const execute = jest.fn<ReturnType<IPrescreeningReminderSender['execute']>, Parameters<IPrescreeningReminderSender['execute']>>()
      .mockResolvedValue({ skipped: false, status: 'sent', channel: 'whatsapp' });
    const spy = express();
    spy.use(express.json());
    spy.use('/api/internal', createPrescreeningReminderInternalRoutes({ execute }));
    const res = await request(spy).post(PATH).set('Authorization', 'Bearer oidc-inventado').send(body);
    expect(res.status).toBe(200);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith({ sessionId: body.sessionId, workerId: body.workerId, jobPostingId: body.jobPostingId, whatsappAllowed: true });
  });
});
