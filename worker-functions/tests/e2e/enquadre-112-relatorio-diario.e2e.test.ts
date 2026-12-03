/**
 * enquadre-112-relatorio-diario.e2e.test.ts — spec 112, aceite 1: a regra de contagem do relatório diário de enquadres contra
 * POSTGRES REAL, e a rota pelo processo REAL da API (montagem do `index.ts`). Dado 100% sintético, numa semana isolada
 * (dom 02/06/2019 a sáb 08/06/2019, BA = UTC-3) para não somar com o que outras suítes semeiam. Nada toca o SendGrid: só dry run.
 *
 * O teste MORRE se:
 *   - tirarem o filtro `release_kind IS DISTINCT FROM 'removed'` (convocados vira 5);
 *   - trocarem `ev.starts_at` por `ev.created_at` (os eventos nasceram "agora": a semana fica vazia);
 *   - a fronteira da semana deixar de ser domingo 00h00 a sábado 23h59 EM BA (eventos de sábado 23h30 BA e domingo 00h30 BA
 *     ficam em semanas diferentes, e ambos já são domingo em UTC).
 */
import axios from 'axios';
import { Pool } from 'pg';
import { PgEnquadreReportReader } from '../../src/modules/matching/infrastructure/PgEnquadreReportReader';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const API_URL = process.env.API_URL || 'http://localhost:8080';
const SECRET = process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only';
const RUN = Date.now().toString(36);
const code = (): string => `ENC-${Math.random().toString(36).slice(2, 8).toUpperCase().padEnd(6, '0')}`;

