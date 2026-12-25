/**
 * 133-ausencia-hoje-com-entrada.e2e.test.ts @integration — spec 133 C4: ausência para HOJE é recusada quando o attendance já tem a
 * entrada do turno. API HTTP real + Postgres real; o attendance é o `attendance-stub` (docker-compose.attendance-stub.yml).
 * "Attendance fora" fica no unitário (`absenceTodayCheckIn.test.ts`): o stub é um só para a suíte inteira.
 */
import axios from 'axios';
import { Pool } from 'pg';
import { createApiClient, waitForBackend } from './helpers';
import { staffAuth } from './helpers/staffAuth';
import { seedB2, limparB2, somaDias, type SeedB2 } from './helpers/seedItinerarioB2';
import { ATTENDANCE_STUB_URL } from './helpers/caracterizacaoL1';
import { occurrenceIdOf } from '../../src/modules/case/infrastructure/WorkerItineraryReader';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const PREFIX = `ck133-${Date.now()}`;

describe('133 C4 · ausência para hoje com entrada registrada — API real @integration', () => {
  const api = createApiClient();
  let pool: Pool;
  let asAdmin: { headers: { Authorization: string } };
  let s: SeedB2;
  let slotId = '';
  let allocationId = '';
  let workerId = '';

  const service = (): string => `/api/admin/patients/${s.patientId}/contracted-services/${s.serviceId}`;
  const absence = (date: string) => api.post(`${service()}/itinerary/allocations/${allocationId}/absences`, { date, reasonCategory: 'OTHER' }, asAdmin);
  const substitution = (date: string) =>
    api.post(
      `${service()}/substitution-requests`,
      { type: 'DAYS', outgoingWorkerId: workerId, from: date, to: date, reasonCategory: 'OTHER', shifts: [{ date, slotId, substituteWorkerId: null }] },
      asAdmin,
    );
  const presence = (date: string, status: string) => axios.put(`${ATTENDANCE_STUB_URL}/_presence/${occurrenceIdOf(slotId, date, workerId)}`, { status });
  const written = async (): Promise<number[]> => {
    const r = await pool.query<{ a: number; h: number }>(
      `SELECT (SELECT count(*)::int FROM patient_itinerary_absence WHERE assignment_id = $1 AND cancelled_at IS NULL) AS a,
              (SELECT count(*)::int FROM patient_itinerary_substitution_request WHERE contracted_service_id = $2) AS h`,
      [allocationId, s.serviceId],
    );
    return [r.rows[0].a, r.rows[0].h];
  };

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    asAdmin = await staffAuth(`${PREFIX}-admin`, 'admin');
    s = await seedB2(pool, PREFIX, { schedule: 'ONE', providersNeeded: null, titularesSeg: 0, selecionados: 1 });
    workerId = s.selecionados[0];
    // Faixa no dia da semana de HOJE (14:00, para não colidir com a de segunda 08:00 da semente).
    slotId = (
      await pool.query<{ id: string }>(
        `INSERT INTO patient_itinerary_slot (contracted_service_id, weekday, start_time, duration_minutes, valid, created_by, updated_by)
         VALUES ($1, extract(dow FROM $2::date)::int, '14:00', 120, '[2026-01-01,)', $3, $3) RETURNING id`,
        [s.serviceId, s.hoje, PREFIX],
      )
    ).rows[0].id;
    const res = await api.post(`${service()}/itinerary/slots/${slotId}/allocations`, { workerId }, asAdmin);
    expect(res.status).toBe(201);
    allocationId = res.data.data.allocationId;
  });

  afterAll(async () => {
    await limparB2(pool, PREFIX);
  });

  it.each([
    ['ausência avulsa', absence],
    ['pedido de substituição', substitution],
  ])('%s: hoje com entrada → 409 CHECK_IN_ALREADY_REGISTERED e nada gravado', async (_name, post) => {
    await presence(s.hoje, 'OPEN');
    const res = await post(s.hoje);
    expect([res.status, res.data.code]).toEqual([409, 'CHECK_IN_ALREADY_REGISTERED']);
    expect(await written()).toEqual([0, 0]);
  });

  it('data futura com a presença marcada → aceita sem consultar o attendance', async () => {
    const nextWeek = await somaDias(pool, s.hoje, 7);
    await presence(nextWeek, 'OPEN');
    const res = await absence(nextWeek);
    expect(res.status).toBe(201);
    const asked = (await axios.get<Array<{ occurrence_ids: string[] }>>(`${ATTENDANCE_STUB_URL}/_requests`)).data.flatMap((r) => r.occurrence_ids);
    expect(asked).toContain(occurrenceIdOf(slotId, s.hoje, workerId)); // controle: o stub registra consultas
    expect(asked).not.toContain(occurrenceIdOf(slotId, nextWeek, workerId));
  });

  it('hoje sem entrada → aceita, sem aviso', async () => {
    await presence(s.hoje, 'NONE');
    const res = await absence(s.hoje);
    expect(res.status).toBe(201);
    expect(res.data.data).not.toHaveProperty('presenceUnverified');
  });
});
