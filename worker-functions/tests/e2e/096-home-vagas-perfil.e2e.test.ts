/**
 * 096-home-vagas-perfil.e2e.test.ts @integration — spec 096 (CA-1, CA-3, CA-5, CA-6): `GET /api/workers/me/jobs` pela borda
 * (HTTP real + Postgres real; token de worker do mock auth). Sem `view` a resposta é a de sempre; com `view=home` só passa a vaga
 * que cabe no perfil (dia coberto + profissão + sexo), a de lista de profissões vazia entra, `center` vem arredondado e nenhuma
 * vaga devolve lat/lng. Massa sintética (paciente sobrenome " QA", prefixo `T096-`), apagada no afterAll com contagem 0.
 * Nenhum canal externo: só a API local e o banco do stack de teste.
 */
import { Pool } from 'pg';
import { AxiosInstance } from 'axios';
import { createApiClient, waitForBackend } from './helpers';
import { cleanWorkerProfile, completeWorkerProfile } from './helpers/aptoWorkerFixture';
import {
  COMPLETE_AVAILABILITY,
  COMPLETE_SERVICE_AREA,
  createWorker,
  getWorkerToken,
  saveAvailability,
  saveServiceArea,
  type JourneyWorker,
} from './worker-onboarding-journey.helpers';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const PREFIXO = 'T096-';
const { lat: LAT0, lng: LNG0 } = COMPLETE_SERVICE_AREA;

interface Seed { rotulo: string; dLat: number; schedule: unknown; professions: string[]; sex: string | null }
const DIA = (dayOfWeek: number) => [{ dayOfWeek, startTime: '09:00', endTime: '13:00' }];
// Prestadora: dias 1 e 3 (COMPLETE_AVAILABILITY), ocupação AT, sexo F. Raio pedido: 10 km (0,01 grau ≈ 1,1 km).
const SEMENTES: Seed[] = [
  { rotulo: 'passa', dLat: 0.01, schedule: DIA(1), professions: ['AT'], sex: 'F' },
  { rotulo: 'dia-descoberto', dLat: 0.012, schedule: DIA(5), professions: ['AT'], sex: null },
  { rotulo: 'outra-profissao', dLat: 0.014, schedule: DIA(1), professions: ['CUIDADOR'], sex: null },
  { rotulo: 'exige-M', dLat: 0.016, schedule: DIA(1), professions: ['AT'], sex: 'M' },
  { rotulo: 'lista-vazia', dLat: 0.018, schedule: DIA(3), professions: [], sex: null },
  { rotulo: 'fora-do-raio', dLat: 0.2, schedule: DIA(1), professions: ['AT'], sex: 'F' },
];