describe('relatório diário de enquadres (spec 112) — Postgres real', () => {
  let pool: Pool;
  let patientId: string;
  let postingId: string;
  const workerIds: string[] = [];

  const event = async (startsAt: string): Promise<string> => {
    const { rows } = await pool.query(
      `INSERT INTO enquadre_events (job_posting_id, country, host_email, host_display_name, starts_at, ends_at, event_code, created_by_uid)
       VALUES ($1, 'AR', 'host112@example.test', 'Entrevistadora Sintetica', $2::timestamptz, $2::timestamptz + interval '1 hour', $3, 'e2e112-uid')
       RETURNING id`,
      [postingId, startsAt, code()],
    );
    return rows[0].id;
  };

  /** `kind`: open = ativa, sem desfecho; closed:<outcome>; removed. */
  const participant = async (eventId: string, createdAt: string, kind: string): Promise<void> => {
    const wk = await pool.query(
      `INSERT INTO workers (auth_uid, email, country, timezone, status) VALUES ($1, $2, 'AR', 'America/Argentina/Buenos_Aires', 'REGISTERED') RETURNING id`,
      [`e2e112-${RUN}-${workerIds.length}`, `e2e112.${RUN}.${workerIds.length}@example.test`],
    );
    workerIds.push(wk.rows[0].id);
    const [release, outcome] = kind === 'open' ? [null, null] : kind === 'removed' ? ['removed', null] : ['closed', kind.split(':')[1]];
    await pool.query(
      `INSERT INTO enquadre_event_participants (event_id, job_posting_id, worker_id, added_by_uid, created_at, released_at, release_kind, outcome)
       VALUES ($1, $2, $3, 'e2e112', $4::timestamptz, CASE WHEN $5::text IS NULL THEN NULL ELSE $4::timestamptz + interval '1 day' END, $5, $6)`,
      [eventId, postingId, wk.rows[0].id, createdAt, release, outcome],
    );
  };

  const audit = async (createdAt: string, field: string, before: unknown, channel: string): Promise<void> => {
    await pool.query(
      `INSERT INTO job_posting_audit_log (job_posting_id, event_type, field_name, changes, actor_type, actor_label, created_at)
       VALUES ($1, 'UPDATED', $2, $3::jsonb, 'HUMAN', 'e2e112', $4::timestamptz)`,
      [postingId, field, JSON.stringify({ before, after: { channel, shortURL: 'https://example.test/x' } }), createdAt],
    );
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 3 });
    const pat = await pool.query(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, is_test) VALUES ($1, 'Ficticia', 'Sintetica', 'AR', true) RETURNING id`,
      [`e2e-112-${RUN}`],
    );
    patientId = pat.rows[0].id;
    const post = await pool.query(
      `INSERT INTO job_postings (title, patient_id, status, is_draft, country, is_test, case_number) VALUES ('E2E 112', $1, 'SEARCHING', false, 'AR', true, $2) RETURNING id`,
      [patientId, 820000 + Math.floor(Math.random() * 90000)],
    );
    postingId = post.rows[0].id;

    // Domingo 02/06 10h BA: 1 selecionado, 1 rechazado, 1 removido (fora dos convocados).
    const sun = await event('2019-06-02T13:00:00Z');
    await participant(sun, '2019-06-03T12:15:00Z', 'closed:selected'); // seg 09h BA
    await participant(sun, '2019-06-03T12:40:00Z', 'closed:rejected'); // seg 09h BA
    await participant(sun, '2019-06-03T12:50:00Z', 'removed'); // seg 09h BA (conta como convocação feita, como no script)
    // Sábado 08/06 23h30 BA (já domingo em UTC): 1 aberto, 1 faltou.
    const sat = await event('2019-06-09T02:30:00Z');
    await participant(sat, '2019-06-09T02:10:00Z', 'open'); // sáb 23h BA
    await participant(sat, '2019-06-05T17:00:00Z', 'closed:returned'); // qua 14h BA
    // Domingo 09/06 00h30 BA: semana seguinte.
    const next = await event('2019-06-09T03:30:00Z');
    await participant(next, '2019-06-09T04:00:00Z', 'open');
    // Sábado 01/06 23h BA (domingo 02h UTC): semana anterior.
    const prev = await event('2019-06-02T02:00:00Z');
    await participant(prev, '2019-05-30T15:00:00Z', 'open');

    await audit('2019-06-04T13:05:00Z', 'social_short_links', null, 'whatsapp'); // ter 10h BA
    await audit('2019-06-04T13:30:00Z', 'social_short_links', null, 'facebook'); // ter 10h BA
    await audit('2019-06-04T14:00:00Z', 'social_short_links', { channel: 'whatsapp' }, 'whatsapp'); // troca, não é link novo
    await audit('2019-06-04T14:00:00Z', 'title', null, 'whatsapp'); // outro campo
    await audit('2019-06-09T04:00:00Z', 'social_short_links', null, 'linkedin'); // semana seguinte
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM job_postings WHERE id = $1`, [postingId]).catch(() => undefined); // cascata: eventos, participações, auditoria
    await pool.query(`DELETE FROM workers WHERE id = ANY($1)`, [workerIds]).catch(() => undefined);
    await pool.query(`DELETE FROM patients WHERE id = $1`, [patientId]).catch(() => undefined);
    await pool.end();
  });

  const EXPECTED_DAYS = [
    { day: '2019-06-02', events: 1, invited: 2, selected: 1, quickResponse: 0, rejected: 1, returned: 0 },
    { day: '2019-06-08', events: 1, invited: 2, selected: 0, quickResponse: 0, rejected: 0, returned: 1 },
  ];

  it('o reader conta pela regra do script: semana dom–sáb em BA, sem removidos, pelo starts_at do evento', async () => {
    const r = await new PgEnquadreReportReader(pool).read('2019-06-05');
    expect(r.weekStart).toBe('2019-06-02');
    expect(r.days).toEqual(EXPECTED_DAYS);
    expect(r.invitations.sort((a, b) => (a.day + a.hour).localeCompare(b.day + b.hour))).toEqual([
      { day: '2019-06-03', hour: 9, count: 3 },
      { day: '2019-06-05', hour: 14, count: 1 },
      { day: '2019-06-08', hour: 23, count: 1 },
    ]);
    expect(r.links.sort((a, b) => String(a.channel).localeCompare(String(b.channel)))).toEqual([
      { day: '2019-06-04', hour: 10, channel: 'facebook', count: 1 },
      { day: '2019-06-04', hour: 10, channel: 'whatsapp', count: 1 },
    ]);
    expect(r.linkPostings).toBe(1);
  });

  it('a rota no processo REAL da API: sem segredo 403; dry run devolve os mesmos totais', async () => {
    const http = axios.create({ baseURL: API_URL, validateStatus: () => true });
    const body = { to: ['gabriel@example.test'], dryRun: true, referenceDate: '2019-06-08' };
    expect((await http.post('/api/internal/reports/enquadres-diario', body)).status).toBe(403);
    const res = await http.post('/api/internal/reports/enquadres-diario', body, { headers: { 'X-Internal-Secret': SECRET } });
    expect(res.status).toBe(200);
    expect(res.data.sent).toBe(0);
    expect(res.data.totals).toEqual({ events: 2, invited: 4, invitations: 5, links: 2 });
    expect(res.data.html).toContain('Enquadres — semana de 02/06 (dom) a 08/06/2019 (sáb)');
  });
});
