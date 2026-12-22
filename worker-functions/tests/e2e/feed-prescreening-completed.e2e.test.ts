/**
 * feed-prescreening-completed.e2e.test.ts @integration — `prescreening_completed` de `GET /api/workers/me/jobs` PELA BORDA
 * (HTTP real + Postgres real; token de worker do mock auth). O `.integration.test.ts` irmão só roda o fragmento SQL no banco;
 * este prova que a ROTA devolve o boolean certo por vaga: a sessão MAIS RECENTE do par (prestador, vaga) tem recibo COMPLETED?
 *   A: INITIATED + COMPLETED (mesma sessão)                          → true
 *   B: só INITIATED / IN_PROGRESS                                     → false
 *   C: sessão antiga COMPLETED + sessão NOVA ainda aberta             → false
 *   D: sem recibo                                                     → false (nunca null)
 * Massa sintética (paciente sobrenome " QA", prefixo `T1110-`), apagada no afterAll com contagem 0. Só ids e enums nos recibos.
 * Nenhum canal externo: GET é só SELECT; o setup usa a API local e o banco do stack de teste (WhatsApp/Twilio/Periskope: nenhum).
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { AxiosInstance } from 'axios';
import { createApiClient, waitForBackend } from './helpers';
import { cleanWorkerProfile, completeWorkerProfile } from './helpers/aptoWorkerFixture';
import {
  COMPLETE_SERVICE_AREA,
  createWorker,
  getWorkerToken,
  saveAvailability,
  saveServiceArea,
  type JourneyWorker,
} from './worker-onboarding-journey.helpers';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const PREFIXO = 'T1110-';
const { lat: LAT0, lng: LNG0 } = COMPLETE_SERVICE_AREA;
// Todas passam no perfil da prestadora (dia 1, AT, sexo F): view=home não corta nenhuma, só o recibo as diferencia.
const VAGAS = ['A-completada', 'B-aberta', 'C-velha-completada-nova-aberta', 'D-sem-recibo'] as const;

describe('prescreening_completed pela borda: GET /api/workers/me/jobs @integration', () => {
  const api: AxiosInstance = createApiClient();
  let pool: Pool;
  let worker: JourneyWorker;
  let token: string;
  const ids: Record<string, string> = {};
  const patientIds: string[] = [];

  const contagemDeTeste = async (): Promise<number> => {
    const r = await pool.query<{ n: number }>(
      `SELECT (SELECT count(*) FROM patients WHERE clickup_task_id LIKE $1)::int
            + (SELECT count(*) FROM job_postings WHERE title LIKE $1)::int
            + (SELECT count(*) FROM prescreening_event_receipt WHERE worker_id = $2)::int AS n`,
      [`${PREFIXO}%`, worker.id],
    );
    return r.rows[0].n;
  };

  const receipt = (o: { session: string; job: string; type: string; at: string }) =>
    pool.query(
      `INSERT INTO prescreening_event_receipt (event_id, session_id, worker_id, job_posting_id, event_type, source, occurred_at, received_at, card_outcome)
       VALUES ($1, $2, $3, $4, $5, 'engine', $6, $6, 'CARD_SAME_STAGE')`,
      [randomUUID(), o.session, worker.id, o.job, o.type, o.at],
    );

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    worker = await createWorker(api, '1110');
    token = await getWorkerToken(api, worker);
    await completeWorkerProfile(pool, worker.id);
    await saveServiceArea(api, token);
    await saveAvailability(api, token);
    await pool.query(`UPDATE workers SET occupation = 'AT', sex_encrypted = $2 WHERE id = $1`, [
      worker.id,
      Buffer.from('FEMALE', 'utf8').toString('base64'),
    ]);
    for (const [i, rotulo] of VAGAS.entries()) {
      const pat = await pool.query<{ id: string }>(
        `INSERT INTO patients (clickup_task_id, first_name, last_name, country, status) VALUES ($1, 'T1110', 'Paciente QA', 'AR', 'ACTIVE') RETURNING id`,
        [`${PREFIXO}pac-${i}-${Date.now()}`],
      );
      patientIds.push(pat.rows[0].id);
      const addr = await pool.query<{ id: string }>(
        `INSERT INTO patient_addresses (patient_id, city, neighborhood, lat, lng) VALUES ($1, 'Buenos Aires', $2, $3, $4) RETURNING id`,
        [pat.rows[0].id, `Barrio ${rotulo}`, LAT0 + 0.01 + i * 0.002, LNG0],
      );
      const job = await pool.query<{ id: string }>(
        `INSERT INTO job_postings (title, country, status, patient_id, case_number, patient_address_id, schedule,
                                   required_professions, required_sex, is_draft, is_test, social_short_links)
         VALUES ($1, 'AR', 'SEARCHING', $2, $3, $4, $5::jsonb, $6::text[], 'F', false, false, '{"site":"https://exemplo.invalid"}'::jsonb)
         RETURNING id`,
        [
          `${PREFIXO}${rotulo}`, pat.rows[0].id, 961000 + i, addr.rows[0].id,
          JSON.stringify([{ dayOfWeek: 1, startTime: '09:00', endTime: '13:00' }]), ['AT'],
        ],
      );
      ids[rotulo] = job.rows[0].id;
    }

    // A: sessão com INITIATED anterior e COMPLETED depois
    const sA = randomUUID();
    await receipt({ session: sA, job: ids['A-completada'], type: 'INITIATED', at: '2026-12-01T10:00:00Z' });
    await receipt({ session: sA, job: ids['A-completada'], type: 'COMPLETED', at: '2026-12-01T10:20:00Z' });
    // B: aberta, nunca completou
    const sB = randomUUID();
    await receipt({ session: sB, job: ids['B-aberta'], type: 'INITIATED', at: '2026-12-01T10:00:00Z' });
    await receipt({ session: sB, job: ids['B-aberta'], type: 'IN_PROGRESS', at: '2026-12-01T10:05:00Z' });
    // C: sessão antiga COMPLETED e sessão MAIS NOVA só INITIATED (vale a mais recente)
    await receipt({ session: randomUUID(), job: ids['C-velha-completada-nova-aberta'], type: 'COMPLETED', at: '2026-12-01T10:00:00Z' });
    await receipt({ session: randomUUID(), job: ids['C-velha-completada-nova-aberta'], type: 'INITIATED', at: '2026-12-02T09:00:00Z' });
  }, 90000);

  afterAll(async () => {
    await pool.query(`DELETE FROM prescreening_event_receipt WHERE worker_id = $1`, [worker.id]).catch(() => {});
    await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = $1`, [worker.id]).catch(() => {});
    await pool.query(`DELETE FROM job_postings WHERE title LIKE $1`, [`${PREFIXO}%`]);
    await pool.query(`DELETE FROM patient_addresses WHERE patient_id = ANY($1::uuid[])`, [patientIds]);
    await pool.query(`DELETE FROM patients WHERE clickup_task_id LIKE $1`, [`${PREFIXO}%`]);
    await cleanWorkerProfile(pool, [worker.id]).catch(() => {});
    await pool.query(`DELETE FROM workers WHERE id = $1`, [worker.id]).catch(() => {});
    expect(await contagemDeTeste()).toBe(0);
    await pool.end();
  });

  it('a rota devolve prescreening_completed true / false / false / false por vaga (view=home e sem view)', async () => {
    for (const url of ['/api/workers/me/jobs?radius_km=10&view=home', '/api/workers/me/jobs?radius_km=10']) {
      const r = await api.get(url, { headers: { Authorization: `Bearer ${token}` } });
      expect(r.status).toBe(200);
      const porVaga = new Map<string, unknown>(r.data.items.map((i: { id: string; prescreening_completed: unknown }) => [i.id, i.prescreening_completed]));
      // as 4 vagas da massa têm que estar na resposta: sem isso, o `undefined` abaixo passaria despercebido
      for (const rotulo of VAGAS) expect(porVaga.has(ids[rotulo])).toBe(true);
      expect(porVaga.get(ids['A-completada'])).toBe(true);
      expect(porVaga.get(ids['B-aberta'])).toBe(false);
      expect(porVaga.get(ids['C-velha-completada-nova-aberta'])).toBe(false);
      expect(porVaga.get(ids['D-sem-recibo'])).toBe(false);
    }
  });
});
