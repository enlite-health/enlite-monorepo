/**
 * invite-verdict-contract.integration.test.ts — spec 106 (CA-1, CA-3, CA-4, CA-5, CA-18, CA-21, CA-23, CA-24), Postgres REAL.
 *
 * Régua do veredito de convite de vaga. Cada cenário declara o que o guard de HOJE devolvia (`today`) e o que o
 * veredito novo devolve (`now`). Com `INVITE_GUARD_BASELINE=1` o teste compara a coluna `today` (Passo 0: roda
 * VERDE contra o guard da `origin/main`, antes de qualquer mudança); sem a env compara `now`. A `tag` diz POR QUE
 * `today` e `now` diferem (DF-2, DF-4, D217, Q-6, P1, P2, D3): linha sem tag tem os dois iguais.
 * Sem canal externo: só SQL; o KMS é dublê (base64) — nunca KMS real.
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';

process.env.DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';

import { phoneArSql, isArPhone, hasLinkSql } from '../../src/shared/database/verifiableLinkSql';
import { assertVacancyInviteAllowed } from '../../src/modules/notification/application/VacancyInviteGuard';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const BASELINE = process.env.INVITE_GUARD_BASELINE === '1';
const SLUG = 'ar_vacancy_match_complete';

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const enc = { decrypt: async (c: string | null | undefined) => (c ? Buffer.from(c, 'base64').toString('utf8') : '') };

let phoneSeq = Math.floor(Math.random() * 1e6) * 10;
const uniqPhone = (prefix: string) => `${prefix}${String(++phoneSeq).padStart(8, '0')}`;

const seeded: { workers: string[]; jobs: string[] } = { workers: [], jobs: [] };

interface WorkerOpts {
  status?: string; country?: string; phone?: string | null; wa?: string | null;
  linked?: boolean; email?: string; optOut?: boolean; engaged?: boolean;
}
async function mkWorker(o: WorkerOpts = {}): Promise<string> {
  const id = randomUUID();
  const linked = o.linked ?? true;
  await pool.query(
    `INSERT INTO workers (id, auth_uid, email, phone, whatsapp_phone_encrypted, status, country, terms_accepted_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, `uid-106-${id}`, o.email ?? `w-${id}@e2e.test`, o.phone === undefined ? uniqPhone('+54911') : o.phone === null ? null : uniqPhone(o.phone),
     o.wa ? b64(o.wa) : null, o.status ?? 'REGISTERED', o.country ?? 'AR', linked ? new Date() : null],
  );
  seeded.workers.push(id);
  if (o.optOut) await pool.query(`INSERT INTO messaging_opt_out (worker_id, phone) VALUES ($1, 'x')`, [id]);
  return id;
}
async function mkJob(): Promise<string> {
  const id = randomUUID();
  await pool.query(`INSERT INTO job_postings (id, title) VALUES ($1, 'vaga 106')`, [id]);
  seeded.jobs.push(id);
  return id;
}
const ago = (ms: number) => new Date(Date.now() - ms);
const H = 3600_000, D = 24 * H, MIN = 60_000;
async function log(w: string, job: string | null, at: Date, status = 'sent', slug = SLUG) {
  await pool.query(
    `INSERT INTO whatsapp_bulk_dispatch_logs (worker_id, job_posting_id, triggered_by, template_slug, status, dispatched_at)
     VALUES ($1, $2, 'test', $3, $4, $5)`, [w, job, slug, status, at]);
}
async function outbox(w: string, job: string, o: { status: string; createdAgo: number; processedAgo?: number; error?: string; slug?: string }) {
  await pool.query(
    `INSERT INTO messaging_outbox (worker_id, job_posting_id, template_slug, status, created_at, processed_at, error)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [w, job, o.slug ?? SLUG, o.status, ago(o.createdAgo), o.processedAgo === undefined ? null : ago(o.processedAgo), o.error ?? null]);
}

type Mode = 'invite' | 'resend';
interface Scenario {
  name: string; mode: Mode;
  /** `null` = convidável. `undefined` em `today` = o guard de hoje não decidia isto (fora do Passo 0). */
  today: string | null | undefined; now: string | null; tag?: string;
  setup: (job: string) => Promise<string>;
  until?: (u: Date) => boolean;
  to?: string;
}
const near = (target: number, tolMs = 2 * MIN) => (u: Date) => Math.abs(u.getTime() - target) < tolMs;

const unknownErr = 'unknown outcome: provider no response';

