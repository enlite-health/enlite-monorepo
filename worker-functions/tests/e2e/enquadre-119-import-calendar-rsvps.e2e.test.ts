/**
 * Spec 119 (T155, CA-12) — ImportCalendarRsvps com Google FALSO (nunca chama o Google) e Postgres real. Massa sintética
 * (e-mails @e2e.test), apagada no afterAll. Mata (sabotagem → vermelho): tirar a comparação com `calendar_rsvp_seen` · tratar NULL
 * como mudança · mapear `tentative` como `confirmed`.
 */
import { Pool } from 'pg';
import { AxiosInstance } from 'axios';
import { createApiClient, waitForBackend } from './helpers';
import { createWorker, type JourneyWorker } from './worker-onboarding-journey.helpers';
import { ImportCalendarRsvps } from '../../src/modules/matching/application/ImportCalendarRsvps';
import { RespondToEnquadre } from '../../src/modules/matching/application/MyEnquadresUseCases';
import { SyncTokenExpired, type CalendarEventsPage } from '../../src/modules/matching/infrastructure/GoogleCalendarWatchGateway';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const RUN = `t155-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const CAL = `${RUN}-cal`;

type Att = { email: string; responseStatus: string };

describe('spec 119 T155 — ImportCalendarRsvps (CA-12) @integration', () => {
  const api: AxiosInstance = createApiClient();
  let pool: Pool;
  let a: JourneyWorker, b: JourneyWorker, c: JourneyWorker;
  let patientId: string;
  const postingIds: string[] = [];
  const ev: Record<string, { id: string; calId: string }> = {};
  const calls: Array<{ syncToken?: string | null; timeMin?: Date }> = [];
  let script: Array<CalendarEventsPage | Error> = [];

  const gateway = {
    listEvents: async (i: { calendarId: string; syncToken?: string | null; timeMin?: Date }) => {
      calls.push({ syncToken: i.syncToken, timeMin: i.timeMin });
      const next = script.shift();
      if (!next) throw new Error('script vazio');
      if (next instanceof Error) throw next;
      return next;
    },
  };
  const importer = () => new ImportCalendarRsvps(pool, gateway);
  const page = (key: string, attendees: Att[], status = 'confirmed', next = `tok-${Math.random()}`): CalendarEventsPage => ({
    events: [{ id: ev[key].calId, status, attendees }], nextSyncToken: next,
  });
  const row = async (key: string, w: JourneyWorker) =>
    (await pool.query(`SELECT worker_response, calendar_rsvp_seen FROM enquadre_event_participants WHERE event_id = $1 AND worker_id = $2`, [ev[key].id, w.id])).rows[0];

  async function evento(key: string, workers: JourneyWorker[]): Promise<void> {
    const postingId = (await pool.query(
      `INSERT INTO job_postings (title, patient_id, status, is_draft, country, is_test, case_number)
       VALUES ($1,$2,'SEARCHING',false,'AR',true,$3) RETURNING id`,
      [`QA 119 rsvp ${RUN} ${key}`, patientId, Math.floor(Math.random() * 1e6) + 930000000])).rows[0].id;
    postingIds.push(postingId);
    const calId = `${RUN}-${key}`;
    const id = (await pool.query(
      `INSERT INTO enquadre_events (job_posting_id, country, host_email, host_display_name, starts_at, ends_at, event_code, created_by_uid, calendar_event_id)
       VALUES ($1,'AR',$2,'Entrevistadora Uno', now() + interval '1 day', now() + interval '1 day 1 hour', $3, 'uid-e2e-119t', $4) RETURNING id`,
      [postingId, `host.${RUN}@e2e.test`, `ENC-${RUN.slice(-4).toUpperCase()}${key.slice(0, 2).toUpperCase()}`, calId])).rows[0].id;
    ev[key] = { id, calId };
    for (const w of workers) {
      await pool.query(`INSERT INTO enquadre_event_participants (event_id, job_posting_id, worker_id, added_by_uid) VALUES ($1,$2,$3,'uid-e2e-119t')`, [id, postingId, w.id]);
    }
  }
  const setToken = (t: string | null) => pool.query(`UPDATE calendar_watch_channels SET sync_token = $2 WHERE calendar_id = $1 AND stopped_at IS NULL`, [CAL, t]);

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    [a, b, c] = [await createWorker(api, '119ta'), await createWorker(api, '119tb'), await createWorker(api, '119tc')];
    patientId = (await pool.query(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, is_test) VALUES ($1,'Ficticia','Teste','AR',true) RETURNING id`, [`e2e-119t-${RUN}`])).rows[0].id;
    await evento('main', [a, b]);
    await evento('cancel', [c]);
    await pool.query(
      `INSERT INTO calendar_watch_channels (calendar_id, channel_id, resource_id, token_sha256, expires_at, sync_token)
       VALUES ($1,$2,'res',$3, now() + interval '7 days','tok-0')`, [CAL, `${RUN}-ch`, 'a'.repeat(64)]);
  }, 90000);

  afterAll(async () => {
    await pool.query(`DELETE FROM calendar_watch_channels WHERE calendar_id = $1`, [CAL]);
    await pool.query(`DELETE FROM enquadre_event_participants WHERE job_posting_id = ANY($1::uuid[])`, [postingIds]);
    await pool.query(`DELETE FROM enquadre_events WHERE job_posting_id = ANY($1::uuid[])`, [postingIds]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [postingIds]);
    await pool.query(`DELETE FROM patients WHERE id = $1`, [patientId]);
    for (const w of [a, b, c]) await pool.query(`DELETE FROM workers WHERE id = $1`, [w.id]).catch(() => {});
    await pool.end();
  });

  it('CA-12: anti-eco passo a passo', async () => {
    // 1) primeira leitura (seen NULL): A já disse "No puedo" no app e o Google diz accepted → continua declined, seen=accepted
    await new RespondToEnquadre(pool).execute(a.authUid, ev.main.id, 'declined');
    script = [page('main', [{ email: ` ${a.email.toUpperCase()} `, responseStatus: 'accepted' }, { email: `host.${RUN}@e2e.test`, responseStatus: 'accepted' }])];
    expect(await importer().execute(CAL)).toEqual({ channel: true, applied: 0, seenOnly: 1 });
    expect(calls[0]).toEqual({ syncToken: 'tok-0', timeMin: undefined }); // leitura incremental
    expect(await row('main', a)).toEqual({ worker_response: 'declined', calendar_rsvp_seen: 'accepted' });
    expect((await pool.query(`SELECT sync_token FROM calendar_watch_channels WHERE calendar_id=$1 AND stopped_at IS NULL`, [CAL])).rows[0].sync_token).toMatch(/^tok-0\./);

    // 2) outro participante sem resposta e accepted → confirmed (primeira leitura aplica quando não há resposta)
    script = [page('main', [{ email: b.email, responseStatus: 'accepted' }])];
    await importer().execute(CAL);
    expect(await row('main', b)).toEqual({ worker_response: 'confirmed', calendar_rsvp_seen: 'accepted' });

    // 3) B responde "No puedo" pelo app; nova notificação com o MESMO accepted → continua declined
    await new RespondToEnquadre(pool).execute(b.authUid, ev.main.id, 'declined');
    script = [page('main', [{ email: b.email, responseStatus: 'accepted' }])];
    await importer().execute(CAL);
    expect(await row('main', b)).toEqual({ worker_response: 'declined', calendar_rsvp_seen: 'accepted' });

    // 4) Gmail muda para declined → declined
    script = [page('main', [{ email: b.email, responseStatus: 'declined' }])];
    await importer().execute(CAL);
    expect(await row('main', b)).toEqual({ worker_response: 'declined', calendar_rsvp_seen: 'declined' });

    // 5) tentative → nada na resposta (só o cursor)
    script = [page('main', [{ email: b.email, responseStatus: 'tentative' }])];
    await importer().execute(CAL);
    expect(await row('main', b)).toEqual({ worker_response: 'declined', calendar_rsvp_seen: 'tentative' });

    // 6) Gmail muda de novo para accepted (mudou) → vale o mais recente: confirmed
    script = [page('main', [{ email: b.email, responseStatus: 'accepted' }])];
    await importer().execute(CAL);
    expect((await row('main', b)).worker_response).toBe('confirmed');
  });

  it('evento cancelado no Google: só o cursor muda', async () => {
    script = [page('cancel', [{ email: c.email, responseStatus: 'accepted' }], 'cancelled')];
    await importer().execute(CAL);
    expect(await row('cancel', c)).toEqual({ worker_response: null, calendar_rsvp_seen: 'accepted' });
  });

  it('410: zera o cursor e refaz a leitura completa com timeMin = agora − 1 dia', async () => {
    calls.length = 0;
    await setToken('velho');
    script = [new SyncTokenExpired(), { events: [], nextSyncToken: 'tok-novo' }];
    await importer().execute(CAL);
    expect(calls[0]).toEqual({ syncToken: 'velho', timeMin: undefined });
    expect(calls[1].syncToken).toBeUndefined();
    expect(Date.now() - calls[1].timeMin!.getTime()).toBeGreaterThan(86_300_000);
    expect((await pool.query(`SELECT sync_token FROM calendar_watch_channels WHERE calendar_id=$1 AND stopped_at IS NULL`, [CAL])).rows[0].sync_token).toBe('tok-novo');
  });

  it('sem canal vivo: não chama o Google', async () => {
    calls.length = 0;
    expect(await importer().execute(`${RUN}-sem-canal`)).toEqual({ channel: false, applied: 0, seenOnly: 0 });
    expect(calls).toHaveLength(0);
  });
});
