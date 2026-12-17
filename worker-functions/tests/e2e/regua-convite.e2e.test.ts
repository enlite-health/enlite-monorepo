/**
 * regua-convite.e2e.test.ts — spec 123 T047 (DF-5, DF-6, SUP-6), banco REAL + API REAL (stack `regua123`).
 *
 * `vacancy.created` entregue à API em `/api/internal/events/process` (Pub/Sub é log em teste). O VacancyAutoInviteHandler roda o
 * matchmaking (30 km) e decide o raio do convite:
 *   (A) < 50 ATs que podem receber a ≤ 5 km → 10 km: ATs a 3 e 7 km abrem a R01 (C0 nos 2 meios); o de 20 km fica "compatível"
 *       (INVITED) só com o sinal MANUAL_OUT_OF_RADIUS e SEM passo algum;
 *   (B) ≥ 50 a ≤ 5 km → o raio fica em 5: o AT a 7 km NÃO recebe C0, vira sinal;
 *   (C) quem NÃO PODE receber (aqui: sem vínculo/consentimento; o opt-out já sai no matchmaking) não conta para os 50 (SUP-6):
 *       49 podem → 10 km → o de 7 km recebe.
 * Em todos: 0 linha em messaging_outbox com `ar_vacancy_match_%` (DF-6: o envio antigo saiu).
 *
 * Outbound: nenhum. Os passos ficam SCHEDULED (Cloud Tasks desligado em NODE_ENV=test; nada dispara). Massa SINTÉTICA
 * (sobrenome " QA", coordenadas inventadas ao redor de um ponto qualquer), sem PII.
 */
import { Pool } from 'pg';
import { createApiClient, waitForBackend } from './helpers';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
process.env.DATABASE_URL = DATABASE_URL;
const INTERNAL_SECRET = process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only';
const TAG = 'regua123-convite';
const EMAIL_SUFFIX = '@regua123-convite.e2e';
// Ponto de referência; a vaga fica aqui. Longe de Buenos Aires DE PROPÓSITO (~960 km): o matchmaking conta TODOS os ATs do banco
// a 5/30 km, e outras suítes e2e (auto-invite etc.) semeiam ATs em CABA no mesmo banco; no mesmo raio, rodando em paralelo
// (`--maxWorkers=2`), elas entram na contagem dos 50 (SUP-6) e o cenário vira aleatório.
const BASE = { lat: -32.8895, lng: -68.8458 }; // Mendoza
const KM_POR_GRAU = 111.195; // sobre o meridiano, o haversine do matchmaking dá exatamente a distância pedida
const RUN = Date.now().toString(36);

const api = createApiClient();
let pool: Pool;
let seq = 0;

const latAt = (km: number): number => BASE.lat + km / KM_POR_GRAU;

async function limpar(): Promise<void> {
  const workers = `SELECT id FROM workers WHERE email LIKE '%${EMAIL_SUFFIX}'`;
  const vagas = `SELECT id FROM job_postings WHERE patient_id IN (SELECT id FROM patients WHERE clickup_task_id = '${TAG}')`;
  await pool.query(`DELETE FROM domain_events WHERE event = 'vacancy.created' AND payload->>'jobPostingId' IN (${vagas.replace('SELECT id', 'SELECT id::text')})`);
  await pool.query(`DELETE FROM regua_instances WHERE worker_id IN (${workers})`); // passos e sinais caem em CASCADE
  await pool.query(`DELETE FROM messaging_outbox WHERE worker_id IN (${workers})`);
  await pool.query(`DELETE FROM worker_job_applications WHERE worker_id IN (${workers})`);
  await pool.query(`DELETE FROM job_postings WHERE id IN (${vagas})`);
  await pool.query(`DELETE FROM messaging_opt_out WHERE worker_id IN (${workers})`);
  await pool.query(`DELETE FROM worker_service_areas WHERE worker_id IN (${workers})`);
  await pool.query(`DELETE FROM workers WHERE email LIKE '%${EMAIL_SUFFIX}'`);
  await pool.query(`DELETE FROM patient_addresses WHERE patient_id IN (SELECT id FROM patients WHERE clickup_task_id = '${TAG}')`);
  await pool.query(`DELETE FROM patients WHERE clickup_task_id = '${TAG}'`);
}

