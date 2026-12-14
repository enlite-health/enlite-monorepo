/**
 * POST /api/internal/prescreening/reminders (spec 120 T608 / CA-9) pela borda HTTP (supertest) com POSTGRES REAL e Twilio STUB.
 *   DATABASE_URL=postgresql://enlite_admin:enlite_password@127.0.0.1:5461/enlite_e2e npx jest --config jest.config.repo.js PrescreeningReminderRoute --maxWorkers=2
 * Canal: o único "Twilio" é o dublê abaixo (conta chamadas); nada real é enviado. Fixture inventada, sem PII real.
 */
const mockVerify = jest.fn();
jest.mock('google-auth-library', () => ({ OAuth2Client: jest.fn().mockImplementation(() => ({ verifyIdToken: mockVerify })) }));

import express from 'express';
import request from 'supertest';
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import { Result } from '../../src/shared/utils/Result';
import type { IMessagingService, SendWhatsAppOptions } from '../../src/modules/notification/domain/IMessagingService';
import { SendPrescreeningReminderUseCase, PRESCREENING_REMINDER_SLUG } from '../../src/modules/notification/application/SendPrescreeningReminderUseCase';
import { FcmReminderPushSender } from '../../src/modules/identity/infrastructure/FcmReminderPushSender';
import { createPrescreeningReminderInternalRoutes } from '../../src/modules/matching/interfaces/routes/prescreeningReminderInternalRoutes';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@127.0.0.1:5461/enlite_e2e';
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
  let pushFails = false;
  const fcmStub = { send: async (m: Record<string, unknown>) => { pushes.push(m); if (pushFails) throw Object.assign(new Error('fcm'), { code: 'messaging/internal-error' }); return 'm1'; } };
  const pushSender = (p: Pool) => new FcmReminderPushSender(p, { decrypt: async (c: string) => c }, () => fcmStub);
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
  const setSid = (sid: string | null) => pool.query(`UPDATE message_templates SET content_sid = $1 WHERE slug = $2`, [sid, PRESCREENING_REMINDER_SLUG]);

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
  beforeEach(() => { sends.length = 0; pushes.length = 0; pushFails = false; });
  afterAll(async () => {
    await setSid(null);
    await pool.query(`DELETE FROM whatsapp_bulk_dispatch_logs WHERE worker_id = ANY($1::uuid[])`, [workers]);
    await pool.query(`DELETE FROM worker_message_audit WHERE worker_id = ANY($1::uuid[])`, [workers]);
    await pool.query(`DELETE FROM worker_reminder_state WHERE worker_id = ANY($1::uuid[])`, [workers]);
    await pool.query(`DELETE FROM worker_devices WHERE worker_id = ANY($1::uuid[])`, [workers]);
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
      it('push falha + allowed → WhatsApp de reserva; push falha sem allowed → failed no push e 0 WhatsApp', async () => {
        pushFails = true;
        const a = await seed(); await addDevice(a);
        expect((await post(a)).body).toEqual({ skipped: false, status: 'sent', channel: 'whatsapp' });
        expect(pushes).toHaveLength(1);
        expect(sends).toHaveLength(1);
        const b = await seed(); await addDevice(b);
        expect((await noAllow(b)).body).toEqual({ skipped: false, status: 'failed', channel: 'push' });
        expect(sends).toHaveLength(1);
      });
    });

    it('guarda de serviço: sem token → 403; corpo inválido → 400', async () => {
      expect((await request(app).post(PATH).send({})).status).toBe(403);
      expect((await post('x', { workerId: 'nao-uuid' })).status).toBe(400);
      expect(sends).toHaveLength(0);
    });
  });
});
