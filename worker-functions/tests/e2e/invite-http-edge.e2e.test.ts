/**
 * invite-http-edge.e2e.test.ts — spec 106, prova PELA BORDA HTTP (gate de fecho): a rota real
 * `POST /api/admin/messaging/whatsapp/vacancy-match` da API em container (NODE_ENV=test, Postgres real, auth mock),
 * com o dublê do Twilio apontado para o stub deste processo (`TWILIO_MESSAGING_DOUBLE_URL`, docker-compose.test.yml, porta 9916).
 * Envios reais = 0: a prova é a contagem de chamadas no stub, por telefone de destino. Nenhuma `TWILIO_*` de conta é setada.
 *
 *  feliz            : convidável → 200, 1 chamada no stub, `to` = o número que recebe (WhatsApp +54).
 *  feliz (Kanban)   : reenvio (`resend: true`) com envio há 2 d → 200, 1 chamada.
 *  alternativo CA-21: phone +54 mas WhatsApp +55 → 422 NOT_AR_CONTACT, 0 chamadas.
 *  alternativo CA-23: falha ambígua há 1 h nesta vaga → reenvio 422 RESEND_COOLDOWN (+ `until`), 0 chamadas.
 *  alternativo CA-11: opt-out → 422 OPTED_OUT e 1 linha `skipped/OPTED_OUT` na auditoria.
 */
import axios, { AxiosInstance } from 'axios';
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import { grantDefaultCountries } from './helpers/countryGrant';
import { startTwilioStub, TwilioStub } from './helpers/twilioStub';

const API_URL = process.env.API_URL || 'http://localhost:8080';
const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const STUB_PORT = Number(process.env.TWILIO_STUB_PORT ?? 9916);
const SLUG = 'ar_vacancy_match_complete';
const ROUTE = '/api/admin/messaging/whatsapp/vacancy-match';

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
let seq = Math.floor(Math.random() * 1e6) * 10;
const phone = (p: string) => `${p}${String(++seq).padStart(8, '0')}`;