const scenarios: Scenario[] = [
  { name: 'limpo', mode: 'invite', today: null, now: null, setup: async () => mkWorker() },
  { name: 'limpo (resend)', mode: 'resend', today: null, now: null, setup: async () => mkWorker() },
  { name: 'opt-out', mode: 'invite', today: 'OPTED_OUT', now: 'OPTED_OUT', setup: async () => mkWorker({ optOut: true }) },
  { name: 'opt-out (resend)', mode: 'resend', today: 'OPTED_OUT', now: 'OPTED_OUT', setup: async () => mkWorker({ optOut: true }) },
  { name: 'COOLDOWN: log de outra vaga há 1 d', mode: 'invite', today: 'COOLDOWN', now: 'COOLDOWN',
    setup: async () => { const w = await mkWorker(); await log(w, await mkJob(), ago(D)); return w; } },
  { name: 'CA-3 mesma vaga há 1 d: ALREADY_INVITED +6 d', mode: 'invite', today: 'COOLDOWN', now: 'ALREADY_INVITED', tag: 'DF-2',
    setup: async (j) => { const w = await mkWorker(); await log(w, j, ago(D)); return w; }, until: near(Date.now() + 6 * D) },
  { name: 'mesma vaga há 5 d', mode: 'invite', today: 'ALREADY_INVITED', now: 'ALREADY_INVITED',
    setup: async (j) => { const w = await mkWorker(); await log(w, j, ago(5 * D)); return w; } },
  { name: 'envio há 8 d: livre', mode: 'invite', today: null, now: null,
    setup: async (j) => { const w = await mkWorker(); await log(w, j, ago(8 * D)); return w; } },
  { name: 'throttle: 3 convites sem resposta', mode: 'invite', today: 'UNANSWERED_THROTTLE', now: 'UNANSWERED_THROTTLE',
    setup: async () => { const w = await mkWorker(); for (let i = 0; i < 3; i++) await log(w, await mkJob(), ago((10 + i) * D)); return w; } },
  { name: 'throttle também no resend', mode: 'resend', today: 'UNANSWERED_THROTTLE', now: 'UNANSWERED_THROTTLE',
    setup: async () => { const w = await mkWorker(); for (let i = 0; i < 3; i++) await log(w, await mkJob(), ago((10 + i) * D)); return w; } },
  { name: 'throttle não vale para quem engajou', mode: 'invite', today: null, now: null,
    setup: async () => {
      const w = await mkWorker(); for (let i = 0; i < 3; i++) await log(w, await mkJob(), ago((10 + i) * D));
      const j = await mkJob();
      await pool.query(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage) VALUES ($1,$2,'IN_PROGRESS')`, [w, j]);
      return w;
    } },
  { name: 'CA-18 resend: convite sent há 2 d nesta vaga', mode: 'resend', today: null, now: null,
    setup: async (j) => { const w = await mkWorker(); await log(w, j, ago(2 * D)); return w; } },
  { name: 'resend: log sent há 2 h nesta vaga', mode: 'resend', today: 'RESEND_COOLDOWN', now: 'RESEND_COOLDOWN',
    setup: async (j) => { const w = await mkWorker(); await log(w, j, ago(2 * H)); return w; }, until: near(Date.now() + 22 * H) },
  // CA-4 — reserva viva, falha ambígua e N1
  { name: 'CA-4 pending de OUTRA vaga 30 min (invite)', mode: 'invite', today: null, now: 'INVITE_IN_PROGRESS', tag: 'Q-6',
    setup: async () => { const w = await mkWorker(); await outbox(w, await mkJob(), { status: 'pending', createdAgo: 30 * MIN }); return w; } },
  { name: 'CA-4 pending de OUTRA vaga 30 min (resend)', mode: 'resend', today: null, now: 'INVITE_IN_PROGRESS', tag: 'Q-6',
    setup: async () => { const w = await mkWorker(); await outbox(w, await mkJob(), { status: 'pending', createdAgo: 30 * MIN }); return w; } },
  { name: 'CA-4 pending de OUTRA vaga 3 h: residual, convidável', mode: 'invite', today: null, now: null,
    setup: async () => { const w = await mkWorker(); await outbox(w, await mkJob(), { status: 'pending', createdAgo: 3 * H }); return w; } },
  { name: 'CA-4/N1 pending da MESMA vaga 3 h: ALREADY_INVITED até created_at+7 d', mode: 'invite', today: 'ALREADY_INVITED', now: 'ALREADY_INVITED',
    setup: async (j) => { const w = await mkWorker(); await outbox(w, j, { status: 'pending', createdAgo: 3 * H }); return w; },
    until: near(Date.now() - 3 * H + 7 * D) },
  { name: 'CA-4 sending 5 min (invite)', mode: 'invite', today: null, now: 'INVITE_IN_PROGRESS', tag: 'DF-4',
    setup: async () => { const w = await mkWorker(); await outbox(w, await mkJob(), { status: 'sending', createdAgo: 6 * MIN, processedAgo: 5 * MIN }); return w; } },
  { name: 'CA-4 sending 5 min (resend)', mode: 'resend', today: null, now: 'INVITE_IN_PROGRESS', tag: 'DF-4',
    setup: async () => { const w = await mkWorker(); await outbox(w, await mkJob(), { status: 'sending', createdAgo: 6 * MIN, processedAgo: 5 * MIN }); return w; } },
  { name: 'CA-4 sending 11 min: COOLDOWN', mode: 'invite', today: null, now: 'COOLDOWN', tag: 'DF-4',
    setup: async () => { const w = await mkWorker(); await outbox(w, await mkJob(), { status: 'sending', createdAgo: 12 * MIN, processedAgo: 11 * MIN }); return w; } },
  { name: 'CA-4 failed unknown outcome há 1 d (outra vaga): COOLDOWN', mode: 'invite', today: null, now: 'COOLDOWN', tag: 'DF-4',
    setup: async () => { const w = await mkWorker(); await outbox(w, await mkJob(), { status: 'failed', createdAgo: D, processedAgo: D, error: unknownErr }); return w; } },
  { name: 'failed unknown outcome há 1 d nesta vaga: ALREADY_INVITED', mode: 'invite', today: null, now: 'ALREADY_INVITED', tag: 'DF-4',
    setup: async (j) => { const w = await mkWorker(); await outbox(w, j, { status: 'failed', createdAgo: D, processedAgo: D, error: unknownErr }); return w; } },
  { name: 'failed COMUM (recusa) não barra', mode: 'invite', today: null, now: null,
    setup: async (j) => { const w = await mkWorker(); await outbox(w, j, { status: 'failed', createdAgo: D, processedAgo: D, error: 'Twilio error: 63016' }); return w; } },
  // CA-5 — D217 e status/telefone
  { name: 'CA-5 ficha importada com +54: NO_VERIFIABLE_LINK', mode: 'invite', today: undefined, now: 'NO_VERIFIABLE_LINK', tag: 'D217',
    setup: async () => mkWorker({ linked: true, email: `${randomUUID()}@enlite.import` }) },
  { name: 'CA-5 sem nenhum consentimento: NO_VERIFIABLE_LINK (resend)', mode: 'resend', today: undefined, now: 'NO_VERIFIABLE_LINK', tag: 'D217',
    setup: async () => mkWorker({ linked: false }) },
  { name: 'CA-5 country AR com +55: NOT_AR_CONTACT', mode: 'invite', today: undefined, now: 'NOT_AR_CONTACT', tag: 'D217',
    setup: async () => mkWorker({ phone: '+5511' }) },
  { name: 'CA-5 country BR com +54: NOT_AR_CONTACT', mode: 'resend', today: undefined, now: 'NOT_AR_CONTACT', tag: 'D217',
    setup: async () => mkWorker({ country: 'BR' }) },
  { name: 'CA-5 os dois telefones vazios: WORKER_NO_PHONE (antes da C2)', mode: 'invite', today: undefined, now: 'WORKER_NO_PHONE', tag: 'DF-2',
    setup: async () => mkWorker({ phone: null }) },
  { name: 'status DISABLED: WORKER_STATUS_INVALID', mode: 'invite', today: undefined, now: 'WORKER_STATUS_INVALID', tag: 'DF-1b',
    setup: async () => mkWorker({ status: 'DISABLED' }) },
  { name: 'INCOMPLETE_REGISTER é convidável', mode: 'invite', today: null, now: null,
    setup: async () => mkWorker({ status: 'INCOMPLETE_REGISTER' }) },
  // CA-21 — P1
  { name: 'CA-21 phone +54 mas WhatsApp +55: NOT_AR_CONTACT', mode: 'invite', today: null, now: 'NOT_AR_CONTACT', tag: 'P1',
    setup: async () => mkWorker({ phone: '+54911', wa: '+5511999990000' }) },
  { name: 'CA-21 controle: WhatsApp +54, o número que recebe é o WhatsApp', mode: 'invite', today: null, now: null, tag: 'P1',
    setup: async () => mkWorker({ phone: '+54911', wa: '+5491155550000' }), to: '+5491155550000' },
  { name: 'CA-21 sem WhatsApp, phone +55: NOT_AR_CONTACT', mode: 'invite', today: undefined, now: 'NOT_AR_CONTACT', tag: 'P1',
    setup: async () => mkWorker({ phone: '+5511' }) },
  // CA-23 — P2
  { name: 'CA-23 resend: falha ambígua há 1 h nesta vaga', mode: 'resend', today: null, now: 'RESEND_COOLDOWN', tag: 'P2',
    setup: async (j) => { const w = await mkWorker(); await outbox(w, j, { status: 'failed', createdAgo: H, processedAgo: H, error: unknownErr }); return w; },
    until: near(Date.now() + 23 * H) },
  { name: 'CA-23 controle: falha ambígua há 30 h (fora da janela)', mode: 'resend', today: null, now: null, tag: 'P2',
    setup: async (j) => { const w = await mkWorker(); await outbox(w, j, { status: 'failed', createdAgo: 30 * H, processedAgo: 30 * H, error: unknownErr }); return w; } },
];

beforeAll(async () => {
  await pool.query('SELECT 1');
});

afterAll(async () => {
  await pool.query(`DELETE FROM messaging_outbox WHERE worker_id = ANY($1)`, [seeded.workers]);
  await pool.query(`DELETE FROM whatsapp_bulk_dispatch_logs WHERE worker_id = ANY($1)`, [seeded.workers]);
  await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = ANY($1)`, [seeded.workers]);
  await pool.query(`DELETE FROM messaging_opt_out WHERE worker_id = ANY($1)`, [seeded.workers]);
  await pool.query(`DELETE FROM workers WHERE id = ANY($1)`, [seeded.workers]);
  await pool.query(`DELETE FROM job_postings WHERE id = ANY($1)`, [seeded.jobs]);
  await pool.end();
});

