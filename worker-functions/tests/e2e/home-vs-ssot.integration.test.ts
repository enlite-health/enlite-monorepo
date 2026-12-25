/**
 * home-vs-ssot.integration.test.ts — spec 130 / T106.
 *
 * Banco REAL: a SSOT (`fn_worker_missing_fields`) e a home (`view=home`, use case com o pool real) têm de concordar.
 *   tokens.length === 0  ⇔  missing.length === 0
 * e, quando falta algo, a lista da home é exatamente o mapa dos tokens (`homeItemsFromMissingFields`).
 * Só o decifrador de sexo é stub (KMS não existe no e2e; o sexo da fixture é um texto opaco). Sem PII, sem canal.
 */
import { Pool } from 'pg';
import { withActorContext } from '../../src/shared/database/actorContext';
import { readWorkerHomeProfile, readJobsByRadiusForHome } from '../../src/modules/matching/infrastructure/WorkerJobsByRadiusReader';
import { readWorkerMissingFields } from '../../src/modules/worker/infrastructure/WorkerCompletenessRepository';
import { homeItemsFromMissingFields, type MissingProfileItem } from '../../src/modules/matching/infrastructure/matchProfile';
import { ListJobsByRadiusForWorkerUseCase } from '../../src/modules/matching/application/ListJobsByRadiusForWorkerUseCase';

const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e',
});

const SUFFIX = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
const WORKER_IDS: string[] = [];
let seq = 0;

type Gap = 'none' | 'sex' | 'availability' | 'area-no-point' | 'area-zero' | 'first-name' | 'documents';

/** Cadastro completo (CAREGIVER), menos o que `gap` tira. */
async function makeWorker(gap: Gap): Promise<{ id: string; uid: string }> {
  seq += 1;
  const uid = `uid-ssot-home-${SUFFIX}-${seq}`;
  const phone = `+54119${String(Date.now()).slice(-6)}${String(seq).padStart(3, '0')}`;
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO workers (auth_uid, email, status, country, timezone, profession)
     VALUES ($1, $2, 'INCOMPLETE_REGISTER', 'AR', 'America/Argentina/Buenos_Aires', 'CAREGIVER') RETURNING id`,
    [uid, `ssot-home-${SUFFIX}-${seq}@ssot.test`],
  );
  const id = rows[0].id;
  WORKER_IDS.push(id);
  await pool.query(
    `UPDATE workers SET
       first_name_encrypted = $3, last_name_encrypted = 'enc-lname', sex_encrypted = $4,
       gender_encrypted = 'enc-gender', birth_date_encrypted = 'enc-bd', document_number_encrypted = 'enc-doc',
       document_type = 'DNI', languages_encrypted = 'enc-lang', phone = $2::text,
       phone_verified_normalized = normalize_phone_ar($2::text), phone_verified_at = now(),
       phone_verified_method = 'otp_whatsapp_template',
       knowledge_level = 'BASIC', title_certificate = 'DEGREE', years_experience = '3-5',
       experience_types = ARRAY['TEA'], preferred_types = ARRAY['TEA'], preferred_age_range = ARRAY['CHILD']
     WHERE id = $1`,
    [id, phone, gap === 'first-name' ? null : 'enc-fname', gap === 'sex' ? null : 'enc-sex'],
  );
  // `location` é coluna gerada de lat/lng: "sem ponto" = sem lat/lng; (0,0) tem ponto, mas é o lixo que a SSOT recusa.
  const [lat, lng] = gap === 'area-zero' ? [0, 0] : gap === 'area-no-point' ? [null, null] : [-34.6, -58.4];
  await pool.query(
    `INSERT INTO worker_service_areas (worker_id, address_line, radius_km, latitude, longitude)
     VALUES ($1, 'Av. Test 1', 10, $2, $3)`,
    [id, lat, lng],
  );
  if (gap !== 'availability') {
    await pool.query(
      `INSERT INTO worker_availability (worker_id, day_of_week, start_time, end_time, timezone)
       VALUES ($1, 1, '08:00', '18:00', 'America/Argentina/Buenos_Aires')`,
      [id],
    );
  }
  if (gap !== 'documents') {
    await pool.query(
      `INSERT INTO worker_documents (worker_id, identity_document_url, criminal_record_url)
       VALUES ($1, 'http://e.com/id', 'http://e.com/cr')`,
      [id],
    );
  }
  return { id, uid };
}

const useCase = new ListJobsByRadiusForWorkerUseCase(
  (fn) => withActorContext(pool, fn),
  undefined,
  {
    profileReader: readWorkerHomeProfile,
    homeReader: readJobsByRadiusForHome,
    decryptSex: async () => 'MALE',
    missingReader: readWorkerMissingFields,
  },
);

async function ssotTokens(workerId: string): Promise<string[]> {
  const { rows } = await pool.query<{ r: string[] }>('SELECT fn_worker_missing_fields($1::uuid) AS r', [workerId]);
  return rows[0].r;
}

async function homeMissing(uid: string): Promise<MissingProfileItem[]> {
  const res = await useCase.execute(uid, 10, { view: 'home' });
  if (!res.ok) throw new Error(`home devolveu erro ${res.code}`);
  return res.missing as MissingProfileItem[];
}

afterAll(async () => {
  if (WORKER_IDS.length) {
    await pool.query('DELETE FROM worker_service_areas WHERE worker_id = ANY($1::uuid[])', [WORKER_IDS]);
    await pool.query('DELETE FROM worker_availability WHERE worker_id = ANY($1::uuid[])', [WORKER_IDS]);
    await pool.query('DELETE FROM worker_documents WHERE worker_id = ANY($1::uuid[])', [WORKER_IDS]);
    await pool.query('DELETE FROM workers WHERE id = ANY($1::uuid[])', [WORKER_IDS]);
  }
  await pool.end();
});

describe('SSOT vazia ⇔ home sem missing (spec 130, banco real)', () => {
  const cases: Array<{ name: string; gap: Gap; token: string | null; expected: MissingProfileItem[] }> = [
    { name: 'cadastro completo', gap: 'none', token: null, expected: [] },
    { name: 'sem sexo', gap: 'sex', token: 'sex', expected: ['sex'] },
    { name: 'sem disponibilidade', gap: 'availability', token: 'worker_availability', expected: ['availability'] },
    { name: 'área de atendimento sem ponto', gap: 'area-no-point', token: 'worker_service_area_unlocated', expected: ['address'] },
    { name: 'área de atendimento no ponto (0,0)', gap: 'area-zero', token: 'worker_service_area_unlocated', expected: ['address'] },
    { name: 'sem nome', gap: 'first-name', token: 'first_name', expected: ['registration'] },
    { name: 'documento faltando', gap: 'documents', token: 'worker_documents', expected: ['registration'] },
  ];

  it.each(cases)('$name', async ({ gap, token, expected }) => {
    const { id, uid } = await makeWorker(gap);
    const tokens = await ssotTokens(id);
    const missing = await homeMissing(uid);

    expect(tokens.length === 0).toBe(missing.length === 0);
    expect(missing).toEqual(homeItemsFromMissingFields(tokens));
    expect(missing).toEqual(expected);
    if (token) expect(tokens).toContain(token);
    else expect(tokens).toEqual([]);
  });
});