describe('POST vacancy-match — borda HTTP real (spec 106)', () => {
  let api: AxiosInstance;
  let pool: Pool;
  let stub: TwilioStub;
  let token: string;
  let jobId: string;
  const workers: string[] = [];

  async function mkWorker(o: { wa?: string; optOut?: boolean } = {}): Promise<{ id: string; phone: string }> {
    const id = randomUUID();
    const p = phone('+54911');
    await pool.query(
      `INSERT INTO workers (id, auth_uid, email, phone, whatsapp_phone_encrypted, status, country, timezone, terms_accepted_at)
       VALUES ($1,$2,$3,$4,$5,'REGISTERED','AR','America/Argentina/Buenos_Aires',NOW())`,
      [id, `uid-106h-${id}`, `h-${id}@e2e.test`, p, o.wa ? b64(o.wa) : null]);
    if (o.optOut) await pool.query(`INSERT INTO messaging_opt_out (worker_id, phone) VALUES ($1, 'x')`, [id]);
    workers.push(id);
    return { id, phone: p };
  }
  const post = (body: Record<string, unknown>) =>
    api.post(ROUTE, body, { headers: { Authorization: `Bearer ${token}` } });

  beforeAll(async () => {
    api = axios.create({ baseURL: API_URL, validateStatus: () => true });
    pool = new Pool({ connectionString: DATABASE_URL });
    stub = await startTwilioStub(STUB_PORT);
    stub.mode = 'accept';
    await grantDefaultCountries('admin-106h-uid', { force: true });
    const t = await api.post('/api/test/auth/token', { uid: 'admin-106h-uid', email: 'admin-106h@e2e.test', role: 'admin' });
    if (t.status !== 200) throw new Error(`Token failed: ${JSON.stringify(t.data)}`);
    token = t.data.data.token;
    const j = await pool.query<{ id: string }>(
      `INSERT INTO job_postings (case_number, title, status, description) VALUES ($1, 'Vaga 106 borda HTTP', 'SEARCHING', NULL) RETURNING id`,
      [88106]);
    jobId = j.rows[0].id;
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM worker_message_audit WHERE worker_id = ANY($1)`, [workers]);
    await pool.query(`DELETE FROM messaging_outbox WHERE worker_id = ANY($1)`, [workers]);
    await pool.query(`DELETE FROM whatsapp_bulk_dispatch_logs WHERE worker_id = ANY($1)`, [workers]);
    await pool.query(`DELETE FROM messaging_opt_out WHERE worker_id = ANY($1)`, [workers]);
    await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = ANY($1)`, [workers]);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1)`, [workers]);
    await pool.query(`DELETE FROM job_postings WHERE id = $1`, [jobId]);
    await pool.end();
    await stub.close();
  });

  it('FELIZ: convidável → 200, 1 chamada no stub e o `to` é o WhatsApp (o número que recebe)', async () => {
    const w = await mkWorker({ wa: '+5491155550106' });
    const res = await post({ workerId: w.id, jobPostingId: jobId });
    expect(res.status).toBe(200);
    expect(res.data.data.templateSlug).toBe(SLUG);
    expect(stub.callsFor('+5491155550106')).toHaveLength(1);
    expect(stub.callsFor(w.phone)).toHaveLength(0);
  });

  it('FELIZ (reenvio do Kanban): `resend:true` com envio há 2 d nesta vaga → 200 e 1 chamada', async () => {
    const w = await mkWorker();
    await pool.query(
      `INSERT INTO whatsapp_bulk_dispatch_logs (worker_id, job_posting_id, triggered_by, template_slug, status, dispatched_at)
       VALUES ($1,$2,'test',$3,'sent', NOW() - INTERVAL '2 days')`, [w.id, jobId, SLUG]);
    const res = await post({ workerId: w.id, jobPostingId: jobId, resend: true });
    expect(res.status).toBe(200);
    expect(stub.callsFor(w.phone)).toHaveLength(1);
  });

  it('ALTERNATIVO CA-21: phone +54 mas WhatsApp +55 → 422 NOT_AR_CONTACT e 0 chamadas', async () => {
    const w = await mkWorker({ wa: '+5511999990106' });
    const res = await post({ workerId: w.id, jobPostingId: jobId });
    expect(res.status).toBe(422);
    expect(res.data.error).toBe('NOT_AR_CONTACT');
    expect(stub.callsFor('+5511999990106')).toHaveLength(0);
    expect(stub.callsFor(w.phone)).toHaveLength(0);
  });

  it('ALTERNATIVO CA-23: falha ambígua há 1 h nesta vaga → reenvio 422 RESEND_COOLDOWN com `until` e 0 chamadas', async () => {
    const w = await mkWorker();
    await pool.query(
      `INSERT INTO messaging_outbox (worker_id, job_posting_id, template_slug, status, error, created_at, processed_at)
       VALUES ($1,$2,$3,'failed','unknown outcome: provider no response', NOW() - INTERVAL '1 hour', NOW() - INTERVAL '1 hour')`,
      [w.id, jobId, SLUG]);
    const res = await post({ workerId: w.id, jobPostingId: jobId, resend: true });
    expect(res.status).toBe(422);
    expect(res.data.error).toBe('RESEND_COOLDOWN');
    expect(new Date(res.data.until).getTime()).toBeGreaterThan(Date.now());
    expect(stub.callsFor(w.phone)).toHaveLength(0);
  });

  it('ALTERNATIVO CA-11: opt-out → 422 OPTED_OUT, 0 chamadas e 1 linha skipped/OPTED_OUT na auditoria', async () => {
    const w = await mkWorker({ optOut: true });
    const res = await post({ workerId: w.id, jobPostingId: jobId });
    expect(res.status).toBe(422);
    expect(res.data.error).toBe('OPTED_OUT');
    expect(stub.callsFor(w.phone)).toHaveLength(0);
    const audit = await pool.query(`SELECT outcome, skip_reason, source FROM worker_message_audit WHERE worker_id = $1`, [w.id]);
    expect(audit.rows).toEqual([{ outcome: 'skipped', skip_reason: 'OPTED_OUT', source: 'individual' }]);
  });
});