describe(`veredito do convite — contrato (${BASELINE ? 'guard de HOJE' : 'veredito novo'})`, () => {
  for (const sc of scenarios) {
    const expected = BASELINE ? sc.today : sc.now;
    (BASELINE && sc.today === undefined ? it.skip : it)(`${sc.name}${sc.tag ? ` [${sc.tag}]` : ''}`, async () => {
      const job = await mkJob();
      const w = await sc.setup(job);
      const r = await assertVacancyInviteAllowed(pool, w, job, { mode: sc.mode, enc } as never);
      if (expected === null) {
        expect(r.allowed).toBe(true);
        if (!BASELINE && sc.to && r.allowed) expect((r as { to: string }).to).toBe(sc.to);
      } else {
        expect(r.allowed).toBe(false);
        expect((r as { code: string }).code).toBe(expected);
        if (!BASELINE && sc.until) {
          const until = (r as { until?: string }).until;
          expect(until).toBeDefined();
          expect(sc.until(new Date(until as string))).toBe(true);
        }
      }
    });
  }
});

describe('veredito novo: KMS que lança e inexistente (CA-24)', () => {
  (BASELINE ? it.skip : it)('decrypt lança → VERDICT_UNAVAILABLE e nunca cai no phone; outro prestador segue normal', async () => {
    const job = await mkJob();
    const boom = await mkWorker({ phone: '+54911', wa: '+5491155550000' });
    const calls: string[] = [];
    const throwing = { decrypt: async (c: string | null | undefined) => { calls.push(String(c)); throw new Error('KMS down'); } };
    const r = await assertVacancyInviteAllowed(pool, boom, job, { enc: throwing });
    expect(r).toMatchObject({ allowed: false, code: 'VERDICT_UNAVAILABLE' });
    expect(calls).toHaveLength(1);
    const ok = await mkWorker();
    expect((await assertVacancyInviteAllowed(pool, ok, job, { enc })).allowed).toBe(true);
  });
  (BASELINE ? it.skip : it)('prestador inexistente → notFound', async () => {
    const r = await assertVacancyInviteAllowed(pool, randomUUID(), await mkJob(), { enc });
    expect(r).toMatchObject({ allowed: false, notFound: true });
  });
});

