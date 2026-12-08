/**
 * Spec 017 — `patient_therapeutic_projects` (migration 416) e os 3 catálogos (415), no BANCO REAL.
 *
 * O que cada teste prova (lex 08/09, C2–C5, C18/C19; D299):
 *   1. o seed dos catálogos existe e é idempotente (re-rodar a 415 não duplica);
 *   2. `country` nasce do paciente por trigger; `(patient_id, major, minor)` é único;
 *   3. o serviço contratado tem de ser do MESMO paciente (trigger de posse);
 *   4. UPDATE em qualquer campo de conteúdo é RECUSADO — versão é imutável (lex C5);
 *   5. anular passa uma vez; desfazer/reescrever a anulação é recusado;
 *   6. DELETE direto é recusado; o CASCADE do paciente leva as versões (lex C4);
 *   7. RLS: role do app SEM identidade não vê nem escreve (policy follow_patient, molde 413);
 *   8. tetos: clinical_context > 4000 e lista vazia de objetivos são recusados pelo CHECK.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Pool } from 'pg';
import { montarAppDeFamilia, tokenMock, grupoComCelulas, limparIamFixtures, garantirCelula, TENANT_E2E, type AppDeFamilia } from './helpers/permissionFamilyHarness';
import { semearCatalogoCid, limparCatalogoPorPrefixo, type CatalogoCid } from './helpers/ptiCatalogoCidSeed';
import type { OmSignalsCipher } from '../../src/modules/case/infrastructure/TherapeuticProjectOmSignalsStore';

const DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';

describe('416 — projeto terapêutico versionado e imutável (banco real)', () => {
  let admin: Pool;
  const IDS = {
    patient: 'ee416000-0a00-0001-0001-000000000001',
    patientOutro: 'ee416000-0a00-0001-0002-000000000001',
  };
  let serviceId: string;
  let serviceOutroId: string;

  const snapshot = (label: string) => JSON.stringify([{ id: '11111111-1111-1111-1111-111111111111', label }]);
  const diag = JSON.stringify([{ uri: 'http://id.who.int/icd/entity/1', code: '8B11', title: 'Sintético' }]);

  async function insertVersion(p: Partial<Record<string, unknown>> = {}): Promise<{ id: string; country: string }> {
    const cols: Record<string, unknown> = {
      patient_id: IDS.patient,
      major: 1,
      minor: 0,
      contracted_service_id: serviceId,
      diagnoses: diag,
      clinical_context: 'contexto sintético e2e',
      general_objective: 'objetivo sintético e2e',
      specific_objectives: snapshot('obj'),
      activities: snapshot('act'),
      pathology_types: snapshot('pat'),
      start_date: '2026-09-01',
      end_date: '2026-12-31',
      created_by: 'e2e-416-uid',
      ...p,
    };
    const keys = Object.keys(cols);
    const res = await admin.query<{ id: string; country: string }>(
      `INSERT INTO patient_therapeutic_projects (${keys.join(', ')})
       VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id, country`,
      keys.map((k) => cols[k]),
    );
    return res.rows[0];
  }

  async function cleanup(): Promise<void> {
    await admin.query(`DELETE FROM patients WHERE id = ANY($1)`, [[IDS.patient, IDS.patientOutro]]);
  }

  beforeAll(async () => {
    admin = new Pool({ connectionString: DATABASE_URL });
    await cleanup();
    await admin.query(
      `INSERT INTO patients (id, clickup_task_id, first_name, last_name, country) VALUES
         ($1, 'e2e-416-a', 'Paciente', 'Sintético', 'AR'),
         ($2, 'e2e-416-b', 'Outro', 'Sintético', 'AR')`,
      [IDS.patient, IDS.patientOutro],
    );
    const s = await admin.query<{ id: string }>(
      `INSERT INTO patient_contracted_services (patient_id, service_code, created_by, updated_by)
       VALUES ($1, 'CAREGIVER', 'e2e-416-uid', 'e2e-416-uid') RETURNING id`,
      [IDS.patient],
    );
    serviceId = s.rows[0].id;
    const o = await admin.query<{ id: string }>(
      `INSERT INTO patient_contracted_services (patient_id, service_code, created_by, updated_by)
       VALUES ($1, 'CAREGIVER', 'e2e-416-uid', 'e2e-416-uid') RETURNING id`,
      [IDS.patientOutro],
    );
    serviceOutroId = o.rows[0].id;
  });

  afterAll(async () => {
    await cleanup();
    await admin.end();
  });

  afterEach(async () => {
    await admin.query(`DELETE FROM patients WHERE id = $1`, [IDS.patient]);
    await admin.query(
      `INSERT INTO patients (id, clickup_task_id, first_name, last_name, country) VALUES ($1, 'e2e-416-a', 'Paciente', 'Sintético', 'AR')`,
      [IDS.patient],
    );
    const s = await admin.query<{ id: string }>(
      `INSERT INTO patient_contracted_services (patient_id, service_code, created_by, updated_by)
       VALUES ($1, 'CAREGIVER', 'e2e-416-uid', 'e2e-416-uid') RETURNING id`,
      [IDS.patient],
    );
    serviceId = s.rows[0].id;
  });

  it('1. seed 415 (8 objetivos, 13 atividades) INATIVO desde a 586 (091); `pathology_types` DEPRECADA pela 418 (8 linhas, 0 ativas) — e sem "ICHOM"', async () => {
    const counts = await admin.query<{ t: string; n: number }>(
      `SELECT 'obj_415' AS t, count(*)::int AS n FROM therapeutic_specific_objectives WHERE created_by = 'seed:415'
       UNION ALL SELECT 'obj_415_ativos', count(*)::int FROM therapeutic_specific_objectives WHERE created_by = 'seed:415' AND active
       UNION ALL SELECT 'act_415', count(*)::int FROM therapeutic_activities WHERE created_by = 'seed:415'
       UNION ALL SELECT 'act_415_ativas', count(*)::int FROM therapeutic_activities WHERE created_by = 'seed:415' AND active
       UNION ALL SELECT 'pat_total', count(*)::int FROM pathology_types
       UNION ALL SELECT 'pat_ativas', count(*)::int FROM pathology_types WHERE active`,
    );
    // 091 (DF-1): o seed da 415 fica (versões antigas o citam), todo INATIVO — o catálogo vivo é o por CID (587). O total
    // não-zero é o controle de medição: "0 ativos" só vale porque a consulta acharia as 8 e as 13 se estivessem ativas.
    // Tipo de patologia deriva do CID-11 (D163/D164): as 8 opções da 415 ficam (regra aditiva; DROP na fila), todas inativas.
    expect(Object.fromEntries(counts.rows.map((r) => [r.t, r.n]))).toEqual({
      obj_415: 8, obj_415_ativos: 0, act_415: 13, act_415_ativas: 0, pat_total: 8, pat_ativas: 0,
    });
    const comentario = await admin.query<{ c: string }>(`SELECT obj_description('pathology_types'::regclass, 'pg_class') AS c`);
    expect(comentario.rows[0].c).toMatch(/^DEPRECADA \(418/);
    const ichom = await admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pathology_types WHERE label ILIKE '%ichom%'`,
    );
    expect(ichom.rows[0].n).toBe(0);
    // Idempotência do catálogo vivo: repetir (rótulo, objetivo) de uma atividade ativa cai no índice único parcial.
    await expect(
      admin.query(`INSERT INTO therapeutic_activities (label, description, objective_id, created_by, updated_by)
         SELECT label, description, objective_id, 'e2e-416-dup', 'e2e-416-dup' FROM therapeutic_activities WHERE active AND objective_id IS NOT NULL LIMIT 1`),
    ).rejects.toThrow(/uq_therapeutic_activities_.*label_ativo/);
  });

  it('2. country vem do paciente por trigger; (patient, major, minor) é único', async () => {
    const v = await insertVersion();
    expect(v.country).toBe('AR');
    await expect(insertVersion()).rejects.toThrow(/ptp_version_unica/);
    await expect(insertVersion({ minor: 1 })).resolves.toBeTruthy();
  });

  it('3. serviço contratado de OUTRO paciente é recusado no INSERT', async () => {
    await expect(insertVersion({ contracted_service_id: serviceOutroId })).rejects.toThrow(/ptp_service_de_outro_paciente/);
  });

  it('4. 🔒 UPDATE em conteúdo é recusado — a versão é imutável (lex C5)', async () => {
    const v = await insertVersion();
    for (const set of [
      `clinical_context = 'outro'`,
      `general_objective = 'outro'`,
      `end_date = '2027-01-01'`,
      `diagnoses = '[]'::jsonb`,
      `minor = 9`,
      `modality = 'ONLINE'`, // 417: a modalidade entrou na lista do trigger (D301.3a)
      `contracted_service_code = 'AT'`, // 417: o tipo do serviço é congelado na versão (gate 08/09)
    ]) {
      await expect(admin.query(`UPDATE patient_therapeutic_projects SET ${set} WHERE id = $1`, [v.id]))
        .rejects.toThrow(/ptp_imutavel/);
    }
  });

  it('5. anular passa UMA vez; desfazer ou reescrever a anulação é recusado', async () => {
    const v = await insertVersion();
    await admin.query(
      `UPDATE patient_therapeutic_projects SET annulled_at = NOW(), annulled_by = 'e2e-416-uid', annul_reason = 'erro de digitação' WHERE id = $1`,
      [v.id],
    );
    const row = await admin.query<{ annulled_by: string }>(`SELECT annulled_by FROM patient_therapeutic_projects WHERE id = $1`, [v.id]);
    expect(row.rows[0].annulled_by).toBe('e2e-416-uid');
    await expect(admin.query(`UPDATE patient_therapeutic_projects SET annulled_at = NULL, annulled_by = NULL, annul_reason = NULL WHERE id = $1`, [v.id]))
      .rejects.toThrow(/anulação não se desfaz/);
    await expect(admin.query(`UPDATE patient_therapeutic_projects SET annul_reason = 'outro motivo' WHERE id = $1`, [v.id]))
      .rejects.toThrow(/anulação não se desfaz/);
    // Anulação pela metade (sem annulled_by) é recusada pelo CHECK.
    const v2 = await insertVersion({ minor: 1 });
    await expect(admin.query(`UPDATE patient_therapeutic_projects SET annulled_at = NOW() WHERE id = $1`, [v2.id]))
      .rejects.toThrow(/ptp_anulacao_coerente/);
  });

  it('6. DELETE direto é recusado; o CASCADE do paciente leva as versões (lex C4)', async () => {
    const v = await insertVersion();
    await expect(admin.query(`DELETE FROM patient_therapeutic_projects WHERE id = $1`, [v.id])).rejects.toThrow(/ptp_imutavel/);
    await admin.query(`DELETE FROM patients WHERE id = $1`, [IDS.patient]);
    const left = await admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM patient_therapeutic_projects WHERE id = $1`, [v.id]);
    expect(left.rows[0].n).toBe(0);
  });

  it('7. 🔒 RLS: role do app sem identidade na sessão não lê nem escreve (policy follow_patient)', async () => {
    const ROLE = 'e2e_app_416';
    await admin.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${ROLE}') THEN
        CREATE ROLE ${ROLE} NOINHERIT; END IF; END $$;`);
    await admin.query(`GRANT app_runtime TO ${ROLE}`);
    await admin.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}`);
    await admin.query(`GRANT SELECT, INSERT ON patient_therapeutic_projects TO ${ROLE}`);
    await admin.query(`GRANT SELECT ON patients, patient_contracted_services TO ${ROLE}`);
    const v = await insertVersion();
    const client = await admin.connect();
    try {
      await client.query(`SET ROLE ${ROLE}`);
      // Sem identidade: a policy de patients recusa em voz alta (411) → a satélite não decide.
      await expect(client.query(`SELECT id FROM patient_therapeutic_projects WHERE id = $1`, [v.id]))
        .rejects.toThrow(/rls_session_without_identity|permission denied/);
      await client.query(`RESET ROLE`);
      // Com o país da sessão: a linha aparece.
      await client.query(`SET ROLE ${ROLE}`);
      await client.query(`SELECT set_config('app.user_country', 'AR', false)`);
      const seen = await client.query(`SELECT id FROM patient_therapeutic_projects WHERE id = $1`, [v.id]);
      expect(seen.rowCount).toBe(1);
    } finally {
      await client.query(`RESET ROLE`).catch(() => undefined);
      client.release(true);
      await admin.query(`REVOKE ALL ON patient_therapeutic_projects, patients, patient_contracted_services FROM ${ROLE}`).catch(() => undefined);
      await admin.query(`REVOKE USAGE ON SCHEMA public FROM ${ROLE}`).catch(() => undefined);
      await admin.query(`DROP ROLE IF EXISTS ${ROLE}`);
    }
  });

  it('8. tetos: clinical_context > 4000 e lista plana vazia de objetivos (sem `diagnosis_plans`) é recusada pelo CHECK `ptp_formato_objetivos` (lex C6, 091)', async () => {
    await expect(insertVersion({ clinical_context: 'x'.repeat(4001) })).rejects.toThrow(/ptp_clinical_context_len/);
    await expect(insertVersion({ specific_objectives: '[]' })).rejects.toThrow(/ptp_formato_objetivos/);
    await expect(insertVersion({ end_date: '2026-08-31' })).rejects.toThrow(/ptp_prazo_coerente/);
    // 417 (D301.3a): modalidade fechada no CHECK; NULL aceito (versão anterior à 417).
    await expect(insertVersion({ modality: 'presencial' })).rejects.toThrow(/ptp_modality_check/);
    const semModalidade = await insertVersion({ major: 7, modality: null });
    expect(semModalidade.id).toBeTruthy();
    const comModalidade = await insertVersion({ major: 8, modality: 'HYBRID' });
    const linha = (await admin.query(`SELECT modality, contracted_service_code FROM patient_therapeutic_projects WHERE id = $1`, [comModalidade.id])).rows[0];
    expect(linha.modality).toBe('HYBRID');
    expect(linha.contracted_service_code).toBe('CAREGIVER'); // preenchido pelo trigger a partir do serviço
    // Trocar o tipo do serviço DEPOIS não muda a versão (imutável; a próxima versão congela o novo tipo).
    await admin.query(`UPDATE patient_contracted_services SET service_code = 'AT' WHERE id = $1`, [serviceId]);
    expect((await admin.query(`SELECT contracted_service_code FROM patient_therapeutic_projects WHERE id = $1`, [comModalidade.id])).rows[0].contracted_service_code).toBe('CAREGIVER');
    const depois = await insertVersion({ major: 9 });
    expect((await admin.query(`SELECT contracted_service_code FROM patient_therapeutic_projects WHERE id = $1`, [depois.id])).rows[0].contracted_service_code).toBe('AT');
    await admin.query(`UPDATE patient_contracted_services SET service_code = 'CAREGIVER' WHERE id = $1`, [serviceId]);
  });

  describe('496 — segmento Ana Care congelado na versão (spec 030, lex C1)', () => {
    const SEGMENTO = JSON.stringify({ id: '22222222-2222-4222-8222-222222222222', label: 'Segmento sintético e2e' });

    it('030 — UPDATE da coluna `segment` é recusado pelo trigger de imutabilidade (ptp_imutavel, 55000)', async () => {
      const v = await insertVersion({ segment: SEGMENTO });
      await expect(admin.query(`UPDATE patient_therapeutic_projects SET segment = '{"id":"x","label":"outro"}'::jsonb WHERE id = $1`, [v.id]))
        .rejects.toMatchObject({ code: '55000', message: expect.stringMatching(/ptp_imutavel/) });
      await expect(admin.query(`UPDATE patient_therapeutic_projects SET segment = NULL WHERE id = $1`, [v.id]))
        .rejects.toThrow(/ptp_imutavel/);
      // versão ANTERIOR à 496 (segment NULL) também não ganha segmento depois: não se retroalimenta
      const antiga = await insertVersion({ minor: 1 });
      await expect(admin.query(`UPDATE patient_therapeutic_projects SET segment = $2::jsonb WHERE id = $1`, [antiga.id, SEGMENTO]))
        .rejects.toThrow(/ptp_imutavel/);
    });

    it('030 — o UPDATE de `annulled_*` segue passando numa linha COM segmento (a recriação da função não quebrou a anulação)', async () => {
      const v = await insertVersion({ segment: SEGMENTO });
      await admin.query(
        `UPDATE patient_therapeutic_projects SET annulled_at = NOW(), annulled_by = 'e2e-416-uid', annul_reason = 'erro de digitação' WHERE id = $1`,
        [v.id],
      );
      const row = await admin.query(`SELECT annulled_by, segment FROM patient_therapeutic_projects WHERE id = $1`, [v.id]);
      expect(row.rows[0].annulled_by).toBe('e2e-416-uid');
      expect(row.rows[0].segment).toEqual(JSON.parse(SEGMENTO));
    });

    it('030 — `segment` que não é objeto `{id,label}` (array vazio, objeto sem label) é recusado pelo CHECK `ptp_segment_check`', async () => {
      await expect(insertVersion({ segment: '[]' })).rejects.toThrow(/ptp_segment_check/);
      await expect(insertVersion({ segment: '{"id":"x"}' })).rejects.toThrow(/ptp_segment_check/);
      const ok = await insertVersion({ major: 5, segment: SEGMENTO });
      expect(ok.id).toBeTruthy();
    });

    it('030 — a coluna `segment` é JSONB e `is_nullable = YES` (NULL = versão anterior à 496)', async () => {
      const col = await admin.query<{ is_nullable: string; data_type: string }>(
        `SELECT is_nullable, data_type FROM information_schema.columns
          WHERE table_name = 'patient_therapeutic_projects' AND column_name = 'segment'`,
      );
      expect(col.rows).toEqual([{ is_nullable: 'YES', data_type: 'jsonb' }]);
    });
  });
});

/**
 * F4A (change reporte-diario-pendente-om-cifra, D842) — a LISTA DE SINAIS da OM no corpo do PTI, pela borda HTTP: Express real com a cadeia de
 * produção (auth mock → ABAC ligado → rota), controller e repositório REAIS, Postgres real. O KMS é um ESPIÃO injetado
 * (`buildAdminTherapeuticProjectsController(espiao)`): devolve `CIFRADO-ESPIA:<n>` e decifra pela tabela interna, para provar que a coluna guarda só
 * ciphertext e que o GET devolve o texto. Catálogo REAL (587/589) numa categoria real (6A23): 1 objetivo OM + 1 atividade OM + 1 objetivo/atividade de botões (SN).
 * Rótulos 100% sintéticos ("Señal sintética QA n"); o espião de log é `SINAL-ESPIA-4A` (T136).
 */
