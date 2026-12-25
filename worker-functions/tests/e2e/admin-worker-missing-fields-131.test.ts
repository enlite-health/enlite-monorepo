/**
 * admin-worker-missing-fields-131.test.ts
 *
 * Spec 131 / fase 0 (T004) — BO-01, BO-02, BO-10: o admin precisa ver o que falta no cadastro.
 * Estes casos nascem VERMELHOS: o conserto (leitor em lote + `missingFields` no detalhe e na lista) vem na T104.
 *
 *   (1) detalhe: REGISTERED com endereço sem ponto → `missingFields` não vazio
 *   (2) detalhe: incompleta sem documento → `missingFields` = `fn_worker_missing_fields(id)` (token cru)
 *   (3) detalhe: leitor só com `worker:read` → só tokens do conjunto conhecido, nenhum valor de campo novo
 *   (4) lista: a linha da REGISTERED sem ponto traz `missingFields` não vazio
 *   (5) lista: a mesma linha com documentos incompletos NÃO diz `documentsComplete: true`
 *   controles (verdes): export sem `missingFields` (K5) · linha DISABLED sem `missingFields` calculado
 *
 * Massa sintética (`W131 QA`-style via e-mail fictício), sem PII real. (1)(2)(4)(5) e os controles passam pela API
 * viva (MockAuth); (3) monta as rotas REAIS em processo com a decisão por célula ligada, porque a stack local
 * não enforça ABAC.
 */

import { Pool } from 'pg';
import { createApiClient, getMockToken, waitForBackend } from './helpers';
import {
  TENANT_E2E,
  tokenMock,
  montarAppDeFamilia,
  limparIamFixtures,
  grupoComCelulas,
  type AppDeFamilia,
} from './helpers/permissionFamilyHarness';

const DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';

// Conjunto conhecido pela tela (KNOWN_TOKENS de `incompleteFieldDestinations.ts` do frontend, copiado: o contract test
// do frontend o mantém em sincronia com a função SQL) + o token novo da migration 626.
const KNOWN_TOKENS = [
  'first_name', 'last_name', 'sex', 'gender', 'birth_date', 'document_number', 'phone', 'phone_unverified',
  'languages', 'profession', 'knowledge_level', 'title_certificate', 'years_experience', 'experience_types',
  'preferred_types', 'preferred_age_range', 'worker_service_areas', 'worker_availability', 'worker_documents',
  'doc_resume_cv', 'doc_identity_document', 'doc_criminal_record', 'doc_at_certificate',
  'unvalidated_resume_cv', 'unvalidated_identity_document', 'unvalidated_criminal_record', 'unvalidated_at_certificate',
  'worker_service_area_unlocated',
];

const SUFFIX = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
const ADDRESS_LINE = `Av. Sintetica 131-${SUFFIX}`;
const LIMITED_UID = `w131-limited-${SUFFIX}`;
const LIMITED_GROUP = `W131 Limited ${SUFFIX}`;

