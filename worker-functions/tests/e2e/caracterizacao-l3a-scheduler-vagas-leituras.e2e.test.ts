/**
 * Caracterização L3a (scheduler-service) — grupo VAGAS, LEITURAS DO PAINEL (4 rotas; T280 nº 319, 352, 355, 356; card #72, T283).
 *
 *   319 GET /api/admin/vacancies/:id/notes             352 GET /api/admin/vacancies/cases-for-select
 *   355 GET /api/admin/vacancies/next-vacancy-number   356 GET /api/admin/vacancies/pending-address-review
 *
 * HTTP real contra a API da stack de teste, Postgres real, nenhum mock de dado. Efeito para fora: NENHUM nas 4 rotas.
 * Massa sintética (prefixo `crl3a-`, nomes `Crl3a…`), sem PII e sem texto clínico. As listas 352/356 são GLOBAIS (recortadas só pelo país do
 * ator): as asserções procuram as PRÓPRIAS linhas, nunca contam o total do endpoint.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - 355 é um GET que ESCREVE: `nextval('job_postings_vacancy_number_seq')` consome o número a cada chamada. Abrir o formulário "nova vaga"
 *     abre buracos na numeração e o número devolvido NÃO fica reservado para ninguém (a vaga criada depois pega outro `nextval`).
 *   - 319, 352, 355, 356 não têm `untilEnforced`: com o engine ABAC desligado qualquer staff (até `recruiter`) lê; só a falta de token dá 401.
 *   - 356 devolve `patient_name` (nome + sobrenome do paciente) em claro para quem tem `vacancy:read`; `confidence_score` sai como STRING (numeric do pg).
 *   - 319 devolve `authorEmail` resolvido por LEFT JOIN em `users`; autor sem linha em `users` (ou `created_by` fora do formato `staff:<uid>`) sai `null`.
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import { staffAuth } from './helpers/staffAuth';
import { clienteApi, novoPool, UUID_INEXISTENTE, UUID_RE } from './helpers/caracterizacaoL1';

const TAG = `crl3a-vl-${Date.now()}`;
const BASE = '/api/admin/vacancies';

describe('L3a · vagas — leituras do painel, 4 rotas (caracterização pela borda)', () => {
  const api = clienteApi();
  let pool: Pool;
  let admin: Awaited<ReturnType<typeof staffAuth>>;
  let recruiter: Awaited<ReturnType<typeof staffAuth>>;
  const pacientes: string[] = [];
  const vagas: string[] = [];
  const usuarios: string[] = [];
  let casoSeq = 0;
  const proximoCaso = () => 92000 + (Date.now() % 4000) * 10 + ++casoSeq; // único por execução; patients.case_number tem índice único parcial

  async function semearPaciente(opts: { status?: string; country?: string; dependency?: string | null; comEndereco?: boolean; deleted?: boolean; nome?: string }): Promise<{ id: string; caso: number }> {
    const id = randomUUID();
    const caso = proximoCaso();
    await pool.query(
      `INSERT INTO patients (id, clickup_task_id, first_name, last_name, country, status, case_number, dependency_level, is_test, deleted_at)
       VALUES ($1, $2, $3, 'Sintetico', $4, $5, $6, $7, true, $8)`,
      [id, `${TAG}-${id.slice(0, 8)}`, opts.nome ?? 'Crl3aPaciente', opts.country ?? 'AR', opts.status ?? 'ACTIVE', caso, opts.dependency ?? null, opts.deleted ? new Date() : null],
    );
    pacientes.push(id);
    if (opts.comEndereco !== false) {
      await pool.query(`INSERT INTO patient_addresses (patient_id, address_formatted, is_default, source) VALUES ($1, 'Calle Sintetica 1, CABA', true, 'admin_manual')`, [id]);
    }
    return { id, caso };
  }

  async function semearVaga(opts: { patientId?: string | null; comEndereco?: boolean; status?: string; deleted?: boolean } = {}): Promise<{ id: string; caso: number; vn: number }> {
    const vn = parseInt((await pool.query<{ vn: string }>("SELECT nextval('job_postings_vacancy_number_seq') AS vn")).rows[0].vn, 10);
    const caso = 93000 + vn;
    let enderecoId: string | null = null;
    if (opts.comEndereco && opts.patientId) {
      enderecoId = (await pool.query<{ id: string }>(`SELECT id FROM patient_addresses WHERE patient_id = $1 LIMIT 1`, [opts.patientId])).rows[0].id;
    }
    const id = (
      await pool.query<{ id: string }>(
        `INSERT INTO job_postings (vacancy_number, case_number, title, status, country, patient_id, patient_address_id, deleted_at)
         VALUES ($1, $2, $3, $4, 'AR', $5, $6, $7) RETURNING id`,
        [vn, caso, `${TAG} CASO ${caso}`, opts.status ?? 'SEARCHING', opts.patientId ?? null, enderecoId, opts.deleted ? new Date() : null],
      )
    ).rows[0].id;
    vagas.push(id);
    return { id, caso, vn };
  }

  beforeAll(async () => {
    pool = novoPool();
    admin = await staffAuth('crl3a-vl-admin', 'admin');
    recruiter = await staffAuth('crl3a-vl-recruiter', 'recruiter');
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM job_posting_notes WHERE job_posting_id = ANY($1)`, [vagas]).catch(() => undefined);
    await pool.query(`DELETE FROM _patient_address_match_audit WHERE job_posting_id = ANY($1)`, [vagas]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1)`, [vagas]);
    await pool.query(`DELETE FROM patient_addresses WHERE patient_id = ANY($1)`, [pacientes]);
    await pool.query(`DELETE FROM patients WHERE id = ANY($1)`, [pacientes]);
    await pool.query(`DELETE FROM users WHERE firebase_uid = ANY($1)`, [usuarios]);
    await pool.end();
  });

  describe('T280 #355 — GET /api/admin/vacancies/next-vacancy-number', () => {
    const URL = `${BASE}/next-vacancy-number`;

    it('401 sem token', async () => {
      expect((await api.get(URL)).status).toBe(401);
    });

    it('200 { success, data: { nextVacancyNumber } } com número inteiro', async () => {
      const res = await api.get(URL, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      expect(Object.keys(res.data.data)).toEqual(['nextVacancyNumber']);
      expect(Number.isInteger(res.data.data.nextVacancyNumber)).toBe(true);
    });

    it('LISTA: é GET que consome a sequência — duas chamadas seguidas devolvem números DIFERENTES e crescentes, e a sequência do banco acompanha', async () => {
      const a = (await api.get(URL, { headers: admin.headers })).data.data.nextVacancyNumber as number;
      const b = (await api.get(URL, { headers: admin.headers })).data.data.nextVacancyNumber as number;
      expect(b).toBeGreaterThan(a);
      const ultimo = parseInt((await pool.query<{ v: string }>('SELECT last_value AS v FROM job_postings_vacancy_number_seq')).rows[0].v, 10);
      expect(ultimo).toBeGreaterThanOrEqual(b);
      // o número "mostrado" não fica reservado: o próximo nextval (o de uma vaga criada) já é maior que ele
      const vaga = await semearVaga();
      expect(vaga.vn).toBeGreaterThan(b);
    });

    it('LISTA: recruiter também consome a sequência (200)', async () => {
      const res = await api.get(URL, { headers: recruiter.headers });
      expect(res.status).toBe(200);
    });
  });

  describe('T280 #352 — GET /api/admin/vacancies/cases-for-select', () => {
    const URL = `${BASE}/cases-for-select`;

    it('401 sem token', async () => {
      expect((await api.get(URL)).status).toBe(401);
    });

    it('200 { success, data[] { caseNumber, patientId, dependencyLevel } }: só paciente com caso, não apagado, em ACTIVE/PENDING_ADMISSION/ADMISSION e com endereço ativo; ordem por caso DESC', async () => {
      const ok1 = await semearPaciente({ status: 'ACTIVE', dependency: 'MODERATE' });
      const ok2 = await semearPaciente({ status: 'PENDING_ADMISSION', country: 'BR' });
      const semEndereco = await semearPaciente({ comEndereco: false });
      const statusFora = await semearPaciente({ status: 'ON_HOLD' });
      const apagado = await semearPaciente({ deleted: true });
      // endereço arquivado não conta
      const arquivado = await semearPaciente({ comEndereco: false });
      await pool.query(`INSERT INTO patient_addresses (patient_id, address_formatted, is_default, source, archived_at) VALUES ($1, 'Calle Arquivada 1', false, 'admin_manual', now())`, [arquivado.id]);

      const res = await api.get(URL, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      const linhas = res.data.data as Array<{ caseNumber: number; patientId: string; dependencyLevel: string }>;
      const porPaciente = new Map(linhas.map((l) => [l.patientId, l]));

      expect(porPaciente.get(ok1.id)).toEqual({ caseNumber: ok1.caso, patientId: ok1.id, dependencyLevel: 'MODERATE' });
      // sem dependency_level o corpo traz string vazia (COALESCE), nunca null; paciente BR entra (o ator do e2e tem AR+BR)
      expect(porPaciente.get(ok2.id)).toEqual({ caseNumber: ok2.caso, patientId: ok2.id, dependencyLevel: '' });
      for (const fora of [semEndereco, statusFora, apagado, arquivado]) expect(porPaciente.has(fora.id)).toBe(false);

      const casos = linhas.map((l) => l.caseNumber);
      expect(casos).toEqual([...casos].sort((x, y) => y - x));
    });

    it('LISTA: recruiter também lê (200) e o dependencyLevel (dado de saúde) sai igual — sem engine, `cells === null` deixa passar', async () => {
      const p = await semearPaciente({ dependency: 'SEVERE' });
      const res = await api.get(URL, { headers: recruiter.headers });
      expect(res.status).toBe(200);
      const linha = (res.data.data as Array<{ patientId: string; dependencyLevel: string }>).find((l) => l.patientId === p.id);
      expect(linha?.dependencyLevel).toBe('SEVERE');
    });
  });

  describe('T280 #356 — GET /api/admin/vacancies/pending-address-review', () => {
    const URL = `${BASE}/pending-address-review`;

    it('401 sem token', async () => {
      expect((await api.get(URL)).status).toBe(401);
    });

    it('200 { success, data[], total }: só vaga SEM endereço e não apagada; traz o nome do paciente e o último match de auditoria', async () => {
      const pac = await semearPaciente({ nome: 'Crl3aFulano' });
      const semEnd = await semearVaga({ patientId: pac.id, status: 'SEARCHING' });
      const comEnd = await semearVaga({ patientId: pac.id, comEndereco: true });
      const apagada = await semearVaga({ patientId: pac.id, deleted: true });
      await pool.query(
        `INSERT INTO _patient_address_match_audit (job_posting_id, patient_id, attempted_match, match_type, confidence_score) VALUES ($1, $2, 'Calle Vieja 99', 'FUZZY', 0.42)`,
        [semEnd.id, pac.id],
      );

      const res = await api.get(URL, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      expect(res.data.total).toBe(res.data.data.length);
      const linhas = res.data.data as Array<Record<string, unknown>>;
      const ids = linhas.map((l) => l.id);
      expect(ids).toContain(semEnd.id);
      expect(ids).not.toContain(comEnd.id);
      expect(ids).not.toContain(apagada.id);

      const linha = linhas.find((l) => l.id === semEnd.id)!;
      expect(Object.keys(linha).sort()).toEqual([
        'audit_attempted_match', 'audit_confidence_score', 'audit_match_type', 'case_number', 'id', 'legacy_address_hint',
        'patient_id', 'patient_name', 'status', 'title', 'vacancy_number',
      ]);
      expect(linha).toMatchObject({
        id: semEnd.id, case_number: semEnd.caso, vacancy_number: semEnd.vn, status: 'SEARCHING', patient_id: pac.id,
        patient_name: 'Crl3aFulano Sintetico', legacy_address_hint: 'Calle Vieja 99', audit_match_type: 'FUZZY', audit_attempted_match: 'Calle Vieja 99',
      });
      expect(linha.audit_confidence_score).toBe('0.420'); // numeric(4,3) do pg chega como string
      expect(UUID_RE.test(String(linha.id))).toBe(true);

      const casos = linhas.map((l) => l.case_number as number);
      expect(casos).toEqual([...casos].sort((x, y) => x - y));
    });

    it('vaga sem paciente e sem auditoria: patient_id fica null, patient_name fica "" (TRIM de COALESCE) e os campos de auditoria null', async () => {
      const v = await semearVaga({ patientId: null });
      const res = await api.get(URL, { headers: admin.headers });
      const linha = (res.data.data as Array<Record<string, unknown>>).find((l) => l.id === v.id)!;
      expect(linha).toMatchObject({ patient_id: null, patient_name: '', legacy_address_hint: null, audit_match_type: null, audit_confidence_score: null, audit_attempted_match: null });
    });

    it('?status= filtra pelo status da vaga (status que ninguém tem → data [] e total 0)', async () => {
      const v = await semearVaga({ status: 'SUSPENDED' });
      const so = await api.get(URL, { headers: admin.headers, params: { status: 'SUSPENDED' } });
      expect(so.status).toBe(200);
      expect((so.data.data as Array<{ status: string }>).every((l) => l.status === 'SUSPENDED')).toBe(true);
      expect((so.data.data as Array<{ id: string }>).map((l) => l.id)).toContain(v.id);

      const nenhum = await api.get(URL, { headers: admin.headers, params: { status: 'STATUS_QUE_NAO_EXISTE' } });
      expect(nenhum.status).toBe(200);
      expect(nenhum.data).toEqual({ success: true, data: [], total: 0 });
    });

    it('LISTA: recruiter também lê (200) e recebe o nome do paciente', async () => {
      const res = await api.get(URL, { headers: recruiter.headers });
      expect(res.status).toBe(200);
      expect((res.data.data as Array<{ patient_name: string | null }>).some((l) => l.patient_name === 'Crl3aFulano Sintetico')).toBe(true);
    });
  });

  describe('T280 #319 — GET /api/admin/vacancies/:id/notes', () => {
    const url = (id: string) => `${BASE}/${id}/notes`;

    it('401 sem token', async () => {
      const v = await semearVaga();
      expect((await api.get(url(v.id))).status).toBe(401);
    });

    it('404 `Vacancy <id> not found` para vaga inexistente e para vaga apagada (soft delete)', async () => {
      const inexistente = await api.get(url(UUID_INEXISTENTE), { headers: admin.headers });
      expect(inexistente.status).toBe(404);
      expect(inexistente.data).toEqual({ success: false, error: `Vacancy ${UUID_INEXISTENTE} not found` });

      const apagada = await semearVaga({ deleted: true });
      const res = await api.get(url(apagada.id), { headers: admin.headers });
      expect(res.status).toBe(404);
      expect(res.data.error).toBe(`Vacancy ${apagada.id} not found`);
    });

    it('LISTA: id que não é UUID → 500 (erro de cast do Postgres vaza como `error`), não 400/404', async () => {
      const res = await api.get(url('nao-e-uuid'), { headers: admin.headers });
      expect(res.status).toBe(500);
      expect(res.data.success).toBe(false);
      expect(String(res.data.error)).toContain('uuid');
    });

    it('200 { success, data: [] } para vaga sem anotações', async () => {
      const v = await semearVaga();
      const res = await api.get(url(v.id), { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ success: true, data: [] });
    });

    it('200 lista anotações por occurredAt DESC com a forma completa; authorEmail vem de users (staff:<uid>) ou null', async () => {
      const v = await semearVaga();
      const uid = `${TAG}-autor`;
      usuarios.push(uid);
      await pool.query(`INSERT INTO users (firebase_uid, email, role, account_type) VALUES ($1, $2, 'admin', 'staff')`, [uid, `${uid}@e2e.local`]);
      const seed = async (quando: string, cat: string, createdBy: string) =>
        (await pool.query<{ id: string }>(
          `INSERT INTO job_posting_notes (job_posting_id, occurred_at, category, contact, body, created_by) VALUES ($1, $2, $3, 'contato sintetico', 'texto sintetico', $4) RETURNING id`,
          [v.id, quando, cat, createdBy],
        )).rows[0].id;
      const antiga = await seed('2026-01-01T10:00:00Z', 'CONTATO', `staff:${uid}`);
      const nova = await seed('2026-03-01T10:00:00Z', 'DIVULGACAO', 'sistema-sem-staff');

      const res = await api.get(url(v.id), { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      const notas = res.data.data as Array<Record<string, unknown>>;
      expect(notas.map((n) => n.id)).toEqual([nova, antiga]);
      expect(Object.keys(notas[0]).sort()).toEqual(['authorEmail', 'body', 'category', 'contact', 'createdAt', 'createdBy', 'id', 'jobPostingId', 'occurredAt']);
      expect(notas[0]).toMatchObject({
        jobPostingId: v.id, occurredAt: '2026-03-01T10:00:00.000Z', category: 'DIVULGACAO', contact: 'contato sintetico', body: 'texto sintetico',
        createdBy: 'sistema-sem-staff', authorEmail: null,
      });
      expect(notas[1]).toMatchObject({ category: 'CONTATO', createdBy: `staff:${uid}`, authorEmail: `${uid}@e2e.local` });
      expect(new Date(String(notas[0].createdAt)).toISOString()).toBe(notas[0].createdAt);
    });

    it('LISTA: recruiter também lê (200)', async () => {
      const v = await semearVaga();
      const res = await api.get(url(v.id), { headers: recruiter.headers });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ success: true, data: [] });
    });
  });
});
