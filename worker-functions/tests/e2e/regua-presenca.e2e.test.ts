/**
 * regua-presenca.e2e.test.ts @integration — spec 123 T051 (E092, E098), banco REAL (stack `regua123`).
 *
 * O job de presença do enquadre (`EnquadrePresenceService.runOnce`, o mesmo que `POST /api/internal/jobs/enquadre-post-call` chama) mede
 * quem entrou na call e avisa a R04: `present` encerra a régua (SEQUENCE_FINISHED, cancela nada a mais); `absent` abre o S4b (S4B +
 * S4B_END) e cancela S4_24H/S4_15M; SUP-21: `unidentified` NÃO é ausência — a instância segue aberta e sem S4B.
 *
 * Meet: `FakeMeetConference` (a mesma porta do e2e de importação). Outbound: nenhum — o agendador é um dublê que só anota, e os passos
 * ficam SCHEDULED (nada dispara WhatsApp nem e-mail). Massa SINTÉTICA ("Ficticio QA"), sem PII.
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { FakeMeetConference } from '../../src/modules/matching/infrastructure/doubles/FakeMeetConference';
import { capturingLogger } from '../../src/modules/matching/infrastructure/doubles/admissionTestKit';
import { EnquadrePresenceService } from '../../src/modules/matching/application/EnquadrePresenceService';
import { HandleReguaEventUseCase } from '../../src/modules/regua/application/HandleReguaEventUseCase';
import { PgReguaRepository } from '../../src/modules/regua/infrastructure/PgReguaRepository';
import { PgReguaFactsReader } from '../../src/modules/regua/infrastructure/PgReguaFactsReader';
import { createReguaPresenceHandler } from '../../src/shared/events/handlers/ReguaPresenceHandler';
import { closeNoShowParticipation } from '../../src/modules/matching/application/closeNoShowParticipation';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const RUN = Date.now().toString(36);
const b64 = (s: string) => Buffer.from(s).toString('base64'); // KMS em passthrough nos testes
const HOUR = 3_600_000;

const CASES = ['presente', 'ausente', 'naoidentificado'] as const;
type Case = (typeof CASES)[number];
const SPACE: Record<Case, string> = { presente: 'aaa-aaaa-aaa', ausente: 'bbb-bbbb-bbb', naoidentificado: 'ccc-cccc-ccc' };

describe('presença do enquadre → régua de comunicação (spec 123 T051) @integration', () => {
  let pool: Pool;
  const wid = {} as Record<Case, string>;
  const jid = {} as Record<Case, string>;
  const eid = {} as Record<Case, string>;
  const rid = {} as Record<Case, string>;
  const scheduled: string[] = [];
  let calendarLinkId = '';
  const meet = new FakeMeetConference();
  const logs = capturingLogger();
  const slots = [1, 2, 3].map((n) => new Date(Date.now() + (24 + n) * HOUR));

  const stepsOf = async (c: Case) =>
    (await pool.query<{ step_code: string; medium: string; status: string; skip_reason: string | null }>(
      `SELECT step_code, medium, status, skip_reason FROM regua_steps WHERE instance_id = $1 ORDER BY step_code, medium`, [rid[c]],
    )).rows;
  const instance = async (c: Case) =>
    (await pool.query<{ ended_at: Date | null; end_reason: string | null }>(`SELECT ended_at, end_reason FROM regua_instances WHERE id = $1`, [rid[c]])).rows[0];
  const attendanceOf = async (c: Case) =>
    (await pool.query<{ attendance: string | null }>(`SELECT attendance FROM enquadre_event_participants WHERE event_id = $1`, [eid[c]])).rows[0].attendance;

  const runPresence = () => {
    const reguaRepo = new PgReguaRepository(pool);
    const handle = new HandleReguaEventUseCase({
      repo: reguaRepo, scheduler: { schedule: async (id) => void scheduled.push(id), cancel: async () => undefined },
      clock: { now: () => new Date() }, facts: new PgReguaFactsReader(pool),
    });
    return new EnquadrePresenceService({ db: pool, meet, log: logs.log, regua: createReguaPresenceHandler({ handle, freeSlots: async () => slots , closeNoShow: (w, j) => closeNoShowParticipation(pool, w, j) }) }).runOnce();
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    const uid = `regua123pres_${RUN}`;
    await pool.query(`INSERT INTO users (firebase_uid, email, display_name, role) VALUES ($1, $2, '123 Presenca E2E', 'admin') ON CONFLICT (firebase_uid) DO NOTHING`, [uid, `regua123pres.${RUN}@e2e.local`]);
    calendarLinkId = (await pool.query(
      `INSERT INTO tactiq_links (host_email, firebase_uid, status, status_changed_at, last_notified_status, created_at) VALUES ($1,$2,'linked',now(),'linked',now() - interval '1 day') RETURNING id`,
      [`regua123pres.${RUN}@e2e.local`, uid],
    )).rows[0].id;
    for (const c of CASES) {
      wid[c] = (await pool.query(
        `INSERT INTO workers (auth_uid, email, country, timezone, status, first_name_encrypted, last_name_encrypted)
         VALUES ($1,$2,'AR','America/Argentina/Buenos_Aires','REGISTERED',$3,$4) RETURNING id`,
        [`regua123pres_${RUN}_${c}`, `regua123pres.${RUN}.${c}@e2e.local`, b64('Ficticio'), b64(`QA ${c}`)],
      )).rows[0].id;
      jid[c] = (await pool.query(
        `INSERT INTO job_postings (title, description, status, assignee_uid) VALUES ($1, 'test', 'SEARCHING', $2) RETURNING id`, [`CASO REGUA123 PRES ${RUN} ${c}`, uid],
      )).rows[0].id;
      const start = new Date(Date.now() - 3 * HOUR);
      eid[c] = (await pool.query(
        `INSERT INTO enquadre_events (job_posting_id, country, host_email, host_display_name, starts_at, ends_at, event_code, status, meet_link, created_by_uid, import_status, conference_ended_at, meet_space_name)
         VALUES ($1,'AR',$2,'Entrevistadora Sintetica',$3,$4,$5,'open','https://meet.google.com/x','regua123-uid','pending',$6,$7) RETURNING id`,
        [jid[c], `host.${c}.${RUN}@example.test`, start, new Date(start.getTime() + 30 * 60_000), `ENC-${(RUN + Math.random().toString(36).slice(2, 5)).toUpperCase().slice(-6)}`, new Date(Date.now() - 2 * HOUR), `spaces/${SPACE[c]}`],
      )).rows[0].id;
      await pool.query(`INSERT INTO enquadre_event_participants (event_id, job_posting_id, worker_id, added_by_uid) VALUES ($1,$2,$3,'u')`, [eid[c], jid[c], wid[c]]);
      rid[c] = (await pool.query(`INSERT INTO regua_instances (regua, worker_id, job_posting_id) VALUES ('R04_ENCUADRE', $1, $2) RETURNING id`, [wid[c], jid[c]])).rows[0].id;
      // CONFIRMED = já existe o S3 (confirmação do horário); os lembretes S4 ainda pendentes
      for (const code of ['S3', 'S4_24H', 'S4_15M']) {
        await pool.query(
          `INSERT INTO regua_steps (instance_id, step_code, medium, variant, due_at, status) VALUES ($1,$2,'WHATSAPP','NONE', now() + interval '1 day', $3)`,
          [rid[c], code, 'SCHEDULED'],
        );
      }
      const rec = `conferenceRecords/${RUN}-${c}`;
      meet.setRecords(SPACE[c], [{ name: rec, startTime: start, endTime: new Date(start.getTime() + 30 * 60_000) }]);
      meet.setParticipants(rec,
        c === 'presente' ? [{ kind: 'signedin', displayName: 'Ficticio QA presente', identityKey: `users/${randomUUID()}` }]
        : c === 'naoidentificado' ? [{ kind: 'anonymous', displayName: 'Alguem', identityKey: null }]
        : []);
    }
  });

  afterAll(async () => {
    const w = Object.values(wid);
    await pool.query(`DELETE FROM regua_instances WHERE worker_id = ANY($1::uuid[])`, [w]); // passos e sinais caem em CASCADE
    await pool.query(`DELETE FROM enquadre_events WHERE id = ANY($1::uuid[])`, [Object.values(eid)]); // participantes caem em CASCADE
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [Object.values(jid)]);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [w]);
    await pool.query(`DELETE FROM tactiq_links WHERE id = $1`, [calendarLinkId]);
    await pool.query(`DELETE FROM users WHERE firebase_uid = $1`, [`regua123pres_${RUN}`]);
    await pool.end();
  });

  it('controle: as 3 R04 começam abertas, na fase CONFIRMED, sem S4B', async () => {
    for (const c of CASES) {
      expect((await instance(c)).ended_at).toBeNull();
      expect((await stepsOf(c)).map((s) => s.step_code)).not.toContain('S4B');
    }
  });

  it('uma rodada mede os 3 eventos e a régua reage a cada um', async () => {
    const summary = await runPresence();
    expect(summary.failed).toBe(0);
    expect(summary.measured).toBeGreaterThanOrEqual(3);
    expect([await attendanceOf('presente'), await attendanceOf('ausente'), await attendanceOf('naoidentificado')]).toEqual(['present', 'absent', 'unidentified']);
  });

  it('presente: a R04 termina com SEQUENCE_FINISHED e não abre S4B (E092)', async () => {
    expect(await instance('presente')).toMatchObject({ end_reason: 'SEQUENCE_FINISHED' });
    expect((await stepsOf('presente')).map((s) => s.step_code)).not.toContain('S4B');
  });

  it('ausente: a R04 vira NO_SHOW — S4B nos 2 meios agendados com os horários livres, S4_24H/S4_15M cancelados e a instância segue aberta (E098)', async () => {
    expect((await instance('ausente')).ended_at).toBeNull();
    const steps = await stepsOf('ausente');
    expect(steps.filter((s) => s.step_code === 'S4B').map((s) => [s.medium, s.status])).toEqual([['EMAIL', 'SCHEDULED'], ['WHATSAPP', 'SCHEDULED']]);
    expect(steps.filter((s) => s.step_code === 'S4_24H' || s.step_code === 'S4_15M').map((s) => s.status)).toEqual(['CANCELLED', 'CANCELLED']);
    expect(steps.some((s) => s.step_code === 'S4B_END')).toBe(true);
  });

  it('SUP-21: unidentified NÃO é ausência — sem S4B, os lembretes S4 intactos e a instância aberta', async () => {
    expect((await instance('naoidentificado')).ended_at).toBeNull();
    const steps = await stepsOf('naoidentificado');
    expect(steps.map((s) => s.step_code)).not.toContain('S4B');
    expect(steps.filter((s) => s.step_code.startsWith('S4_')).map((s) => s.status)).toEqual(['SCHEDULED', 'SCHEDULED']);
  });
});