describe('missingFields no admin (spec 131: BO-01/BO-02/BO-10)', () => {
  const api = createApiClient();
  let pool: Pool;
  let adminToken: string;
  const ids: string[] = [];
  let phoneSeq = 0;

  let unlocatedId: string; // REGISTERED, cadastro e documentos completos, área SEM ponto
  let noDocsId: string; // INCOMPLETE_REGISTER, tudo menos documento
  let disabledId: string; // DISABLED
  let docsIncompleteId: string; // REGISTERED, área com ponto, sem documentos

  const authHeaders = () => ({ headers: { Authorization: `Bearer ${adminToken}` } });

  async function seedWorker(opts: {
    status: 'REGISTERED' | 'INCOMPLETE_REGISTER' | 'DISABLED';
    tag: string;
    area: 'none' | 'unlocated' | 'located';
    documents: boolean;
  }): Promise<string> {
    phoneSeq += 1; // phone é UNIQUE
    const phone = `+54118${String(Date.now()).slice(-6)}${String(phoneSeq).padStart(3, '0')}`;
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, status, country, timezone, profession)
       VALUES ($1, $2, $3, 'AR', 'America/Argentina/Buenos_Aires', 'CAREGIVER') RETURNING id`,
      [`uid-w131-${SUFFIX}-${opts.tag}`, `w131-${SUFFIX}-${opts.tag}@w131.test`, opts.status],
    );
    const id = rows[0].id;
    ids.push(id);
    await pool.query(
      `UPDATE workers SET
         first_name_encrypted = 'enc-fname', last_name_encrypted = 'enc-lname', sex_encrypted = 'enc-sex',
         gender_encrypted = 'enc-gender', birth_date_encrypted = 'enc-bd', document_number_encrypted = 'enc-doc',
         document_type = 'DNI', languages_encrypted = 'enc-lang', phone = $2::text,
         phone_verified_normalized = normalize_phone_ar($2::text), phone_verified_at = now(),
         phone_verified_method = 'otp_whatsapp_template',
         knowledge_level = 'BASIC', title_certificate = 'DEGREE', years_experience = '3-5',
         experience_types = ARRAY['TEA'], preferred_types = ARRAY['TEA'], preferred_age_range = ARRAY['CHILD']
       WHERE id = $1`,
      [id, phone],
    );
    if (opts.area !== 'none') {
      const [lat, lng] = opts.area === 'located' ? ['-34.6', '-58.4'] : ['NULL', 'NULL'];
      await pool.query(
        `INSERT INTO worker_service_areas (worker_id, address_line, radius_km, latitude, longitude)
         VALUES ($1, $2, 10, ${lat}, ${lng})`,
        [id, ADDRESS_LINE],
      );
    }
    await pool.query(
      `INSERT INTO worker_availability (worker_id, day_of_week, start_time, end_time, timezone)
       VALUES ($1, 1, '08:00', '18:00', 'America/Argentina/Buenos_Aires')`,
      [id],
    );
    if (opts.documents) {
      const validation = { validated_by: 'qa@enlite.test', validated_at: '2026-10-22T00:00:00Z' };
      await pool.query(
        `INSERT INTO worker_documents (worker_id, identity_document_url, criminal_record_url, document_validations)
         VALUES ($1, 'http://e.com/id', 'http://e.com/cr', $2::jsonb)`,
        [id, JSON.stringify({ identity_document: validation, criminal_record: validation })],
      );
    }
    return id;
  }

  async function rawMissing(id: string): Promise<string[]> {
    const { rows } = await pool.query<{ result: string[] }>(
      `SELECT fn_worker_missing_fields($1::uuid) AS result`,
      [id],
    );
    return rows[0].result;
  }

  async function listRow(id: string, query = ''): Promise<Record<string, unknown> | undefined> {
    const res = await api.get(`/api/admin/workers?limit=100${query}`, authHeaders());
    expect(res.status).toBe(200);
    return (res.data.data as Array<Record<string, unknown>>).find((w) => w.id === id);
  }

  beforeAll(async () => {
    await waitForBackend(api);
    adminToken = await getMockToken(api, { uid: 'w131-admin-e2e', email: 'w131-admin@e2e.local', role: 'admin' });
    pool = new Pool({ connectionString: DATABASE_URL });

    unlocatedId = await seedWorker({ status: 'REGISTERED', tag: 'unlocated', area: 'unlocated', documents: true });
    noDocsId = await seedWorker({ status: 'INCOMPLETE_REGISTER', tag: 'nodocs', area: 'located', documents: false });
    disabledId = await seedWorker({ status: 'DISABLED', tag: 'disabled', area: 'unlocated', documents: false });
    docsIncompleteId = await seedWorker({ status: 'REGISTERED', tag: 'docs-incomplete', area: 'located', documents: false });
  }, 60000);

  afterAll(async () => {
    if (ids.length) {
      await pool.query(`DELETE FROM worker_service_areas WHERE worker_id = ANY($1::uuid[])`, [ids]);
      await pool.query(`DELETE FROM worker_availability WHERE worker_id = ANY($1::uuid[])`, [ids]);
      await pool.query(`DELETE FROM worker_documents WHERE worker_id = ANY($1::uuid[])`, [ids]);
      await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [ids]);
    }
    await pool.end();
  });

  // ── Detalhe ────────────────────────────────────────────────────────────

  it('(1) detalhe: REGISTERED com endereço sem ponto → missingFields não vazio', async () => {
    const res = await api.get(`/api/admin/workers/${unlocatedId}`, authHeaders());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.data.data.missingFields)).toBe(true);
    expect(res.data.data.missingFields.length).toBeGreaterThan(0);
  });

  it('(2) detalhe: incompleta sem documento → missingFields igual a fn_worker_missing_fields (token cru)', async () => {
    const expected = await rawMissing(noDocsId);
    expect(expected).toContain('worker_documents'); // controle da semente: a função enxerga a falta
    const res = await api.get(`/api/admin/workers/${noDocsId}`, authHeaders());
    expect(res.status).toBe(200);
    expect(res.data.data.missingFields).toEqual(expected);
  });

  describe('leitor só com worker:read (célula de contato/endereço ausente)', () => {
    let app: AppDeFamilia;
    const envBefore: Record<string, string | undefined> = {};
    const setEnv = (k: string, v: string) => {
      if (!(k in envBefore)) envBefore[k] = process.env[k];
      process.env[k] = v;
    };

    beforeAll(async () => {
      setEnv('USE_MOCK_AUTH', 'true');
      setEnv('PERMISSION_ENGINE_ENABLED', 'true');
      setEnv('PERMISSION_ENFORCED_ROUTES', 'admin.workers');
      setEnv('PERMISSION_CACHE_TTL_MS', '0');
      setEnv('DATABASE_URL', DATABASE_URL);

      await limparIamFixtures(pool, { uids: [LIMITED_UID], grupos: [LIMITED_GROUP] });
      await pool.query(`DELETE FROM users WHERE firebase_uid = $1`, [LIMITED_UID]);
      await pool.query(
        `INSERT INTO users (firebase_uid, email, role, status, is_active, tenant_id)
         VALUES ($1, 'w131-limited@e2e.local', 'admin', 'ACTIVE', true, $2)`,
        [LIMITED_UID, TENANT_E2E],
      );
      await grupoComCelulas(pool, { nome: LIMITED_GROUP, uid: LIMITED_UID, celulas: [['worker', 'read']] });

      const { createAdminWorkerRoutes } = await import('@modules/worker');
      const { AdminWorkersController } = await import(
        '@modules/worker/interfaces/controllers/AdminWorkersController'
      );
      app = await montarAppDeFamilia({
        enforcedRoutes: 'admin.workers',
        montarRotas: ({ app: express, auth, permissions }) => {
          express.use(
            '/api/admin',
            createAdminWorkerRoutes(
              {
                workers: new AdminWorkersController(),
                aux: {}, testFlag: {}, profile: {}, serviceArea: {}, tags: {}, timeline: {},
              } as never,
              auth,
              permissions,
            ),
          );
        },
      });
    }, 60000);

    afterAll(async () => {
      await app?.fechar();
      const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
      await DatabaseConnection.getInstance().close();
      await limparIamFixtures(pool, { uids: [LIMITED_UID], grupos: [LIMITED_GROUP] });
      await pool.query(`DELETE FROM users WHERE firebase_uid = $1`, [LIMITED_UID]);
      for (const [k, v] of Object.entries(envBefore)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });

    it('(3) detalhe só traz tokens do conjunto conhecido e nenhum valor de campo novo', async () => {
      const res = await fetch(`${app.url}/api/admin/workers/${unlocatedId}`, {
        headers: { Authorization: tokenMock(LIMITED_UID) },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { data: { missingFields?: unknown } };
      const missing = body.data.missingFields;
      expect(Array.isArray(missing)).toBe(true);
      expect((missing as string[]).length).toBeGreaterThan(0);
      for (const token of missing as string[]) expect(KNOWN_TOKENS).toContain(token);
      // a pendência é presença, não valor: o endereço semeado não pode vazar para quem não tem a célula
      expect(JSON.stringify(body)).not.toContain(ADDRESS_LINE);
    });
  });

  // ── Lista ──────────────────────────────────────────────────────────────

  it('(4) lista: linha da REGISTERED sem ponto tem missingFields não vazio', async () => {
    const row = await listRow(unlocatedId);
    expect(row).toBeDefined();
    expect(Array.isArray(row!.missingFields)).toBe(true);
    expect((row!.missingFields as string[]).length).toBeGreaterThan(0);
  });

  it('(5) lista: REGISTERED com documentos incompletos não diz documentsComplete=true', async () => {
    const row = await listRow(docsIncompleteId);
    expect(row).toBeDefined();
    expect(row!.documentsComplete).not.toBe(true);
  });

  // ── Controles (verdes) ─────────────────────────────────────────────────

  it('controle: export não tem coluna missingFields (K5 — só a página da lista calcula)', async () => {
    const ok = await api.get('/api/admin/workers/export?format=csv&columns=email,status', {
      ...authHeaders(),
      responseType: 'text',
    });
    expect(ok.status).toBe(200);
    expect(ok.data as string).not.toMatch(/missingFields/i);
    const unknownColumn = await api.get('/api/admin/workers/export?format=csv&columns=email,missingFields', authHeaders());
    expect(unknownColumn.status).toBe(400);
  });

  it('controle: linha DISABLED não tem missingFields calculado', async () => {
    const row = await listRow(disabledId, '&status=DISABLED');
    expect(row).toBeDefined(); // a linha existe na lista; a medição enxerga o DISABLED
    expect(row!.status).toBe('DISABLED');
    expect(row!.missingFields ?? null).toBeNull();
  });
});
