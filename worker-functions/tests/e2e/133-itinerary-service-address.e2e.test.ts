/**
 * 133-itinerary-service-address.e2e.test.ts @integration — spec 133 C1: rua, bairro e ponto do itinerário saem do
 * endereço do SERVIÇO contratado (`patient_contracted_services.address_id`); o padrão do paciente só quando o serviço não
 * tem endereço ativo. `readWorkerWindow` contra Postgres REAL (esquema das migrations), dono do banco: prova o SQL, não a
 * RLS. Dados sintéticos.
 */
import { Pool } from 'pg';
import { hojeAr as todayInAr, limparB2 as cleanUp, seedB2, somaDias as addDays, type SeedB2 } from './helpers/seedItinerarioB2';
import { degradePoint20m, readWorkerWindow, type ItineraryItem } from '../../src/modules/case/infrastructure/WorkerItineraryReader';

const DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const TAG = `133-addr-${Date.now()}`;
const HOME = { lat: -34.6, lng: -58.4 };
const SCHOOL = { lat: -34.55, lng: -58.45 };

describe('itinerário usa o endereço do serviço (133 C1) @integration', () => {
  const pool = new Pool({ connectionString: DATABASE_URL, max: 3 });
  let seed: SeedB2;
  let today = '';
  let workerId = '';
  let homeSlot = '';
  let schoolSlot = '';
  let schoolAddressId = '';

  const insert = async (sql: string, params: unknown[]): Promise<string> => (await pool.query<{ id: string }>(sql, params)).rows[0].id;

  /**
   * Faixa 14:00 no dia da semana de `today + days` + o prestador alocado nela desde hoje. Fora das 08:00–12:00: a semente
   * já ocupa a segunda nesse horário, e no domingo "amanhã" é segunda (`pis_sem_sobreposicao`).
   */
  async function allocate(serviceId: string, vacancyId: string, days: number): Promise<string> {
    const slotId = await insert(
      `INSERT INTO patient_itinerary_slot (contracted_service_id, weekday, start_time, duration_minutes, valid, created_by, updated_by)
       VALUES ($1, extract(dow FROM $2::date)::int, '14:00', 60, '[2026-01-01,)', $3, $3) RETURNING id`,
      [serviceId, await addDays(pool, today, days), TAG],
    );
    await pool.query(
      `INSERT INTO patient_itinerary_assignment (slot_id, worker_id, application_id, valid_from, status, created_by, updated_by)
       SELECT $1, a.worker_id, a.id, $3::date, 'ACTIVE', $4, $4 FROM worker_job_applications a
        WHERE a.worker_id = $2 AND a.job_posting_id = $5`,
      [slotId, workerId, today, TAG, vacancyId],
    );
    return slotId;
  }

  beforeAll(async () => {
    today = await todayInAr(pool);
    seed = await seedB2(pool, TAG, { schedule: 'ONE', providersNeeded: 1, titularesSeg: 0, selecionados: 1 });
    workerId = seed.selecionados[0];
    await pool.query(`UPDATE patients SET zone_neighborhood = 'Barrio de la ficha' WHERE id = $1`, [seed.patientId]);
    // O serviço da semente fica na ESCOLA (não padrão); a CASA é o padrão do paciente.
    schoolAddressId = await insert('SELECT address_id AS id FROM patient_contracted_services WHERE id = $1', [seed.serviceId]);
    await pool.query(
      `UPDATE patient_addresses SET lat = $2, lng = $3, address_formatted = 'Calle Escuela 200, CABA', neighborhood = 'Belgrano', is_default = false, address_type = 'escuela' WHERE id = $1`,
      [schoolAddressId, SCHOOL.lat, SCHOOL.lng],
    );
    await pool.query(
      `INSERT INTO patient_addresses (patient_id, country, lat, lng, address_formatted, neighborhood, is_default, display_order, address_type)
       VALUES ($1, 'AR', $2, $3, 'Calle Casa 100, CABA', 'Caballito', true, 9, 'casa_madre')`,
      [seed.patientId, HOME.lat, HOME.lng],
    );
    // 2º serviço: sem endereço próprio → cai no padrão.
    const homeService = await insert(
      `INSERT INTO patient_contracted_services (patient_id, service_code, country, created_by, updated_by) VALUES ($1, 'CAREGIVER', 'AR', $2, $2) RETURNING id`,
      [seed.patientId, TAG],
    );
    const homeVacancy = await insert(
      `INSERT INTO job_postings (title, contracted_service_id, patient_id, country) VALUES ($1, $2, $3, 'AR') RETURNING id`,
      [`${TAG}-vaga-casa`, homeService, seed.patientId],
    );
    await pool.query(
      `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'QUICK_RESPONSE_TEAM', 'manual')`,
      [workerId, homeVacancy],
    );
    schoolSlot = await allocate(seed.serviceId, seed.vacancyId, 1);
    homeSlot = await allocate(homeService, homeVacancy, 2);
  });

  afterAll(async () => {
    await cleanUp(pool, TAG);
  });

  async function itemOf(slotId: string): Promise<ItineraryItem> {
    const client = await pool.connect();
    try {
      const envelope = await readWorkerWindow(client, { workerId, today });
      const item = envelope.items.find((i) => i.slot_id === slotId && i.address !== null);
      if (!item) throw new Error('sem ocorrência com endereço na janela');
      return item;
    } finally {
      client.release();
    }
  }

  const point = (p: { lat: number; lng: number }) => degradePoint20m(p.lat, p.lng);

  it('serviço na escola sai com rua, bairro e ponto da escola; o sem endereço continua com os da casa', async () => {
    expect(await itemOf(schoolSlot)).toMatchObject({
      address: { street: 'Calle Escuela', number: '200', neighborhood: 'Belgrano', kind: 'SCHOOL' },
      neighborhood: 'Belgrano',
      patient_point: point(SCHOOL),
    });
    expect(await itemOf(homeSlot)).toMatchObject({
      address: { street: 'Calle Casa', number: '100', neighborhood: 'Caballito', kind: 'HOME' },
      neighborhood: 'Caballito',
      patient_point: point(HOME),
    });
  });

  it('endereço do serviço sem bairro nem coordenada não toma emprestado o bairro nem o ponto do paciente', async () => {
    await pool.query('UPDATE patient_addresses SET neighborhood = NULL, lat = NULL, lng = NULL WHERE id = $1', [schoolAddressId]);
    expect(await itemOf(schoolSlot)).toMatchObject({ address: { street: 'Calle Escuela' }, neighborhood: null, patient_point: null });
  });

  it('endereço do serviço arquivado conta como serviço sem endereço: cai no padrão ativo', async () => {
    await pool.query('UPDATE patient_addresses SET archived_at = NOW() WHERE id = $1', [schoolAddressId]);
    expect(await itemOf(schoolSlot)).toMatchObject({ address: { street: 'Calle Casa', kind: 'HOME' }, neighborhood: 'Caballito', patient_point: point(HOME) });
  });
});
