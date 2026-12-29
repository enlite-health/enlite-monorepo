/**
 * Spec 119 (T157, CA-14) — RenewCalendarWatchChannels com Google FALSO (nunca chama o Google) e Postgres real. Massa sintética
 * (ids com prefixo do run), apagada no afterAll. Mata (sabotagem → vermelho): renovar com 0 h de folga · remover a leitura ao
 * final do job · remover o stop da agenda sem evento `open`. Spec 140 (DF-7, CA-8): the import runs BEFORE the channel is
 * touched and a failure in one never prevents the other.
 */
import { createHash } from 'crypto';
import { Pool } from 'pg';
import { createApiClient, waitForBackend } from './helpers';
import { createWorker } from './worker-onboarding-journey.helpers';
import { ImportCalendarRsvps } from '../../src/modules/matching/application/ImportCalendarRsvps';
import { CalendarWatchChannelRepository } from '../../src/modules/matching/infrastructure/CalendarWatchChannelRepository';
import { RenewCalendarWatchChannels, calendarsWithOpenEvents } from '../../src/modules/matching/application/RenewCalendarWatchChannels';

const DATABASE_URL =
  process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const RUN = `t157-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const CAL = `${RUN}-cal`;
const URL_WH = 'https://wh.e2e.test/hook';
// Ancorado no relógio real: created_at vem do now() do banco e o CHECK da mig 612 exige expires_at > created_at (NOW fixo vencia).
const NOW = new Date();
const H = 3_600_000;

describe('spec 119 T157 — RenewCalendarWatchChannels (CA-14) @integration', () => {
  let pool: Pool;
  let seq = 0;
  const watch = jest.fn();
  const stop = jest.fn();
  const importer = { execute: jest.fn().mockResolvedValue({ applied: 0, seenOnly: 0 }) };

  const nothing = { corrected: 0, skipped: 0, failed: 0 };
  const reconciler = { execute: jest.fn().mockResolvedValue(nothing) };

  const job = (open: boolean, deps: Partial<ConstructorParameters<typeof RenewCalendarWatchChannels>[3]> = {}, reader: ConstructorParameters<typeof RenewCalendarWatchChannels>[2] = importer) =>
    new RenewCalendarWatchChannels(pool, { watch, stop }, reader, {
      calendarIdByCountry: { AR: CAL },
      webhookUrl: URL_WH,
      reconciler,
      openCalendars: async () => new Set(open ? [CAL] : []),
      now: () => NOW,
      ...deps,
    });
  const live = async () =>
    (await pool.query(`SELECT * FROM calendar_watch_channels WHERE calendar_id = $1 AND stopped_at IS NULL`, [CAL])).rows[0];
  const seed = (expiresInH: number, syncToken: string | null) =>
    pool.query(
      `INSERT INTO calendar_watch_channels (calendar_id, channel_id, resource_id, token_sha256, expires_at, sync_token)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [CAL, `${RUN}-old-${++seq}`, `${RUN}-oldres-${seq}`, 'b'.repeat(64), new Date(NOW.getTime() + expiresInH * H), syncToken],
    );

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  beforeEach(async () => {
    await pool.query(`DELETE FROM calendar_watch_channels WHERE calendar_id = $1`, [CAL]);
    watch.mockReset().mockImplementation(async (i: { channelId: string }) => ({
      channelId: i.channelId, resourceId: `${RUN}-res`, expiration: new Date(NOW.getTime() + 7 * 24 * H),
    }));
    stop.mockReset().mockResolvedValue(undefined);
    importer.execute.mockClear();
    reconciler.execute.mockClear();
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM calendar_watch_channels WHERE calendar_id = $1`, [CAL]);
    await pool.end();
  });

  it('agenda com evento open e sem canal: lê e cria (guarda só o hash do token)', async () => {
    expect(await job(true).execute()).toEqual({ created: 1, renewed: 0, stopped: 0, imported: 1, corrected: 0, skipped: 0, errors: 0 });
    const sent = watch.mock.calls[0][0];
    expect(sent).toMatchObject({ calendarId: CAL, address: URL_WH });
    const row = await live();
    expect(row.token_sha256).toBe(createHash('sha256').update(sent.token).digest('hex'));
    expect(row.token_sha256).not.toBe(sent.token);
    expect(importer.execute).toHaveBeenCalledWith(CAL);
  });

  it('vence em < 48 h: lê primeiro, depois renova e para o velho no Google; em > 48 h: não renova', async () => {
    await seed(47, 'tok-x');
    const old = await live();
    expect(await job(true).execute()).toMatchObject({ created: 0, renewed: 1, imported: 1, corrected: 0, skipped: 0, errors: 0 });
    expect(importer.execute.mock.invocationCallOrder[0]).toBeLessThan(watch.mock.invocationCallOrder[0]);
    expect(stop).toHaveBeenCalledWith({ channelId: old.channel_id, resourceId: old.resource_id });
    const novo = await live();
    expect(novo.channel_id).not.toBe(old.channel_id);

    watch.mockClear();
    await pool.query(`UPDATE calendar_watch_channels SET expires_at = $2 WHERE channel_id = $1`, [novo.channel_id, new Date(NOW.getTime() + 49 * H)]);
    expect(await job(true).execute()).toMatchObject({ created: 0, renewed: 0, errors: 0 });
    expect(watch).not.toHaveBeenCalled();
  });

  it('a leitura roda mesmo sem criar nem renovar (push perdido)', async () => {
    await seed(100, 'tok-y');
    await job(true).execute();
    expect(importer.execute).toHaveBeenCalledTimes(1);
  });

  it('the import fails: the channel is still taken care of and errors counts it', async () => {
    importer.execute.mockRejectedValueOnce(new Error('boom'));
    expect(await job(true).execute()).toEqual({ created: 1, renewed: 0, stopped: 0, imported: 0, corrected: 0, skipped: 0, errors: 1 });
    expect(await live()).toBeDefined();
  });

  it('CA-13: the guest correction fails: the import and the channel still ran and errors counts it', async () => {
    reconciler.execute.mockRejectedValueOnce(new Error('boom'));
    expect(await job(true).execute()).toEqual({ created: 1, renewed: 0, stopped: 0, imported: 1, corrected: 0, skipped: 0, errors: 1 });
    expect(importer.execute).toHaveBeenCalledWith(CAL);
    expect(await live()).toBeDefined();
  });

  it('the guest correction runs after a failed import and without webhook URL; its counts and failed events are reported', async () => {
    importer.execute.mockRejectedValueOnce(new Error('boom'));
    reconciler.execute.mockResolvedValueOnce({ corrected: 2, skipped: 1, failed: 1 });
    expect(await job(true, { webhookUrl: undefined }).execute()).toEqual({ created: 0, renewed: 0, stopped: 0, imported: 0, corrected: 2, skipped: 1, errors: 3 });
    expect(reconciler.execute).toHaveBeenCalledWith(CAL);
  });

  it('without webhook URL: imports, creates no channel, errors 1', async () => {
    expect(await job(true, { webhookUrl: undefined }).execute()).toEqual({ created: 0, renewed: 0, stopped: 0, imported: 1, corrected: 0, skipped: 0, errors: 1 });
    expect(watch).not.toHaveBeenCalled();
    expect(await live()).toBeUndefined();
  });

  it('no calendar id configured: errors 1 (a forgotten configuration does not look like success)', async () => {
    expect(await job(true, { calendarIdByCountry: {} }).execute()).toEqual({ created: 0, renewed: 0, stopped: 0, imported: 0, corrected: 0, skipped: 0, errors: 1 });
  });

  it('channel created at Google but not stored: the next run creates another one', async () => {
    const channels = new CalendarWatchChannelRepository();
    jest.spyOn(channels, 'replace').mockRejectedValueOnce(new Error('db down'));
    expect(await job(true, { channels }).execute()).toMatchObject({ created: 0, errors: 1 });
    expect(await live()).toBeUndefined();
    expect(await job(true, { channels }).execute()).toMatchObject({ created: 1, errors: 0 });
    expect(watch).toHaveBeenCalledTimes(2);
    expect((await live()).channel_id).toBe(watch.mock.calls[1][0].channelId);
  });

  it('CA-8: the watch call fails and the answers read from Google are stored anyway, errors > 0', async () => {
    const api = createApiClient();
    await waitForBackend(api);
    const worker = await createWorker(api, '140rn');
    const calId = `${RUN}-ev`;
    const patientId = (await pool.query(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, is_test) VALUES ($1,'Ficticia','Teste','AR',true) RETURNING id`, [`e2e-140-${RUN}`])).rows[0].id;
    const postingId = (await pool.query(
      `INSERT INTO job_postings (title, patient_id, status, is_draft, country, is_test, case_number)
       VALUES ($1,$2,'SEARCHING',false,'AR',true,$3) RETURNING id`, [`QA 140 ${RUN}`, patientId, Math.floor(Math.random() * 1e6) + 950000000])).rows[0].id;
    try {
      const eventId = (await pool.query(
        `INSERT INTO enquadre_events (job_posting_id, country, host_email, host_display_name, starts_at, ends_at, event_code, created_by_uid, calendar_event_id)
         VALUES ($1,'AR',$2,'Entrevistadora Uno', now() + interval '1 day', now() + interval '1 day 1 hour', $3, 'uid-e2e-140', $4) RETURNING id`,
        [postingId, `host.${RUN}@e2e.test`, `ENC-${RUN.slice(-6).toUpperCase()}`, calId])).rows[0].id;
      await pool.query(`INSERT INTO enquadre_event_participants (event_id, job_posting_id, worker_id, added_by_uid) VALUES ($1,$2,$3,'uid-e2e-140')`, [eventId, postingId, worker.id]);
      const reader = new ImportCalendarRsvps(pool, {
        listEvents: async () => ({ events: [{ id: calId, status: 'confirmed', attendees: [{ email: worker.email, responseStatus: 'accepted' }] }] }),
      });
      watch.mockRejectedValueOnce(new Error('boom'));
      expect(await job(true, {}, reader).execute()).toEqual({ created: 0, renewed: 0, stopped: 0, imported: 1, corrected: 0, skipped: 0, errors: 1 });
      const { rows } = await pool.query(`SELECT worker_response FROM enquadre_event_participants WHERE event_id = $1`, [eventId]);
      expect(rows).toEqual([{ worker_response: 'confirmed' }]);
    } finally {
      await pool.query(`DELETE FROM enquadre_event_participants WHERE job_posting_id = $1`, [postingId]);
      await pool.query(`DELETE FROM enquadre_events WHERE job_posting_id = $1`, [postingId]);
      await pool.query(`DELETE FROM job_postings WHERE id = $1`, [postingId]);
      await pool.query(`DELETE FROM patients WHERE id = $1`, [patientId]);
      await pool.query(`DELETE FROM workers WHERE id = $1`, [worker.id]).catch(() => {});
    }
  });

  it('agenda sem evento open: para o canal (Google + stopped_at) e não lê', async () => {
    await seed(100, 'tok-z');
    const old = await live();
    expect(await job(false).execute()).toMatchObject({ stopped: 1, created: 0, errors: 0 });
    expect(stop).toHaveBeenCalledWith({ channelId: old.channel_id, resourceId: old.resource_id });
    expect(await live()).toBeUndefined();
    expect(importer.execute).not.toHaveBeenCalled();
    expect(await job(false).execute()).toMatchObject({ stopped: 0 }); // idempotente
  });

  it('falha no Google em uma agenda: conta o erro e mantém o canal anterior', async () => {
    await seed(1, 'tok-w');
    const old = await live();
    watch.mockRejectedValueOnce(new Error('boom'));
    expect(await job(true).execute()).toMatchObject({ renewed: 0, errors: 1 });
    expect((await live()).channel_id).toBe(old.channel_id);
  });

  it('calendarsWithOpenEvents: evento open futuro entra; depois do início, não', async () => {
    const patientId = (await pool.query(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, is_test) VALUES ($1,'Ficticia','Teste','AR',true) RETURNING id`, [`e2e-157-${RUN}`])).rows[0].id;
    const postingId = (await pool.query(
      `INSERT INTO job_postings (title, patient_id, status, is_draft, country, is_test, case_number)
       VALUES ($1,$2,'SEARCHING',false,'AR',true,$3) RETURNING id`, [`QA 157 ${RUN}`, patientId, Math.floor(Math.random() * 1e6) + 940000000])).rows[0].id;
    try {
      const startsAt = new Date(Date.now() + 86_400_000);
      await pool.query(
        `INSERT INTO enquadre_events (job_posting_id, country, host_email, host_display_name, starts_at, ends_at, event_code, created_by_uid)
         VALUES ($1,'AR',$2,'Entrevistadora Uno',$3,$4,$5,'uid-e2e-157')`,
        [postingId, `host.${RUN}@e2e.test`, startsAt, new Date(startsAt.getTime() + H), `ENC-${RUN.slice(-6).toUpperCase().replace(/[^0-9A-Z]/g, '0')}`]);
      expect((await calendarsWithOpenEvents(pool, new Date(), { AR: CAL })).has(CAL)).toBe(true);
      expect((await calendarsWithOpenEvents(pool, new Date('2100-01-01'), { AR: CAL })).has(CAL)).toBe(false);
    } finally {
      await pool.query(`DELETE FROM enquadre_events WHERE job_posting_id = $1`, [postingId]);
      await pool.query(`DELETE FROM job_postings WHERE id = $1`, [postingId]);
      await pool.query(`DELETE FROM patients WHERE id = $1`, [patientId]);
    }
  });
});