describe('096 home do prestador: vagas por raio com perfil de match @integration', () => {
  const api: AxiosInstance = createApiClient();
  let pool: Pool;
  let worker: JourneyWorker;
  const extras: JourneyWorker[] = [];
  let token: string;
  const ids: Record<string, string> = {};
  const patientIds: string[] = [];
  const bearer = () => ({ headers: { Authorization: `Bearer ${token}` } });

  const contagemDeTeste = async (): Promise<number> => {
    const r = await pool.query<{ n: number }>(
      `SELECT (SELECT count(*) FROM patients WHERE clickup_task_id LIKE $1)::int
            + (SELECT count(*) FROM job_postings WHERE title LIKE $1)::int AS n`,
      [`${PREFIXO}%`],
    );
    return r.rows[0].n;
  };

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    worker = await createWorker(api, '096');
    token = await getWorkerToken(api, worker);
    // Completo NA SSOT (fn_worker_missing_fields = []): a home trava com QUALQUER item faltando (spec 130), então o seed parte do
    // helper único do cadastro completo e só então fixa a zona/disponibilidade que esta spec mede (dias 1 e 3).
    await completeWorkerProfile(pool, worker.id);
    await saveServiceArea(api, token);
    await saveAvailability(api, token);
    expect(COMPLETE_AVAILABILITY.map((a) => a.dayOfWeek)).toEqual([1, 3]);
    // sexo cifrado como o stack de teste cifra (KMS em passthrough = base64) e ocupação AT
    await pool.query(`UPDATE workers SET occupation = 'AT', sex_encrypted = $2 WHERE id = $1`, [
      worker.id,
      Buffer.from('FEMALE', 'utf8').toString('base64'),
    ]);
    for (const [i, s] of SEMENTES.entries()) {
      const pat = await pool.query<{ id: string }>(
        `INSERT INTO patients (clickup_task_id, first_name, last_name, country, status) VALUES ($1, 'T096', 'Paciente QA', 'AR', 'ACTIVE') RETURNING id`,
        [`${PREFIXO}pac-${i}-${Date.now()}`],
      );
      patientIds.push(pat.rows[0].id);
      const addr = await pool.query<{ id: string }>(
        `INSERT INTO patient_addresses (patient_id, city, neighborhood, lat, lng) VALUES ($1, 'Buenos Aires', $2, $3, $4) RETURNING id`,
        [pat.rows[0].id, `Barrio ${s.rotulo}`, LAT0 + s.dLat, LNG0],
      );
      // publicação e faixa só na 'passa' (vaga manual, sem serviço: a faixa é a da própria vaga); as demais ficam null
      const [publicada, idadeMin, idadeMax] = s.rotulo === 'passa' ? ['2026-03-10T12:30:00.000Z', 25, 40] : [null, null, null];
      const job = await pool.query<{ id: string }>(
        `INSERT INTO job_postings (title, country, status, patient_id, case_number, patient_address_id, schedule,
                                   required_professions, required_sex, is_draft, is_test, social_short_links,
                                   published_at, age_range_min, age_range_max)
         VALUES ($1, 'AR', 'SEARCHING', $2, $3, $4, $5::jsonb, $6::text[], $7, false, false, '{"site":"https://exemplo.invalid"}'::jsonb, $8, $9, $10)
         RETURNING id`,
        [`${PREFIXO}${s.rotulo}`, pat.rows[0].id, 960000 + i, addr.rows[0].id, JSON.stringify(s.schedule), s.professions, s.sex, publicada, idadeMin, idadeMax],
      );
      ids[s.rotulo] = job.rows[0].id;
    }
  }, 90000);

  afterAll(async () => {
    await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = $1`, [worker.id]).catch(() => {});
    await pool.query(`DELETE FROM job_postings WHERE title LIKE $1`, [`${PREFIXO}%`]);
    await pool.query(`DELETE FROM patient_addresses WHERE patient_id = ANY($1::uuid[])`, [patientIds]);
    await pool.query(`DELETE FROM patients WHERE clickup_task_id LIKE $1`, [`${PREFIXO}%`]);
    for (const w of [worker, ...extras]) {
      await cleanWorkerProfile(pool, [w.id]).catch(() => {});
      await pool.query(`DELETE FROM workers WHERE id = $1`, [w.id]).catch(() => {});
    }
    expect(await contagemDeTeste()).toBe(0);
    await pool.end();
  });

  it('CA-1 sem view: as 5 vagas do raio (todas), sem center nem applied, como sempre', async () => {
    const r = await api.get('/api/workers/me/jobs?radius_km=10', bearer());
    expect(r.status).toBe(200);
    expect(Object.keys(r.data)).toEqual(['items']);
    const meus = r.data.items.filter((i: { id: string }) => Object.values(ids).includes(i.id));
    expect(meus.map((i: { id: string }) => i.id).sort()).toEqual(
      ['passa', 'dia-descoberto', 'outra-profissao', 'exige-M', 'lista-vazia'].map((k) => ids[k]).sort(),
    );
  });

  it('CA-5 view=home: só passa a que cabe no perfil (a de lista vazia entra); center arredondado a 3 casas; applied todos true', async () => {
    const r = await api.get('/api/workers/me/jobs?radius_km=10&view=home', bearer());
    expect(r.status).toBe(200);
    const meus = r.data.items.filter((i: { id: string }) => Object.values(ids).includes(i.id));
    expect(meus.map((i: { id: string }) => i.id).sort()).toEqual([ids['passa'], ids['lista-vazia']].sort());
    expect(r.data.center).toEqual({ lat: Math.round(LAT0 * 1000) / 1000, lng: Math.round(LNG0 * 1000) / 1000 });
    expect(r.data.applied).toEqual({ schedule: true, profession: true, sex: true });
  });

  it('CA-3/CA-6 nenhum item devolve lat/lng/endereço/sexo; chaves fechadas', async () => {
    const r = await api.get('/api/workers/me/jobs?radius_km=100&view=home', bearer());
    const proibidas = ['lat', 'lng', 'latitude', 'longitude', 'address_formatted', 'required_sex', 'sex', 'phone'];
    for (const item of r.data.items) {
      expect(Object.keys(item).sort()).toEqual(
        ['age_range_max', 'age_range_min', 'already_applied', 'applied_at', 'case_number', 'city', 'distance_km', 'id', 'is_new', 'neighborhood', 'prescreening_completed', 'published_at', 'schedule', 'service', 'state', 'title', 'vacancy_number', 'worker_type'].sort(),
      );
      for (const k of proibidas) expect(item).not.toHaveProperty(k);
    }
    expect(Object.keys(r.data).sort()).toEqual(['applied', 'center', 'items', 'missing', 'nearest']);
    // há vaga no raio de 100 km ⇒ sem fallback
    expect(r.data.items.length).toBeGreaterThan(0);
    expect(r.data.nearest).toEqual([]);
  });

  it('spec 133: publicação, selo e faixa etária saem com o valor da vaga; vaga sem eles devolve null', async () => {
    const itens = async () => {
      const r = await api.get('/api/workers/me/jobs?radius_km=10&view=home', bearer());
      return (rotulo: string) => r.data.items.find((i: { id: string }) => i.id === ids[rotulo]);
    };
    const item = await itens();
    expect(item('passa')).toMatchObject({ published_at: '2026-03-10T12:30:00.000Z', is_new: false, age_range_min: 25, age_range_max: 40 });
    expect(item('lista-vazia')).toMatchObject({ published_at: null, is_new: null, age_range_min: null, age_range_max: null });
    // D1040: publicada há menos de 7 dias é "Nueva"
    await pool.query(`UPDATE job_postings SET published_at = NOW() - interval '1 day' WHERE id = $1`, [ids['lista-vazia']]);
    expect((await itens())('lista-vazia')).toMatchObject({ is_new: true });
  });

  it('view desconhecido é ignorado (não é erro): resposta igual à sem view', async () => {
    const r = await api.get('/api/workers/me/jobs?radius_km=10&view=qualquer', bearer());
    expect(r.status).toBe(200);
    expect(Object.keys(r.data)).toEqual(['items']);
  });

  // Decisão 19/11: sem cadastro completo (endereço, profissão, sexo, disponibilidade) não há mapa nem vaga.
  // Parte do cadastro completo na SSOT e tira EXATAMENTE o item da flag `false` (a SSOT lê `profession`, não `occupation`).
  async function incompleto(tag: string, opts: { zona: boolean; disponibilidade: boolean; sexo: boolean; ocupacao: boolean }) {
    const w = await createWorker(api, tag);
    extras.push(w);
    const t = await getWorkerToken(api, w);
    await completeWorkerProfile(pool, w.id);
    if (!opts.zona) await pool.query(`DELETE FROM worker_service_areas WHERE worker_id = $1`, [w.id]);
    if (!opts.disponibilidade) await pool.query(`DELETE FROM worker_availability WHERE worker_id = $1`, [w.id]);
    // Profissão NULL na SSOT também deixa `worker_documents` pendente (migration 212: `profession != 'AT'` é NULL), então aqui os
    // documentos de AT entram para que a flag tire SÓ a profissão. `profession` fica CAREGIVER quando há (AT exigiria CV+certificado).
    if (!opts.ocupacao) {
      await pool.query(`UPDATE worker_documents SET resume_cv_url = 'http://e.example.test/cv', at_certificate_url = 'http://e.example.test/at' WHERE worker_id = $1`, [w.id]);
    }
    await pool.query(`UPDATE workers SET profession = $2, occupation = $3, sex_encrypted = $4 WHERE id = $1`, [
      w.id, opts.ocupacao ? 'CAREGIVER' : null, opts.ocupacao ? 'AT' : null, opts.sexo ? Buffer.from('FEMALE', 'utf8').toString('base64') : null,
    ]);
    return api.get('/api/workers/me/jobs?radius_km=100&view=home', { headers: { Authorization: `Bearer ${t}` } });
  }

  it.each([
    ['sem-endereco', { zona: false, disponibilidade: true, sexo: true, ocupacao: true }, ['address'], false],
    ['sem-profissao', { zona: true, disponibilidade: true, sexo: true, ocupacao: false }, ['profession'], true],
    ['sem-sexo', { zona: true, disponibilidade: true, sexo: false, ocupacao: true }, ['sex'], true],
    ['sem-disponibilidade', { zona: true, disponibilidade: false, sexo: true, ocupacao: true }, ['availability'], true],
    ['dois-faltando', { zona: false, disponibilidade: false, sexo: true, ocupacao: true }, ['address', 'availability'], false],
  ] as const)('cadastro incompleto (%s) → 200, items vazio e missing = %j (nenhuma vaga vaza)', async (tag, opts, missing, temCenter) => {
    const r = await incompleto(`inc-${tag}`, opts);
    expect(r.status).toBe(200);
    expect(r.data.items).toEqual([]);
    expect(r.data.missing).toEqual(missing);
    expect('center' in r.data).toBe(temCenter);
  });

  it('096 fallback: prestadora longe de tudo (~1000 km) → items vazio e nearest com até 10 vagas por distância, mesmo formato, sem lat/lng', async () => {
    const w = await createWorker(api, 'longe');
    extras.push(w);
    const t = await getWorkerToken(api, w);
    await completeWorkerProfile(pool, w.id);
    await pool.query(`UPDATE workers SET occupation = 'AT', sex_encrypted = $2 WHERE id = $1`, [w.id, Buffer.from('FEMALE', 'utf8').toString('base64')]);
    // move a zona viva para Mendoza; `location` é coluna GERADA de lat/lng (migration 084), então só lat/lng se atualizam
    await pool.query(
      `UPDATE worker_service_areas SET latitude = -32.89, longitude = -68.84
       WHERE worker_id = $1 AND deleted_at IS NULL`,
      [w.id],
    );
    const r = await api.get('/api/workers/me/jobs?radius_km=100&view=home', { headers: { Authorization: `Bearer ${t}` } });
    expect(r.status).toBe(200);
    expect(r.data.items).toEqual([]);
    expect(r.data.nearest.length).toBeGreaterThan(0);
    expect(r.data.nearest.length).toBeLessThanOrEqual(10);
    const dist: number[] = r.data.nearest.map((i: { distance_km: number }) => i.distance_km);
    expect(dist).toEqual([...dist].sort((x, y) => x - y));
    expect(dist[0]).toBeGreaterThan(100);
    for (const item of r.data.nearest) for (const k of ['lat', 'lng', 'address_formatted', 'required_sex']) expect(item).not.toHaveProperty(k);
  });

  it('cadastro completo → missing []', async () => {
    const r = await api.get('/api/workers/me/jobs?radius_km=10&view=home', bearer());
    expect(r.data.missing).toEqual([]);
  });
});
