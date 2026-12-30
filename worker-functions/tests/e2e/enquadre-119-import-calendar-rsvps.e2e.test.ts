/**
 * Spec 119 (T155, CA-12) — ImportCalendarRsvps com Google FALSO (nunca chama o Google) e Postgres real. Massa sintética
 * (e-mails @e2e.test), apagada no afterAll. Mata (sabotagem → vermelho): tirar a comparação com `calendar_rsvp_seen` · tratar NULL
 * como mudança · mapear `tentative` como `confirmed`. Spec 140 (CA-5, CA-6): the conditional write of the last seen state and
 * the full read on every import (no incremental pointer, no live channel required).
 */
import { Pool } from 'pg';
import { AxiosInstance } from 'axios';
import { createApiClient, waitForBackend } from './helpers';
import { createWorker, type JourneyWorker } from './worker-onboarding-journey.helpers';
import { ImportCalendarRsvps } from '../../src/modules/matching/application/ImportCalendarRsvps';
import { RespondToEnquadre } from '../../src/modules/matching/application/MyEnquadresUseCases';
import type { CalendarEventsPage } from '../../src/modules/matching/infrastructure/GoogleCalendarWatchGateway';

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
  const calls: Array<Record<string, unknown>> = [];
  let script: Array<CalendarEventsPage | (() => Promise<CalendarEventsPage>)> = [];

  // Behaves like Google on an incremental read: with a syncToken only the delta comes back (nothing). The importer must never send one.
  const gateway = {
    listEvents: async (i: { calendarId: string; timeMin: Date }) => {
      calls.push({ ...i });
      if ('syncToken' in i) return { events: [] };
      const next = script.shift();
      if (!next) throw new Error('script vazio');
      return typeof next === 'function' ? next() : next;
    },
  };
  const importer = () => new ImportCalendarRsvps(pool, gateway);
  const page = (key: string, attendees: Att[], status = 'confirmed'): CalendarEventsPage => ({
    events: [{ id: ev[key].calId, status, attendees }],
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
  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    [a, b, c] = [await createWorker(api, '119ta'), await createWorker(api, '119tb'), await createWorker(api, '119tc')];
    patientId = (await pool.query(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, is_test) VALUES ($1,'Ficticia','Teste','AR',true) RETURNING id`, [`e2e-119t-${RUN}`])).rows[0].id;
    await evento('main', [a, b]);
    await evento('cancel', [c]);
  }, 90000);

  afterAll(async () => {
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
    expect(await importer().execute(CAL)).toEqual({ applied: 0, seenOnly: 1 });
    expect(await row('main', a)).toEqual({ worker_response: 'declined', calendar_rsvp_seen: 'accepted' });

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

  it('every import is a full read from now on: no sync token, even after a previous read', async () => {
    calls.length = 0;
    script = [{ events: [] }, { events: [] }];
    await importer().execute(CAL);
    await importer().execute(CAL);
    expect(calls.map((x) => Object.keys(x).sort())).toEqual([['calendarId', 'timeMin'], ['calendarId', 'timeMin']]);
    for (const x of calls) expect(Math.abs(Date.now() - (x.timeMin as Date).getTime())).toBeLessThan(10_000);
  });

  it('without a live watch channel: still reads Google and stores the answer', async () => {
    await evento('nochan', [a]);
    script = [page('nochan', [{ email: a.email, responseStatus: 'accepted' }])];
    expect(await new ImportCalendarRsvps(pool, gateway).execute(`${RUN}-no-channel`)).toEqual({ applied: 1, seenOnly: 0 });
    expect(await row('nochan', a)).toEqual({ worker_response: 'confirmed', calendar_rsvp_seen: 'accepted' });
  });

  it('CA-5: accepted -> confirmed, declined -> declined, a repeated reading writes nothing', async () => {
    await evento('twice', [a, b]);
    const listing = page('twice', [{ email: a.email, responseStatus: 'accepted' }, { email: b.email, responseStatus: 'declined' }]);
    script = [listing, listing];
    expect(await importer().execute(CAL)).toEqual({ applied: 2, seenOnly: 0 });
    expect((await row('twice', a)).worker_response).toBe('confirmed');
    expect((await row('twice', b)).worker_response).toBe('declined');
    const versions = async () => (await pool.query(
      `SELECT xmin::text, worker_responded_at FROM enquadre_event_participants WHERE event_id = $1 ORDER BY id`, [ev.twice.id])).rows;
    const before = await versions();
    expect(await importer().execute(CAL)).toEqual({ applied: 0, seenOnly: 0 });
    expect(await versions()).toEqual(before);
  });

  /** Starts an import and stops it inside the Google call, after it already read the database. */
  async function heldImport(): Promise<{ result: Promise<unknown>; answer: (p: CalendarEventsPage) => void }> {
    let answer!: (p: CalendarEventsPage) => void;
    let entered!: () => void;
    const held = new Promise<CalendarEventsPage>((r) => { answer = r; });
    const inGoogle = new Promise<void>((r) => { entered = r; });
    script.unshift(() => { entered(); return held; });
    const result = importer().execute(CAL);
    await inGoogle;
    return { result, answer };
  }

  it('CA-5: an OLD reading that finishes late does not undo the newer one', async () => {
    await evento('race', [a]);
    script = [page('race', [{ email: a.email, responseStatus: 'needsAction' }])];
    await importer().execute(CAL);
    script = [];
    const slow = await heldImport();
    script = [page('race', [{ email: a.email, responseStatus: 'declined' }])];
    await importer().execute(CAL);
    script = [page('race', [{ email: a.email, responseStatus: 'declined' }])]; // the conflict makes the late import read Google again
    slow.answer(page('race', [{ email: a.email, responseStatus: 'accepted' }]));
    expect(await slow.result).toEqual({ applied: 0, seenOnly: 0 });
    expect(await row('race', a)).toEqual({ worker_response: 'declined', calendar_rsvp_seen: 'declined' });
  });

  it('a NEWER reading that loses the write race is read again, not dropped', async () => {
    await evento('quick', [a, b]);
    script = [page('quick', [{ email: a.email, responseStatus: 'needsAction' }])];
    await importer().execute(CAL);
    script = [];
    const newer = await heldImport();
    script = [page('quick', [{ email: a.email, responseStatus: 'accepted' }])]; // the older reading writes first
    await importer().execute(CAL);
    const latest = page('quick', [{ email: a.email, responseStatus: 'declined' }, { email: b.email, responseStatus: 'accepted' }]);
    script = [latest];
    newer.answer(latest);
    expect(await newer.result).toEqual({ applied: 2, seenOnly: 0 }); // b on the first pass, a on the second
    expect(await row('quick', a)).toEqual({ worker_response: 'declined', calendar_rsvp_seen: 'declined' });
  });

  it('gives up with a named error when the write still conflicts on the third pass', async () => {
    await evento('busy', [a]);
    // Another writer moves the seen state between the database read and the write, on every pass.
    const moved = (seen: string) => async () => {
      await pool.query(`UPDATE enquadre_event_participants SET calendar_rsvp_seen = $2 WHERE event_id = $1`, [ev.busy.id, seen]);
      return page('busy', [{ email: a.email, responseStatus: 'accepted' }]);
    };
    script = [moved('needsAction'), moved('tentative'), moved('needsAction'), moved('tentative')];
    calls.length = 0;
    await expect(importer().execute(CAL)).rejects.toMatchObject({ name: 'CalendarRsvpConflictError' });
    expect(calls).toHaveLength(3);
    script = [];
  });

  it('first reading does not override an answer given in the app while Google was being read', async () => {
    await evento('during', [a]);
    script = [];
    const slow = await heldImport();
    await new RespondToEnquadre(pool).execute(a.authUid, ev.during.id, 'declined');
    slow.answer(page('during', [{ email: a.email, responseStatus: 'accepted' }]));
    expect(await slow.result).toEqual({ applied: 0, seenOnly: 1 });
    expect(await row('during', a)).toEqual({ worker_response: 'declined', calendar_rsvp_seen: 'accepted' });
  });

  it('CA-5: after the start, or on a cancelled enquadre, the answer is refused', async () => {
    await evento('past', [a]);
    await evento('off', [b]);
    await pool.query(`UPDATE enquadre_events SET starts_at = now() - interval '10 minutes', ends_at = now() + interval '50 minutes' WHERE id = $1`, [ev.past.id]);
    await pool.query(`UPDATE enquadre_events SET status = 'cancelled', cancelled_at = now(), cancelled_by_uid = 'uid-e2e-119t' WHERE id = $1`, [ev.off.id]);
    script = [{ events: [
      ...page('past', [{ email: a.email, responseStatus: 'accepted' }]).events,
      ...page('off', [{ email: b.email, responseStatus: 'accepted' }]).events,
    ] }];
    expect(await importer().execute(CAL)).toEqual({ applied: 0, seenOnly: 1 });
    expect((await row('past', a)).worker_response).toBeNull();
    expect((await row('off', b)).worker_response).toBeNull();
  });

  it('CA-6: an answer read before the participation is committed enters on the next reading', async () => {
    await evento('late', []);
    const listing = page('late', [{ email: b.email, responseStatus: 'accepted' }]);
    const writer = await pool.connect();
    try {
      await writer.query('BEGIN');
      await writer.query(
        `INSERT INTO enquadre_event_participants (event_id, job_posting_id, worker_id, added_by_uid)
         SELECT id, job_posting_id, $2, 'uid-e2e-119t' FROM enquadre_events WHERE id = $1`, [ev.late.id, b.id]);
      script = [listing];
      expect(await importer().execute(CAL)).toEqual({ applied: 0, seenOnly: 0 });
      await writer.query('COMMIT');
    } finally {
      writer.release();
    }
    script = [listing];
    expect(await importer().execute(CAL)).toEqual({ applied: 1, seenOnly: 0 });
    expect(await row('late', b)).toEqual({ worker_response: 'confirmed', calendar_rsvp_seen: 'accepted' });
  });
});