/** `n` ATs REGISTERED a `km` da vaga, que PODEM receber (AR, telefone +54, vínculo). Devolve os ids em ordem. */
async function semearATs(label: string, n: number, km: number): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    `WITH novos AS (
       INSERT INTO workers (auth_uid, email, status, country, timezone, occupation, phone, lgpd_consent_at)
       SELECT 'uid-' || $1 || '-' || $2 || '-' || g, $1 || '-' || $2 || '-' || g || '${EMAIL_SUFFIX}',
              'REGISTERED', 'AR', 'America/Argentina/Buenos_Aires', 'AT', '+54911' || lpad((random() * 99999999)::int::text, 8, '0'), now()
         FROM generate_series(1, $3::int) g
       RETURNING id, email
     ), areas AS (
       INSERT INTO worker_service_areas (worker_id, latitude, longitude, radius_km, work_zone, address_line)
       SELECT id, $4::float, $5::float, 30, 'Zona QA', 'Calle Falsa 123 QA' FROM novos
     )
     SELECT id FROM novos ORDER BY email`,
    [label, RUN, n, latAt(km), BASE.lng],
  );
  return rows.map((r) => r.id);
}

/** Paciente + endereço lat/lng + vaga viva (por SQL; o dono bypassa RLS) + o `vacancy.created` pendente. */
async function semearVaga(): Promise<{ vagaId: string; eventId: string }> {
  const caseNumber = 99123470 + ++seq;
  const patientId = (await pool.query<{ id: string }>(
    `INSERT INTO patients (clickup_task_id, first_name, last_name, country, status, case_number) VALUES ($1, 'Ficticia', 'QA', 'AR', 'ACTIVE', $2) RETURNING id`, [TAG, caseNumber],
  )).rows[0].id;
  const addressId = (await pool.query<{ id: string }>(
    `INSERT INTO patient_addresses (patient_id, country, city, neighborhood, address_formatted, lat, lng) VALUES ($1, 'AR', 'CABA', 'Zona QA', 'Calle Falsa 123 QA', $2, $3) RETURNING id`,
    [patientId, BASE.lat, BASE.lng],
  )).rows[0].id;
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO job_postings (case_number, title, status, patient_id, patient_address_id, country, is_draft, is_test, social_short_links)
     VALUES ($1, $2, 'SEARCHING', $3, $4, 'AR', false, false, '{}'::jsonb) RETURNING id`,
    [caseNumber, `123-convite-${RUN}-${seq}`, patientId, addressId],
  );
  const vagaId = rows[0].id;
  const ev = await pool.query<{ id: string }>(
    `INSERT INTO domain_events (event, payload) VALUES ('vacancy.created', $1::jsonb) RETURNING id`, [JSON.stringify({ jobPostingId: vagaId })],
  );
  return { vagaId, eventId: ev.rows[0].id };
}

async function entregar(eventId: string): Promise<void> {
  const data = Buffer.from(JSON.stringify({ eventId })).toString('base64');
  const res = await api.post('/api/internal/events/process', { message: { data } }, { headers: { 'X-Internal-Secret': INTERNAL_SECRET } });
  expect([200, 204]).toContain(res.status);
}

type Inst = { worker_id: string; ended: boolean; steps: string[]; signals: string[] };
/** Uma linha por instância R01 da vaga: passos (cód/meio/status) e sinais. */
async function instancias(vagaId: string): Promise<Map<string, Inst[]>> {
  const { rows } = await pool.query<Inst>(
    `SELECT i.worker_id, (i.ended_at IS NOT NULL) AS ended,
            COALESCE((SELECT array_agg(s.step_code || '/' || s.medium || '/' || s.status ORDER BY s.step_code, s.medium) FROM regua_steps s WHERE s.instance_id = i.id), '{}') AS steps,
            COALESCE((SELECT array_agg(k.kind) FROM regua_recruiter_signals k WHERE k.instance_id = i.id), '{}') AS signals
       FROM regua_instances i WHERE i.regua = 'R01_INVITE' AND i.job_posting_id = $1`, [vagaId],
  );
  const map = new Map<string, Inst[]>();
  for (const r of rows) map.set(r.worker_id, [...(map.get(r.worker_id) ?? []), r]);
  return map;
}

const recebeuC0 = (i: Inst[] | undefined): boolean =>
  !!i && i.length === 1 && !i[0].ended && i[0].steps.includes('C0/WHATSAPP/SCHEDULED') && i[0].steps.includes('C0/EMAIL/SCHEDULED');
const soSinal = (i: Inst[] | undefined): boolean =>
  !!i && i.length === 1 && i[0].ended && i[0].steps.length === 0 && i[0].signals.join() === 'MANUAL_OUT_OF_RADIUS';

const outboxAntigo = async (vagaId: string): Promise<number> =>
  Number((await pool.query<{ n: string }>(`SELECT count(*) AS n FROM messaging_outbox WHERE template_slug LIKE 'ar_vacancy_match_%' AND job_posting_id = $1`, [vagaId])).rows[0].n);
const compativeis = async (vagaId: string): Promise<number> =>
  Number((await pool.query<{ n: string }>(`SELECT count(*) AS n FROM worker_job_applications WHERE job_posting_id = $1 AND application_funnel_stage = 'INVITED'`, [vagaId])).rows[0].n);

beforeAll(async () => {
  await waitForBackend(api);
  pool = new Pool({ connectionString: DATABASE_URL });
  await limpar();
});

afterEach(limpar); // cada cenário começa sem ATs, vaga, instâncias e eventos do anterior

afterAll(async () => {
  await limpar();
  await pool.end();
  const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
  await DatabaseConnection.getInstance().close();
});

describe('Régua 01 — convite por raio (T047)', () => {
  it('(A) ATs a 3, 7 e 20 km, < 50 no raio de 5 → amplia: 3 e 7 km recebem C0; 20 km só o sinal; 0 outbox antigo; reentrega não duplica', async () => {
    const [a3] = await semearATs('a3', 1, 3);
    const [a7] = await semearATs('a7', 1, 7);
    const [a20] = await semearATs('a20', 1, 20);
    const { vagaId, eventId } = await semearVaga();

    await entregar(eventId);
    const inst = await instancias(vagaId);

    expect(recebeuC0(inst.get(a3))).toBe(true);
    expect(recebeuC0(inst.get(a7))).toBe(true);
    expect(soSinal(inst.get(a20))).toBe(true);
    expect(await compativeis(vagaId)).toBe(3); // os 3 ficam compatíveis (INVITED); só 2 recebem mensagem
    expect(await outboxAntigo(vagaId)).toBe(0);

    await entregar(eventId); // reentrega
    const depois = await instancias(vagaId);
    expect([...depois.values()].flat()).toHaveLength(3);
    expect(recebeuC0(depois.get(a3))).toBe(true);
    expect(soSinal(depois.get(a20))).toBe(true);
  });

  it('(B) ≥ 50 a ≤ 5 km → o raio fica em 5: o AT de 7 km NÃO recebe C0, só o sinal', async () => {
    const perto = await semearATs('perto', 50, 4);
    const [a7] = await semearATs('a7', 1, 7);
    const { vagaId, eventId } = await semearVaga();

    await entregar(eventId);
    const inst = await instancias(vagaId);

    expect(perto.filter((id) => recebeuC0(inst.get(id)))).toHaveLength(50);
    expect(recebeuC0(inst.get(a7))).toBe(false);
    expect(soSinal(inst.get(a7))).toBe(true);
    expect(await outboxAntigo(vagaId)).toBe(0);
  });

  it('(C) SUP-6: 50 a ≤ 5 km mas 1 sem vínculo → só 49 podem receber → 10 km: o de 7 km recebe; o sem vínculo não', async () => {
    const perto = await semearATs('perto', 50, 4);
    const [a7] = await semearATs('a7', 1, 7);
    await pool.query(`UPDATE workers SET lgpd_consent_at = NULL WHERE id = $1`, [perto[0]]); // país e telefone AR, mas sem consentimento: não pode receber
    const { vagaId, eventId } = await semearVaga();

    await entregar(eventId);
    const inst = await instancias(vagaId);

    expect(recebeuC0(inst.get(a7))).toBe(true);
    expect(inst.get(perto[0])).toBeUndefined(); // no raio mas sem poder receber: nem R01 nem sinal
    expect(perto.slice(1).filter((id) => recebeuC0(inst.get(id)))).toHaveLength(49);
  });
});