describe('equivalência phoneArSql × isArPhone (CA-21): as MESMAS constantes classificam igual', () => {
  const telefones = ['+5491155550000', '5491155550000', '+54 9 11 5555-0000', '(+54) 911 5555 0000', '+5511999990000', '+1 202 555 0100', '054911', '', '+55 54 99999-0000'];
  (BASELINE ? it.skip : it)('mesmo conjunto semeado, mesma classificação', async () => {
    for (const t of telefones) {
      const r = await pool.query(`SELECT ${phoneArSql('$1::text')} AS ar`, [t]);
      expect({ t, sql: r.rows[0].ar }).toEqual({ t, sql: isArPhone(t) });
    }
  });
});

describe('C1 no fragmento (a MESMA que o convite de apresentação lê)', () => {
  (BASELINE ? it.skip : it)('ficha importada (@enlite.import) e base1import: sem vínculo; self-cadastro com aceite: com vínculo', async () => {
    const imported = await mkWorker({ email: `${randomUUID()}@enlite.import` });
    const base1 = await mkWorker();
    await pool.query(`UPDATE workers SET auth_uid = 'base1import-' || id WHERE id = $1`, [base1]);
    const ok = await mkWorker();
    const q = (id: string) => pool.query(`SELECT ${hasLinkSql('w')} AS l FROM workers w WHERE w.id = $1`, [id]).then((r) => r.rows[0].l);
    expect(await q(imported)).toBe(false);
    expect(await q(base1)).toBe(false);
    expect(await q(ok)).toBe(true);
  });
});