describe('F4A — lista de sinais da OM no PTI (HTTP real, banco real, engine ligado, KMS espião) @integration', () => {
  let pool: Pool;
  let app: AppDeFamilia;
  const PATIENT = 'ee4a0000-0a00-0001-0001-000000000001';
  const PREFIXO = 'E2E F4A cid ';
  const U = { completa: 'f4a-completa', semCreate: 'f4a-sem-clinica-create', semUpdate: 'f4a-sem-clinica-update', semRead: 'f4a-sem-clinica-read' };
  const GRUPOS = { completa: 'F4A Completa', semCreate: 'F4A Sem clínica create', semUpdate: 'F4A Sem clínica update', semRead: 'F4A Sem clínica read' };
  const PROJETO: Array<[string, string]> = [['patient', 'read'], ['patient_therapeutic_project', 'read'], ['patient_therapeutic_project', 'create'], ['patient_therapeutic_project', 'update']];
  let serviceId: string;
  let cat: CatalogoCid;
  let omUri: string;
  const item: { omObj: string; omAct: string; snObj: string; snAct: string; omForaDoPlano: string } = {} as never;

  class KmsEspiao implements OmSignalsCipher {
    encrypts = 0;
    decrypts = 0;
    falhar = false;
    private readonly tabela = new Map<string, string>();
    async encrypt(texto: string): Promise<string | null> {
      this.encrypts += 1;
      if (this.falhar) throw new Error('KMS fora');
      const cifrado = `CIFRADO-ESPIA:${this.tabela.size}`;
      this.tabela.set(cifrado, texto);
      return cifrado;
    }
    async decrypt(cifrado: string): Promise<string> {
      this.decrypts += 1;
      return this.tabela.get(cifrado) ?? '';
    }
  }
  const kms = new KmsEspiao();
  const envAnterior: Record<string, string | undefined> = {};
  const setEnv = (k: string, v: string): void => { envAnterior[k] = process.env[k]; process.env[k] = v; };

  async function chamar(metodo: string, caminho: string, uid: string, body?: unknown): Promise<{ status: number; body: any; texto: string }> {
    const res = await fetch(`${app.url}${caminho}`, {
      method: metodo,
      headers: { Authorization: tokenMock(uid), 'Content-Type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const texto = await res.text();
    let json: any = {};
    try { json = JSON.parse(texto); } catch { /* corpo vazio */ }
    return { status: res.status, body: json, texto };
  }
  const BASE = () => `/api/admin/patients/${PATIENT}/therapeutic-projects`;
  const um = async (sql: string, params: unknown[] = []): Promise<any> => (await pool.query(sql, params)).rows[0];
  const versoes = async (): Promise<number> => Number((await um(`SELECT count(*) AS n FROM patient_therapeutic_projects WHERE patient_id = $1`, [PATIENT])).n);
  const vigente = async (): Promise<string> => (await um(`SELECT id FROM patient_therapeutic_projects WHERE patient_id = $1 ORDER BY created_at DESC LIMIT 1`, [PATIENT])).id;
  const linhasDaLista = async (versionId: string) =>
    (await pool.query(`SELECT id, objective_id, activity_id, position, label_encrypted FROM therapeutic_project_om_options WHERE pti_version_id = $1 ORDER BY objective_id NULLS LAST, activity_id NULLS LAST, position`, [versionId])).rows;

  /** Corpo POR DIAGNÓSTICO com o plano real da 6A23 (objetivo/atividade OM + objetivo/atividade de botões). */
  const corpo = (over: Record<string, unknown> = {}) => ({
    contractedServiceId: serviceId,
    modality: 'IN_PERSON',
    diagnoses: [{ uri: omUri, code: '6A23', title: 'Diagnóstico sintético e2e' }],
    clinicalContext: 'Síntesis sintética e2e — texto de teste sin dato real.',
    generalObjective: 'Objetivo general sintético e2e.',
    diagnosisPlans: [{ diagnosisUri: omUri, specificObjectiveIds: [item.omObj, item.snObj], activityIds: [item.omAct, item.snAct] }],
    startDate: '2026-09-01',
    endDate: '2026-12-31',
    contactStatus: {},
    ...over,
  });
  const sinais = (...labels: string[]) => ({ itemKind: 'objective', itemId: item.omObj, labels });
  const novo = (version: Record<string, unknown>, uid = U.completa) => chamar('POST', BASE(), uid, { mode: 'new', version });
  const edita = async (version: Record<string, unknown>, uid = U.completa) => chamar('POST', BASE(), uid, { mode: 'edit', fromVersionId: await vigente(), version });

  async function limpar(): Promise<void> {
    await pool.query(`DELETE FROM resource_access_log WHERE operator_uid = ANY($1)`, [Object.values(U)]);
    await limparIamFixtures(pool, { uids: Object.values(U), grupos: Object.values(GRUPOS) });
    await pool.query(`DELETE FROM patients WHERE id = $1`, [PATIENT]);
    await limparCatalogoPorPrefixo(pool, PREFIXO);
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await limpar();
    await pool.query(
      `INSERT INTO users (firebase_uid, email, display_name, role, status, is_active, tenant_id) VALUES
         ($1, 'f4a-completa@e2e.local', 'Completa F4A', 'admin', 'ACTIVE', true, $5),
         ($2, 'f4a-sem-create@e2e.local', 'Sem create F4A', 'admin', 'ACTIVE', true, $5),
         ($3, 'f4a-sem-update@e2e.local', 'Sem update F4A', 'admin', 'ACTIVE', true, $5),
         ($4, 'f4a-sem-read@e2e.local', 'Sem read F4A', 'admin', 'ACTIVE', true, $5)`,
      [U.completa, U.semCreate, U.semUpdate, U.semRead, TENANT_E2E],
    );
    for (const [resource, action] of [...PROJETO, ['patient_clinical', 'read'], ['patient_clinical', 'create'], ['patient_clinical', 'update']] as Array<[string, string]>) {
      await garantirCelula(pool, { resource, action, category: 'Pacientes' });
    }
    // Quem pode escrever tudo; quem tem o PROJETO mas falta UMA célula clínica (a prova da T138); quem escreve mas não lê o clínico.
    await grupoComCelulas(pool, { nome: GRUPOS.completa, uid: U.completa, celulas: [...PROJETO, ['patient_clinical', 'read'], ['patient_clinical', 'create'], ['patient_clinical', 'update']] });
    await grupoComCelulas(pool, { nome: GRUPOS.semCreate, uid: U.semCreate, celulas: [...PROJETO, ['patient_clinical', 'read'], ['patient_clinical', 'update']] });
    await grupoComCelulas(pool, { nome: GRUPOS.semUpdate, uid: U.semUpdate, celulas: [...PROJETO, ['patient_clinical', 'read'], ['patient_clinical', 'create']] });
    await grupoComCelulas(pool, { nome: GRUPOS.semRead, uid: U.semRead, celulas: [...PROJETO, ['patient_clinical', 'create'], ['patient_clinical', 'update']] });

    await pool.query(`INSERT INTO patients (id, clickup_task_id, first_name, last_name, country, is_test) VALUES ($1, 'e2e-f4a-a', 'Paciente', 'Sintético', 'AR', true)`, [PATIENT]);
    serviceId = (await um(`INSERT INTO patient_contracted_services (patient_id, service_code, created_by, updated_by) VALUES ($1, 'AT', 'e2e', 'e2e') RETURNING id`, [PATIENT])).id;

    // Terminologia sintética (release corrente do teste) + 1 stem com o código REAL 6A23: a cascata lê o catálogo carregado pelas migrations.
    cat = await semearCatalogoCid(pool, { tag: 'F4A', sufixo: '4A', prefixo: PREFIXO });
    omUri = 'test://f4a/om';
    await pool.query(
      `INSERT INTO terminology.icd_entities (icd_uri, release, code, title_es, title_en, chapter, parent_uri, kind, is_leaf)
       VALUES ($1, $2, '6A23', 'Categoria real con item OM', NULL, '06', NULL, 'stem', true) ON CONFLICT (icd_uri, release) DO NOTHING`,
      [omUri, cat.release],
    );
    const objetivoDe = async (escala: string): Promise<string> => (await um(
      `SELECT o.id FROM therapeutic_objective_icd_categories l JOIN therapeutic_specific_objectives o ON o.id = l.objective_id
        WHERE l.category_code = '6A23' AND o.service_code = 'AT' AND o.active AND o.daily_scale_code = $1 ORDER BY o.id LIMIT 1`, [escala],
    )).id;
    const atividadeDe = async (escala: string, objetivo: string): Promise<string> => (await um(
      `SELECT a.id FROM therapeutic_activity_icd_categories l JOIN therapeutic_activities a ON a.id = l.activity_id
        WHERE l.category_code = '6A23' AND a.objective_id = $2 AND a.active AND a.daily_scale_code = $1 ORDER BY a.id LIMIT 1`, [escala, objetivo],
    )).id;
    item.omObj = await objetivoDe('OM');
    item.omAct = await atividadeDe('OM', item.omObj);
    item.snObj = await objetivoDe('SN');
    item.snAct = await atividadeDe('SN', item.snObj);
    // objetivo OM de OUTRA categoria (existe e é OM, mas NÃO está no plano gravado)
    item.omForaDoPlano = (await um(`SELECT id FROM therapeutic_specific_objectives WHERE active AND service_code = 'AT' AND daily_scale_code = 'OM' AND id <> $1 ORDER BY id LIMIT 1`, [item.omObj])).id;

    setEnv('USE_MOCK_AUTH', 'true');
    setEnv('PERMISSION_ENGINE_ENABLED', 'true');
    setEnv('PERMISSION_ENFORCED_ROUTES', 'admin.patients');
    setEnv('PERMISSION_CACHE_TTL_MS', '0');
    setEnv('DATABASE_URL', DATABASE_URL);
    const caseModule = await import('@modules/case');
    app = await montarAppDeFamilia({
      enforcedRoutes: 'admin.patients',
      montarRotas: ({ app: express, auth, permissions }) =>
        express.use('/api/admin', caseModule.createAdminTherapeuticProjectsRoutes(caseModule.buildAdminTherapeuticProjectsController(kms), auth, permissions)),
    });
  }, 30000);

  afterAll(async () => {
    await app?.fechar();
    const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
    await DatabaseConnection.getInstance().close();
    await limpar();
    await cat?.limpar();
    await cat?.restaurar();
    await pool.end();
    for (const [k, v] of Object.entries(envAnterior)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
  beforeEach(() => { kms.falhar = false; });

  const origem: { id?: string; linhas?: any[] } = {};

  it('controle de não-vacuidade: os itens do plano real existem (OM e botões), o objetivo OM de fora existe e o KMS espião responde', async () => {
    for (const id of Object.values(item)) expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(Object.values(item)).size).toBe(5);
    expect(await kms.encrypt('x')).toMatch(/^CIFRADO-ESPIA/);
    kms.encrypts = 0;
  });

  it('(1) new com omSignals de item OM do plano → 201; a coluna guarda só ciphertext (≠ texto); posições 1..N na ordem escrita', async () => {
    const r = await novo(corpo({ omSignals: [sinais('Señal sintética QA 1', 'Señal sintética QA 2')] }));
    expect(r.status).toBe(201);
    expect(kms.encrypts).toBe(2);
    const linhas = await linhasDaLista(r.body.data.id);
    expect(linhas.map((l) => [l.position, l.objective_id, l.activity_id])).toEqual([[1, item.omObj, null], [2, item.omObj, null]]);
    for (const l of linhas) {
      expect(l.label_encrypted).toMatch(/^CIFRADO-ESPIA:/);
      expect(l.label_encrypted).not.toMatch(/Señal/);
    }
    // a resposta do POST (com a célula clínica) já traz a lista LIDA do banco e decifrada (T136) — igual ao que foi escrito
    expect(r.body.data.omSignals).toEqual([{ itemKind: 'objective', itemId: item.omObj, labels: ['Señal sintética QA 1', 'Señal sintética QA 2'] }]);
    origem.id = r.body.data.id;
    origem.linhas = linhas;
  });

  it('(2) edit SEM omSignals → a minor nova traz a MESMA lista (ids novos, ciphertext copiado) e 0 chamadas ao encrypt', async () => {
    const antes = kms.encrypts;
    const r = await edita(corpo({ modality: 'ONLINE' }));
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ version: 'V.1.1', editedFromVersionId: origem.id });
    expect(kms.encrypts).toBe(antes);
    const copia = await linhasDaLista(r.body.data.id);
    expect(copia.map((l) => [l.position, l.objective_id, l.label_encrypted])).toEqual(origem.linhas!.map((l) => [l.position, l.objective_id, l.label_encrypted]));
    expect(copia.every((l) => !origem.linhas!.some((o) => o.id === l.id))).toBe(true); // ids novos
  });

  it('(3) edit COM omSignals → lista nova na minor; a da origem fica intacta', async () => {
    const origemId = await vigente();
    const antesOrigem = await linhasDaLista(origemId);
    const r = await edita(corpo({ omSignals: [sinais('Señal sintética QA 3')] }));
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ version: 'V.1.2', editedFromVersionId: origemId });
    const nova = await linhasDaLista(r.body.data.id);
    expect(nova).toHaveLength(1);
    expect(nova[0].label_encrypted).not.toBe(antesOrigem[0].label_encrypted);
    expect(await linhasDaLista(origemId)).toEqual(antesOrigem);
  });

  it('(4) omSignals com labels [] num item = esse item fica sem lista; o outro item do corpo grava a dele', async () => {
    const r = await edita(corpo({ omSignals: [sinais(), { itemKind: 'activity', itemId: item.omAct, labels: ['Señal sintética QA 4'] }] }));
    expect(r.status).toBe(201);
    const linhas = await linhasDaLista(r.body.data.id);
    expect(linhas.map((l) => [l.objective_id, l.activity_id, l.position])).toEqual([[null, item.omAct, 1]]);
    // omSignals: [] (conjunto vazio, presente) apaga a lista inteira da nova minor — diferente de ausente (que herda, caso 2)
    const vazio = await edita(corpo({ omSignals: [] }));
    expect(vazio.status).toBe(201);
    expect(await linhasDaLista(vazio.body.data.id)).toEqual([]);
  });

  describe('(5) recusas: 422/400 nomeados, nada gravado, sem eco do rótulo', () => {
    const recusa = async (omSignals: unknown, status: number, code?: string) => {
      const antes = await versoes();
      const encryptsAntes = kms.encrypts;
      const r = await novo(corpo({ omSignals }));
      expect(r.status).toBe(status);
      if (code) expect(r.body.code).toBe(code);
      expect(await versoes()).toBe(antes); // nenhuma versão criada
      expect(r.texto).not.toMatch(/Señal sintética QA|SINAL-ESPIA/);
      return { r, encryptsGastos: kms.encrypts - encryptsAntes };
    };
    it('item que NÃO é OM (objetivo de botões do plano) → 422 om_signals_item_invalid', async () => {
      const { r } = await recusa([{ itemKind: 'objective', itemId: item.snObj, labels: ['Señal sintética QA 1'] }], 422, 'om_signals_item_invalid');
      expect(r.body.details).toEqual({ itemKind: 'objective', itemId: item.snObj });
    });
    it('item OM que NÃO está no plano gravado → 422 om_signals_item_invalid', async () => {
      await recusa([{ itemKind: 'objective', itemId: item.omForaDoPlano, labels: ['Señal sintética QA 1'] }], 422, 'om_signals_item_invalid');
    });
    it('mais de 20 sinais, sinal vazio, sinal de 201 caracteres e repetido (sem caixa/acento) → 422 om_signals_invalid, sem gastar KMS', async () => {
      const vinteUm = Array.from({ length: 21 }, (_, i) => `Señal sintética QA ${i + 1}`);
      for (const labels of [vinteUm, ['Señal sintética QA 1', '   '], ['a'.repeat(201)], ['Señal sintética QA', 'SENAL SINTETICA QA']]) {
        const { r, encryptsGastos } = await recusa([sinais(...labels)], 422, 'om_signals_invalid');
        expect(r.body.details).toMatchObject({ itemIndex: 0 });
        expect(encryptsGastos).toBe(0);
      }
    });
    it('controle positivo das recusas: 20 sinais é aceito (o limite é 21)', async () => {
      const vinte = Array.from({ length: 20 }, (_, i) => `Señal sintética QA ${i + 1}`);
      const r = await novo(corpo({ omSignals: [sinais(...vinte)] }));
      expect(r.status).toBe(201);
      expect(await linhasDaLista(r.body.data.id)).toHaveLength(20);
    });
    it('corpo desconhecido (chave extra no item e no corpo) → 400 (.strict())', async () => {
      await recusa([{ ...sinais('Señal sintética QA 1'), extra: 1 }], 400);
      const antes = await versoes();
      expect((await novo(corpo({ omSignalz: [sinais('Señal sintética QA 1')] }))).status).toBe(400);
      expect(await versoes()).toBe(antes);
    });
  });

  it('(6) KMS lançando ao cifrar → 503 retentável (UPSTREAM_UNAVAILABLE) e 0 versão criada', async () => {
    const antes = await versoes();
    kms.falhar = true;
    const r = await novo(corpo({ omSignals: [sinais('Señal sintética QA 1')] }));
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('UPSTREAM_UNAVAILABLE');
    expect(await versoes()).toBe(antes);
    expect(r.texto).not.toMatch(/Señal sintética QA/);
  });
  describe('(T136) leitura decifrada só com patient_clinical:read', () => {
    let versaoComLista: string;
    let versaoSemLista: string;
    beforeAll(async () => {
      kms.falhar = false; // o `beforeEach` externo só roda DEPOIS deste `beforeAll`; o teste (6) deixa o espião falhando
      const comLista = await novo(corpo({ omSignals: [sinais('Señal sintética QA 7', 'Señal sintética QA 8'), { itemKind: 'activity', itemId: item.omAct, labels: ['Señal sintética QA 9'] }] }));
      expect(comLista.status).toBe(201);
      versaoComLista = comLista.body.data.id;
      const semLista = await novo(corpo());
      expect(semLista.status).toBe(201);
      versaoSemLista = semLista.body.data.id;
    });

    it('GET da versão COM a célula devolve os rótulos como foram escritos (relê o que gravou); versão sem lista → [] (apurei), nunca null', async () => {
      const r = await chamar('GET', `${BASE()}/${versaoComLista}`, U.completa);
      expect(r.status).toBe(200);
      expect(r.body.data.omSignals).toEqual([
        { itemKind: 'objective', itemId: item.omObj, labels: ['Señal sintética QA 7', 'Señal sintética QA 8'] },
        { itemKind: 'activity', itemId: item.omAct, labels: ['Señal sintética QA 9'] },
      ]);
      expect(r.body.data.redacted?.clinical).toBeUndefined(); // (o marcador de `services` pode existir: o grupo não tem patient_services:read)
      const vazia = await chamar('GET', `${BASE()}/${versaoSemLista}`, U.completa);
      expect(vazia.body.data.omSignals).toEqual([]);
    });

    it('a LISTA de versões com a célula traz a lista de cada versão (o painel pré-preenche a edição por ela)', async () => {
      const r = await chamar('GET', BASE(), U.completa);
      expect(r.status).toBe(200);
      const porId = new Map<string, any>(r.body.data.versions.map((v: any) => [v.id, v]));
      expect(porId.get(versaoComLista).omSignals).toHaveLength(2);
      expect(porId.get(versaoSemLista).omSignals).toEqual([]);
    });

    it('SEM patient_clinical:read: omSignals null + redacted.clinical, 0 chamadas ao decrypt e a leitura da lista NEM RODA (query não selecionada)', async () => {
      const { TherapeuticProjectRepository } = await import('../../src/modules/case/infrastructure/TherapeuticProjectRepository');
      const leitura = jest.spyOn(TherapeuticProjectRepository.prototype, 'omSignalsOf');
      try {
        const decryptsAntes = kms.decrypts;
        const get = await chamar('GET', `${BASE()}/${versaoComLista}`, U.semRead);
        expect(get.status).toBe(200);
        expect(get.body.data.omSignals).toBeNull();
        expect(get.body.data.redacted).toMatchObject({ clinical: true });
        const lista = await chamar('GET', BASE(), U.semRead);
        expect(lista.status).toBe(200);
        expect(lista.body.data.versions.every((v: any) => v.omSignals === null && v.redacted?.clinical === true)).toBe(true);
        expect(get.texto + lista.texto).not.toMatch(/Señal sintética QA/);
        expect(kms.decrypts).toBe(decryptsAntes);
        expect(leitura).not.toHaveBeenCalled();
        // controle positivo do instrumento: COM a célula a mesma leitura é chamada e o decrypt do espião conta
        await chamar('GET', `${BASE()}/${versaoComLista}`, U.completa);
        expect(leitura).toHaveBeenCalledTimes(1);
        expect(kms.decrypts).toBe(decryptsAntes + 3);
      } finally {
        leitura.mockRestore();
      }
    });
  });
  describe('(T138) células de escrita e leitura — SEM célula nova: 403 nomeado, 0 linha gravada, KMS intocado', () => {
    const linhasTotais = async (): Promise<number> =>
      Number((await um(`SELECT count(*) AS n FROM therapeutic_project_om_options o JOIN patient_therapeutic_projects v ON v.id = o.pti_version_id WHERE v.patient_id = $1`, [PATIENT])).n);

    it('new com omSignals por quem tem patient_therapeutic_project:create mas NÃO patient_clinical:create → 403 nomeando patient_clinical:create; nada gravado', async () => {
      const [v0, l0, e0] = [await versoes(), await linhasTotais(), kms.encrypts];
      const r = await novo(corpo({ omSignals: [sinais('Señal sintética QA 1')] }), U.semCreate);
      expect(r.status).toBe(403);
      expect(r.body.details).toEqual({ cell: 'patient_clinical:create' });
      expect([await versoes(), await linhasTotais(), kms.encrypts]).toEqual([v0, l0, e0]);
      // controle positivo: o MESMO corpo com a célula (U.completa) é aceito — a recusa acima é pela célula, não pelo corpo
      expect((await novo(corpo({ omSignals: [sinais('Señal sintética QA 1')] }))).status).toBe(201);
      expect(await linhasTotais()).toBe(l0 + 1);
    });

    it('edit com omSignals por quem NÃO tem patient_clinical:update → 403 nomeando patient_clinical:update; nada gravado', async () => {
      const [v0, l0, e0] = [await versoes(), await linhasTotais(), kms.encrypts];
      const r = await edita(corpo({ omSignals: [sinais('Señal sintética QA 2')] }), U.semUpdate);
      expect(r.status).toBe(403);
      expect(r.body.details).toEqual({ cell: 'patient_clinical:update' });
      expect([await versoes(), await linhasTotais(), kms.encrypts]).toEqual([v0, l0, e0]);
      expect((await edita(corpo({ omSignals: [sinais('Señal sintética QA 2')] }))).status).toBe(201); // controle positivo (quem tem update)
    });

    it('GET sem patient_clinical:read → omSignals null + redacted.clinical = true e 0 chamadas ao KMS (o espião não conta nenhum decrypt)', async () => {
      const id = await vigente();
      const d0 = kms.decrypts;
      const r = await chamar('GET', `${BASE()}/${id}`, U.semRead);
      expect(r.status).toBe(200);
      expect(r.body.data.omSignals).toBeNull();
      expect(r.body.data.redacted).toMatchObject({ clinical: true });
      expect(kms.decrypts).toBe(d0);
      expect((await chamar('GET', `${BASE()}/${id}`, U.completa)).body.data.omSignals).not.toBeNull(); // controle positivo
    });
  });
  describe('(log) o rótulo da lista de sinais NUNCA chega ao log — POST, GET e falha do KMS (espião SINAL-ESPIA-4A)', () => {
    const ESPIA = 'SINAL-ESPIA-4A';
    const capturado: string[] = [];
    const contar = (haystack: string): number => haystack.split(ESPIA).length - 1;
    /** Captura o que o processo escreve (pino via `fs.writeSync`, `process.std*.write`, `console.*`) enquanto `fn` roda. */
    async function capturar(fn: () => Promise<void>): Promise<string> {
      const out: string[] = [];
      const realWriteSync = fs.writeSync;
      const ws = jest.spyOn(fs, 'writeSync').mockImplementation(((fd: number, data: unknown, ...rest: unknown[]) => {
        if (fd === 1 || fd === 2) out.push(String(data));
        return (realWriteSync as (...a: unknown[]) => number)(fd, data, ...rest);
      }) as never);
      const so = jest.spyOn(process.stdout, 'write').mockImplementation(((d: unknown) => { out.push(String(d)); return true; }) as never);
      const se = jest.spyOn(process.stderr, 'write').mockImplementation(((d: unknown) => { out.push(String(d)); return true; }) as never);
      const con = (['log', 'info', 'warn', 'error'] as const).map((m) => jest.spyOn(console, m).mockImplementation(((...a: unknown[]) => { out.push(a.map(String).join(' ')); }) as never));
      try { await fn(); } finally { [ws, so, se, ...con].forEach((s) => s.mockRestore()); }
      const texto = out.join('\n');
      capturado.push(texto);
      return texto;
    }
    afterAll(() => { fs.writeFileSync(process.env.PTI_OM_LOG_CAPTURE || path.join(os.tmpdir(), 'pti-om-signals-log-capture.log'), capturado.join('\n')); });

    it('controle positivo do captador: o que a API escreve é visto (≥ 1 linha) e o marcador, quando É logado, é contado (≥ 1)', async () => {
      const { logger } = await import('../../src/shared/logging');
      const log = await capturar(async () => { logger.warn({ msg: `controle ${ESPIA}` }); await chamar('GET', BASE(), U.completa); });
      expect(contar(log)).toBeGreaterThanOrEqual(1);
      expect(log.length).toBeGreaterThan(0);
    });
    it('POST (new com o rótulo-espião), GET da versão e GET da lista: 0 ocorrências do marcador no log e nas respostas', async () => {
      let criada = '';
      const log = await capturar(async () => {
        const r = await novo(corpo({ omSignals: [sinais(ESPIA)] }));
        expect(r.status).toBe(201);
        criada = r.body.data.id;
        const g = await chamar('GET', `${BASE()}/${criada}`, U.completa);
        expect(g.body.data.omSignals[0].labels).toEqual([ESPIA]); // controle: o GET devolve o texto (o dado existe e é lido)
        expect((await chamar('GET', BASE(), U.completa)).status).toBe(200);
      });
      expect(contar(log)).toBe(0);
      expect(log).toMatch(/abac|traceId|severity/i); // o captador viu tráfego real da API nesse passo
    });
    it('falha do KMS (a mensagem do erro do KMS carrega o rótulo): 503 e 0 ocorrências do marcador no log e no corpo', async () => {
      const original = kms.encrypt.bind(kms);
      kms.encrypt = async (t: string) => { throw new Error(`KMS fora ${t}`); };
      try {
        let corpoResposta = '';
        const log = await capturar(async () => {
          const r = await novo(corpo({ omSignals: [sinais(ESPIA)] }));
          expect(r.status).toBe(503);
          corpoResposta = r.texto;
        });
        expect(contar(log)).toBe(0);
        expect(contar(corpoResposta)).toBe(0);
      } finally {
        kms.encrypt = original;
      }
    });
  });
});
