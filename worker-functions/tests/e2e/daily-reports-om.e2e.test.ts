/**
 * F4B (change reporte-diario-pendente-om-cifra, T056/T058) — a OM do informe da guarda DE PONTA A PONTA, pela borda HTTP:
 * Express real com a cadeia de produção (auth mock → ABAC ligado → rota), controllers e repositórios REAIS, Postgres real.
 *
 * A lista de sinais entra PELA ROTA REAL do PTI (`POST /api/admin/patients/:id/therapeutic-projects`, `omSignals`, a F4A) — nunca por SQL;
 * é o controle positivo de tudo aqui. O KMS é um ESPIA injetado nos três leitores/escritores (PTI, informe, painel): cifra com o marcador
 * `CIFRADO-ESPIA|` (≠ texto), conta chamadas e falha sob comando. Rótulos 100% sintéticos ("Señal de prueba A/B"); o log nunca recebe rótulo.
 * Catálogo REAL (587/589) numa categoria real (6A23): 1 objetivo OM + 1 atividade OM + 1 objetivo/atividade de botões (SN).
 */
import { Pool } from 'pg';
import { v4 as uuidv4 } from 'uuid';
import {
  TENANT_E2E, tokenMock, montarAppDeFamilia, limparIamFixtures, grupoComCelulas, garantirCelulas, removerCelulasCriadas, type AppDeFamilia,
} from './helpers/permissionFamilyHarness';
import { semearCatalogoCid, limparCatalogoPorPrefixo, type CatalogoCid } from './helpers/ptiCatalogoCidSeed';
import { semearGuarda, limparGuarda, type Guarda } from './helpers/seedDailyReport092';
import { occurrenceIdOf } from '../../src/modules/case/infrastructure/WorkerItineraryReader';
import { KMSEncryptionService } from '../../src/shared/security/KMSEncryptionService';
import { buildOpenApiDocument } from '../../src/shared/openapi/document';

const DATABASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const TAG = 'e2e4b-om';
const PREFIXO = 'E2E F4B cid ';
const A = 'Señal de prueba A';
const B = 'Señal de prueba B';
const C = 'Señal de prueba C';
const U = { ctm: 'f4b-ctm', soEstrutura: 'f4b-so-estrutura', comTexto: 'f4b-com-texto' };
const GRUPOS = { ctm: 'F4B CTM', soEstrutura: 'F4B So estrutura', comTexto: 'F4B Com texto' };
const PROJETO: Array<[string, string]> = [
  ['patient', 'read'], ['patient_therapeutic_project', 'read'], ['patient_therapeutic_project', 'create'], ['patient_therapeutic_project', 'update'],
  ['patient_clinical', 'read'], ['patient_clinical', 'create'], ['patient_clinical', 'update'],
];

/** KMS espia: cifra com `CIFRADO-ESPIA|<base64>` (≠ texto), conta e falha sob comando. Serve de `KMSEncryptionService` e de `OmSignalsCipher`. */
class KmsEspiao extends KMSEncryptionService {
  encrypts = 0;
  decrypts = 0;
  falhaDecrypt = false;
  async encrypt(t: string | null | undefined): Promise<string | null> {
    this.encrypts += 1;
    return t ? `CIFRADO-ESPIA|${Buffer.from(t, 'utf8').toString('base64')}` : null;
  }
  async decrypt(c: string | null | undefined): Promise<string> {
    this.decrypts += 1;
    if (this.falhaDecrypt) throw new Error(`KMS fora ${c}`);
    return c ? Buffer.from(c.split('|')[1], 'base64').toString('utf8') : '';
  }
  zerar(): void {
    this.encrypts = 0;
    this.decrypts = 0;
    this.falhaDecrypt = false;
  }
}

describe('informe da guarda — OM de ponta a ponta (lista pelo PTI real → molde → PUT → painel) @integration', () => {
  let pool: Pool;
  let app: AppDeFamilia;
  let cat: CatalogoCid;
  let omUri: string;
  let celulasCriadas: string[] = [];
  const kms = new KmsEspiao();
  const item = {} as { omObj: string; omAct: string; snObj: string; snAct: string };
  const envAnterior: Record<string, string | undefined> = {};
  const setEnv = (k: string, v: string): void => {
    if (!(k in envAnterior)) envAnterior[k] = process.env[k];
    process.env[k] = v;
  };

  type Resp = { status: number; body: any; texto: string };
  async function chamar(metodo: string, caminho: string, token: string, body?: unknown): Promise<Resp> {
    const res = await fetch(`${app.url}${caminho}`, {
      method: metodo,
      headers: { Authorization: token, 'Content-Type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const texto = await res.text();
    let json: any = {};
    try { json = JSON.parse(texto); } catch { /* corpo vazio (304 etc.) */ }
    return { status: res.status, body: json, texto };
  }
  const um = async (sql: string, params: unknown[] = []): Promise<any> => (await pool.query(sql, params)).rows[0];

  // ── PTI pela rota real ──────────────────────────────────────────────────────
  const corpoPti = (g: Guarda, over: Record<string, unknown> = {}) => ({
    contractedServiceId: g.serviceId,
    modality: 'IN_PERSON',
    diagnoses: [{ uri: omUri, code: '6A23', title: 'Diagnóstico sintético e2e' }],
    clinicalContext: 'Síntesis sintética e2e — texto de prueba sin dato real.',
    generalObjective: 'Objetivo general sintético e2e.',
    diagnosisPlans: [{ diagnosisUri: omUri, specificObjectiveIds: [item.omObj, item.snObj], activityIds: [item.omAct, item.snAct] }],
    startDate: '2026-01-01',
    endDate: '2027-12-31',
    contactStatus: {},
    ...over,
  });
  const sinais = (kind: 'objective' | 'activity', id: string, ...labels: string[]) => ({ itemKind: kind, itemId: id, labels });
  const ptiBase = `/api/admin/patients`;
  const criaPti = (g: Guarda, over: Record<string, unknown> = {}) =>
    chamar('POST', `${ptiBase}/${g.patientId}/therapeutic-projects`, tokenMock(U.ctm), { mode: 'new', version: corpoPti(g, over) });
  const editaPti = async (g: Guarda, fromVersionId: string, over: Record<string, unknown> = {}) =>
    chamar('POST', `${ptiBase}/${g.patientId}/therapeutic-projects`, tokenMock(U.ctm), { mode: 'edit', fromVersionId, version: corpoPti(g, over) });

  // ── rotas do prestador e do painel ─────────────────────────────────────────
  const molde = (g: Guarda) => chamar('GET', `/api/workers/me/daily-report-templates?from=${g.onDate}&to=${g.onDate}`, tokenMock(g.authUid, 'worker', 'AR'));
  const put = (g: Guarda, id: string, body: unknown) => chamar('PUT', `/api/workers/me/daily-reports/${id}`, tokenMock(g.authUid, 'worker', 'AR'), body);
  const painel = (uid: string, g: Guarda) => chamar('GET', `/api/admin/patients/${g.patientId}/daily-reports`, tokenMock(uid, 'admin', 'AR'));
  const FIXO_EM = '2026-11-20T20:00:00.000Z';
  const TEXTO = 'Prueba automática QA, sin datos reales. NARRATIVA-ESPIA-4B';
  const corpoPut = (g: Guarda, ptiVersionId: string, answers: unknown[], over: Record<string, unknown> = {}) => ({
    occurrenceId: occurrenceIdOf(g.slotSegId, g.onDate, g.workerId), ptiVersionId, narrative: TEXTO, narrativeSource: 'TYPED',
    deviceSubmittedAt: FIXO_EM, appVersion: '1.0.0', answers, ...over,
  });
  const respSn = () => ({ objectiveId: item.snObj, scaleCode: 'SN', optionCode: 'si' });
  const respOm = (optionCode: 'NINGUNA' | 'LISTA', pickIds?: string[]) => ({ objectiveId: item.omObj, scaleCode: 'OM', optionCode, ...(pickIds !== undefined ? { pickIds } : {}) });
  const opcoesDe = async (versionId: string, kind: 'objective_id' | 'activity_id', itemId: string): Promise<Array<{ id: string; position: number }>> =>
    (await pool.query(`SELECT id, position FROM therapeutic_project_om_options WHERE pti_version_id = $1 AND ${kind} = $2 ORDER BY position`, [versionId, itemId])).rows;

  async function limpar(): Promise<void> {
    await pool.query(`DELETE FROM resource_access_log WHERE operator_uid = ANY($1)`, [Object.values(U)]);
    await limparIamFixtures(pool, { uids: Object.values(U), grupos: Object.values(GRUPOS) });
    await limparGuarda(pool, TAG);
    await limparCatalogoPorPrefixo(pool, PREFIXO);
  }

  // guardas: m = molde, p = PUT feliz/replay/422 e painel, t = atomicidade, n = NINGUNA (e KMS fora no PUT)
  let gM: Guarda;
  let gP: Guarda;
  let gT: Guarda;
  let gN: Guarda;

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 4 });
    await limpar();
    setEnv('USE_MOCK_AUTH', 'true');
    setEnv('PERMISSION_ENGINE_ENABLED', 'true');
    setEnv('PERMISSION_ENFORCED_ROUTES', 'admin.patients');
    setEnv('PERMISSION_CACHE_TTL_MS', '0');
    setEnv('DATABASE_URL', DATABASE_URL);

    await pool.query(
      `INSERT INTO users (firebase_uid, email, display_name, role, status, is_active, tenant_id) VALUES
         ($1, 'f4b-ctm@e2e.local', 'CTM F4B', 'admin', 'ACTIVE', true, $4),
         ($2, 'f4b-estrutura@e2e.local', 'Estrutura F4B', 'admin', 'ACTIVE', true, $4),
         ($3, 'f4b-texto@e2e.local', 'Texto F4B', 'admin', 'ACTIVE', true, $4)`,
      [U.ctm, U.soEstrutura, U.comTexto, TENANT_E2E],
    );
    celulasCriadas = await garantirCelulas(pool, ['daily_report:read', 'daily_report_narrative:read', ...PROJETO.map(([r, a]) => `${r}:${a}`)], 'Pacientes');
    await grupoComCelulas(pool, { nome: GRUPOS.ctm, uid: U.ctm, celulas: PROJETO });
    await grupoComCelulas(pool, { nome: GRUPOS.soEstrutura, uid: U.soEstrutura, celulas: [['daily_report', 'read']] });
    await grupoComCelulas(pool, { nome: GRUPOS.comTexto, uid: U.comTexto, celulas: [['daily_report', 'read'], ['daily_report_narrative', 'read']] });

    cat = await semearCatalogoCid(pool, { tag: 'F4B', sufixo: '4B', prefixo: PREFIXO });
    omUri = 'test://f4b/om';
    await pool.query(
      `INSERT INTO terminology.icd_entities (icd_uri, release, code, title_es, title_en, chapter, parent_uri, kind, is_leaf)
       VALUES ($1, $2, '6A23', 'Categoria real con item OM', NULL, '06', NULL, 'stem', true) ON CONFLICT (icd_uri, release) DO NOTHING`,
      [omUri, cat.release],
    );
    const objetivoDe = async (escala: string): Promise<string> => (await um(
      `SELECT o.id FROM therapeutic_objective_icd_categories l JOIN therapeutic_specific_objectives o ON o.id = l.objective_id
        WHERE l.category_code = '6A23' AND o.service_code = 'AT' AND o.active AND o.daily_scale_code = $1 AND o.daily_question IS NOT NULL ORDER BY o.id LIMIT 1`, [escala],
    )).id;
    const atividadeDe = async (escala: string, objetivo: string): Promise<string> => (await um(
      `SELECT a.id FROM therapeutic_activity_icd_categories l JOIN therapeutic_activities a ON a.id = l.activity_id
        WHERE l.category_code = '6A23' AND a.objective_id = $2 AND a.active AND a.daily_scale_code = $1 ORDER BY a.id LIMIT 1`, [escala, objetivo],
    )).id;
    item.omObj = await objetivoDe('OM');
    item.omAct = await atividadeDe('OM', item.omObj);
    item.snObj = await objetivoDe('SN');
    item.snAct = await atividadeDe('SN', item.snObj);

    gM = await semearGuarda(pool, `${TAG}-m`);
    gP = await semearGuarda(pool, `${TAG}-p`);
    gT = await semearGuarda(pool, `${TAG}-t`);
    gN = await semearGuarda(pool, `${TAG}-n`);

    const caseModule = await import('@modules/case');
    const { PgDailyReportRepository } = await import('../../src/modules/case/infrastructure/PgDailyReportRepository');
    const { PgDailyReportAdminReader } = await import('../../src/modules/case/infrastructure/PgDailyReportAdminReader');
    const { GetReportTemplatesUseCase } = await import('../../src/modules/case/application/dailyReport/GetReportTemplatesUseCase');
    const { SubmitDailyReportUseCase } = await import('../../src/modules/case/application/dailyReport/SubmitDailyReportUseCase');
    const { GetPatientDailyReportsUseCase } = await import('../../src/modules/case/application/dailyReport/GetPatientDailyReportsUseCase');
    const { WorkerDailyReportMeController } = await import('../../src/modules/case/interfaces/controllers/WorkerDailyReportMeController');
    const { AdminDailyReportController } = await import('../../src/modules/case/interfaces/controllers/AdminDailyReportController');
    const { createAdminDailyReportRoutes } = await import('../../src/modules/case/interfaces/routes/adminDailyReportRoutes');
    app = await montarAppDeFamilia({
      enforcedRoutes: 'admin.patients',
      montarRotas: ({ app: express, auth, permissions }) => {
        express.use('/api/admin', caseModule.createAdminTherapeuticProjectsRoutes(caseModule.buildAdminTherapeuticProjectsController(kms), auth, permissions));
        express.use('/api/admin', createAdminDailyReportRoutes(new AdminDailyReportController(new GetPatientDailyReportsUseCase(new PgDailyReportAdminReader(pool, kms))), auth, permissions));
        const port = new PgDailyReportRepository(pool, kms);
        const ctrl = new WorkerDailyReportMeController({} as never, new GetReportTemplatesUseCase(port), new SubmitDailyReportUseCase(port, { statusOf: async () => 'CLOSED' }));
        express.get('/api/workers/me/daily-report-templates', (req, res) => void ctrl.getTemplates(req, res));
        express.put('/api/workers/me/daily-reports/:reportId', (req, res) => void ctrl.put(req, res));
      },
    });
  }, 60000);

  afterAll(async () => {
    await app?.fechar();
    const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
    await DatabaseConnection.getInstance().close();
    await limpar();
    await cat?.limpar();
    await cat?.restaurar();
    await removerCelulasCriadas(pool, celulasCriadas);
    await pool.end();
    for (const [k, v] of Object.entries(envAnterior)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
  beforeEach(() => kms.zerar());

  const estado: { v1?: string; v2?: string; pti?: string; reportId?: string; opcoesP?: Array<{ id: string; position: number }> } = {};

  it('controle de não-vacuidade: os 4 itens reais do plano existem e são distintos; o KMS espia responde', async () => {
    for (const id of Object.values(item)) expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(Object.values(item)).size).toBe(4);
    expect(await kms.encrypt('x')).toMatch(/^CIFRADO-ESPIA\|/);
  });

  describe('T056 — molde com `options` (leitor da lista)', () => {
    it('PTI SEM lista de sinais (criado pela rota real): item OM NÃO vem no molde (objetivo nem atividade); o item de botões vem — nenhuma regressão', async () => {
      const r = await criaPti(gM);
      expect(r.status).toBe(201);
      estado.v1 = r.body.data.id;
      const m = await molde(gM);
      expect(m.status).toBe(200);
      expect(m.body.items).toHaveLength(1);
      const t = m.body.items[0];
      expect(t.ptiVersionId).toBe(estado.v1);
      expect(t.objectives.map((o: { id: string }) => o.id)).toEqual([item.snObj]);
      expect(t.activities.map((a: { id: string }) => a.id)).toEqual([item.snAct]);
    });

    it('PTI COM a lista (edit com `omSignals` pela rota real): item OM vem com `options[]` por position e rótulo decifrado; item de botões não carrega `options`', async () => {
      const r = await editaPti(gM, estado.v1 as string, { omSignals: [sinais('objective', item.omObj, A, B), sinais('activity', item.omAct, C)] });
      expect(r.status).toBe(201);
      estado.v2 = r.body.data.id;
      kms.zerar();
      const m = await molde(gM);
      expect(m.status).toBe(200);
      const t = m.body.items[0];
      expect(t.ptiVersionId).toBe(estado.v2);
      const objOm = t.objectives.find((o: { id: string }) => o.id === item.omObj);
      const actOm = t.activities.find((a: { id: string }) => a.id === item.omAct);
      const linhasObj = await opcoesDe(estado.v2 as string, 'objective_id', item.omObj);
      const linhasAct = await opcoesDe(estado.v2 as string, 'activity_id', item.omAct);
      expect(linhasObj).toHaveLength(2); // controle positivo: a lista EXISTE no banco (gravada pela rota do PTI)
      expect(objOm.scaleCode).toBe('OM');
      expect(objOm.options).toEqual([{ id: linhasObj[0].id, position: 1, label: A }, { id: linhasObj[1].id, position: 2, label: B }]);
      expect(actOm.options).toEqual([{ id: linhasAct[0].id, position: 1, label: C }]);
      expect(t.objectives.find((o: { id: string }) => o.id === item.snObj)).not.toHaveProperty('options');
      expect(kms.decrypts).toBe(3); // 1 decifra por rótulo, só no leitor do molde
    });

    it('a coluna guarda só ciphertext (≠ texto) e o corpo do molde não leva nada além do contrato (sem patient_id/diagnóstico)', async () => {
      const col = await pool.query(`SELECT label_encrypted FROM therapeutic_project_om_options WHERE pti_version_id = $1`, [estado.v2]);
      for (const r of col.rows) {
        expect(r.label_encrypted).toMatch(/^CIFRADO-ESPIA\|/);
        expect(r.label_encrypted).not.toContain('Señal');
      }
      const m = await molde(gM);
      for (const proibido of ['patient_id', 'patientId', 'diagnos', 'clinical_context', gM.patientId]) expect(m.texto).not.toContain(proibido);
    });

    it('KMS fora na decifra dos rótulos → 503 UPSTREAM_UNAVAILABLE (retentável, nunca 500) sem rótulo nem ciphertext no corpo', async () => {
      kms.falhaDecrypt = true;
      const m = await molde(gM);
      expect([m.status, m.body]).toEqual([503, { code: 'UPSTREAM_UNAVAILABLE' }]);
      expect(m.texto).not.toMatch(/Señal|CIFRADO-ESPIA/);
    });

    it('a OpenAPI registra `options` no objetivo e na atividade do molde', () => {
      const doc = buildOpenApiDocument() as any;
      const itemProps = doc.paths['/api/workers/me/daily-report-templates'].get.responses['200'].content['application/json'].schema.properties.items.items.properties;
      expect(Object.keys(itemProps.objectives.items.properties)).toEqual(expect.arrayContaining(['options']));
      expect(Object.keys(itemProps.activities.items.properties)).toEqual(expect.arrayContaining(['options']));
    });
  });

  describe('T058 — gravar pai + picks na mesma transação; leitura do painel com picks', () => {
    const ids = (rs: Array<{ id: string }>) => rs.map((r) => r.id);
    const respostasDe = async (workerId: string) => (await pool.query(
      `SELECT a.scale_code, a.option_code, (SELECT count(*) FROM daily_report_answer_picks p WHERE p.answer_id = a.answer_id)::int AS picks
         FROM daily_reports r JOIN daily_report_answers a ON a.report_id = r.id WHERE r.worker_id = $1 ORDER BY a.scale_code`, [workerId])).rows;
    const informesDe = async (workerId: string): Promise<number> => Number((await um(`SELECT count(*) AS n FROM daily_reports WHERE worker_id = $1`, [workerId])).n);

    it('preparo: PTI da guarda p criado pela ROTA REAL com a lista de 3 sinais no objetivo OM (controle positivo: 3 linhas no banco)', async () => {
      const r = await criaPti(gP, { omSignals: [sinais('objective', item.omObj, A, B, C)] });
      expect(r.status).toBe(201);
      estado.pti = r.body.data.id;
      estado.opcoesP = await opcoesDe(estado.pti as string, 'objective_id', item.omObj);
      expect(estado.opcoesP).toHaveLength(3);
      const m = await molde(gP);
      expect(m.body.items[0].objectives.find((o: { id: string }) => o.id === item.omObj).options.map((o: { id: string }) => o.id)).toEqual(ids(estado.opcoesP as never));
    });

    it('422 om_selection_invalid (LISTA sem pick, NINGUNA com pick, pick repetida) e 422 om_option_unknown (pick inexistente; pick de OUTRO item); nada gravado; sem eco no corpo', async () => {
      const [o1] = ids(estado.opcoesP as never);
      const outroItem = (await opcoesDe(estado.v2 as string, 'activity_id', item.omAct))[0].id; // opção REAL, mas de outra versão e de outro item
      const tenta = async (resp: unknown) => {
        const r = await put(gP, uuidv4(), corpoPut(gP, estado.pti as string, [respSn(), resp]));
        expect(r.texto).not.toMatch(/Señal|NARRATIVA-ESPIA-4B|CIFRADO/);
        return [r.status, r.body.code];
      };
      expect(await tenta(respOm('LISTA', []))).toEqual([422, 'om_selection_invalid']);
      expect(await tenta(respOm('NINGUNA', [o1]))).toEqual([422, 'om_selection_invalid']);
      expect(await tenta(respOm('LISTA', [o1, o1]))).toEqual([422, 'om_selection_invalid']);
      expect(await tenta(respOm('LISTA', [uuidv4()]))).toEqual([422, 'om_option_unknown']);
      expect(await tenta(respOm('LISTA', [o1, outroItem]))).toEqual([422, 'om_option_unknown']);
      expect(await informesDe(gP.workerId)).toBe(0);
      // LISTA sem o campo `pickIds` é corpo malformado: 400 só com o caminho
      const sem = await put(gP, uuidv4(), corpoPut(gP, estado.pti as string, [respSn(), respOm('LISTA')]));
      expect([sem.status, sem.body.details]).toEqual([400, ['answers.1.pickIds']]);
    });

    it('PUT OM 201: grava 1 linha-pai (LISTA) + 2 picks; a validação NÃO decifra rótulo (decrypts = 0); replay com as picks em OUTRA ordem → 200 e nada novo; outro conjunto → 409 daily_report_conflict', async () => {
      const [o1, , o3] = ids(estado.opcoesP as never);
      estado.reportId = uuidv4();
      kms.zerar();
      const r = await put(gP, estado.reportId, corpoPut(gP, estado.pti as string, [respSn(), respOm('LISTA', [o1, o3])]));
      expect([r.status, r.body]).toEqual([201, { id: estado.reportId }]);
      expect(kms.decrypts).toBe(0);
      expect(await respostasDe(gP.workerId)).toEqual([{ scale_code: 'OM', option_code: 'LISTA', picks: 2 }, { scale_code: 'SN', option_code: 'si', picks: 0 }]);
      const picks = await pool.query(`SELECT p.om_option_id FROM daily_report_answer_picks p JOIN daily_report_answers a ON a.answer_id = p.answer_id WHERE a.report_id = $1 ORDER BY 1`, [estado.reportId]);
      expect(picks.rows.map((x) => x.om_option_id).sort()).toEqual([o1, o3].sort());

      const replay = await put(gP, estado.reportId, corpoPut(gP, estado.pti as string, [respOm('LISTA', [o3, o1]), respSn()]));
      expect([replay.status, replay.body]).toEqual([200, { id: estado.reportId }]);
      expect(await informesDe(gP.workerId)).toBe(1);
      expect((await respostasDe(gP.workerId)).reduce((n, x) => n + x.picks, 0)).toBe(2);
      const outro = await put(gP, estado.reportId, corpoPut(gP, estado.pti as string, [respSn(), respOm('LISTA', [o1])]));
      expect([outro.status, outro.body.code]).toEqual([409, 'daily_report_conflict']);
      const outraOpcao = await put(gP, estado.reportId, corpoPut(gP, estado.pti as string, [respSn(), respOm('NINGUNA')]));
      expect([outraOpcao.status, outraOpcao.body.code]).toEqual([409, 'daily_report_conflict']);
    });

    it('PUT NINGUNA → 201 (pai sem pick), mesmo com o KMS fora: o envio não depende de decifrar a lista', async () => {
      const r0 = await criaPti(gN, { omSignals: [sinais('objective', item.omObj, A, B)] });
      expect(r0.status).toBe(201);
      kms.zerar();
      kms.falhaDecrypt = true;
      const r = await put(gN, uuidv4(), corpoPut(gN, r0.body.data.id, [respSn(), respOm('NINGUNA')]));
      expect(r.status).toBe(201);
      expect(kms.decrypts).toBe(0);
      expect(await respostasDe(gN.workerId)).toEqual([{ scale_code: 'OM', option_code: 'NINGUNA', picks: 0 }, { scale_code: 'SN', option_code: 'si', picks: 0 }]);
    });

    it('ATOMICIDADE: falha ao gravar uma pick ⇒ NADA gravado (informe, respostas e picks); sem a falha, o MESMO corpo grava (controle positivo)', async () => {
      const r0 = await criaPti(gT, { omSignals: [sinais('objective', item.omObj, A, B)] });
      expect(r0.status).toBe(201);
      const [o1, o2] = ids(await opcoesDe(r0.body.data.id, 'objective_id', item.omObj));
      const corpo = corpoPut(gT, r0.body.data.id, [respSn(), respOm('LISTA', [o1, o2])]);
      const id = uuidv4();
      await pool.query(`CREATE OR REPLACE FUNCTION fn_zz_falha_pick() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'falha_injetada_no_teste' USING ERRCODE = '23514'; END; $$ LANGUAGE plpgsql`);
      await pool.query(`CREATE TRIGGER zz_falha_pick BEFORE INSERT ON daily_report_answer_picks FOR EACH ROW EXECUTE FUNCTION fn_zz_falha_pick()`);
      try {
        const falha = await put(gT, id, corpo);
        expect(falha.status).toBe(500);
        expect(falha.texto).not.toMatch(/Señal|NARRATIVA-ESPIA-4B|CIFRADO|falha_injetada/);
        const n = await um(`SELECT (SELECT count(*) FROM daily_reports WHERE worker_id = $1)::int AS r,
                                   (SELECT count(*) FROM daily_report_answers a JOIN daily_reports r ON r.id = a.report_id WHERE r.worker_id = $1)::int AS a`, [gT.workerId]);
        expect(n).toEqual({ r: 0, a: 0 });
      } finally {
        await pool.query(`DROP TRIGGER IF EXISTS zz_falha_pick ON daily_report_answer_picks`);
        await pool.query(`DROP FUNCTION IF EXISTS fn_zz_falha_pick()`);
      }
      const ok = await put(gT, id, corpo);
      expect(ok.status).toBe(201);
      expect(await respostasDe(gT.workerId)).toEqual([{ scale_code: 'OM', option_code: 'LISTA', picks: 2 }, { scale_code: 'SN', option_code: 'si', picks: 0 }]);
    });

    it('painel SEM daily_report_narrative:read: `picksCount` sempre, `picksRedacted: true`, nenhum rótulo/relato em byte nenhum e 0 chamadas ao KMS', async () => {
      kms.zerar();
      const r = await painel(U.soEstrutura, gP);
      expect(r.status).toBe(200);
      const om = r.body.items[0].answers.find((a: { scaleCode: string }) => a.scaleCode === 'OM');
      expect(om).toMatchObject({ optionCode: 'LISTA', picksCount: 2, picksRedacted: true });
      expect(om).not.toHaveProperty('picks');
      expect(r.body.items[0].answers.find((a: { scaleCode: string }) => a.scaleCode === 'SN')).not.toHaveProperty('picksCount');
      expect(r.texto).not.toMatch(/Señal|NARRATIVA-ESPIA-4B/);
      expect(kms.decrypts).toBe(0);
    });

    it('painel COM a célula do texto: `picks[{id,label}]` na ordem da lista com o rótulo decifrado (controle positivo da redação: o rótulo EXISTE)', async () => {
      const [o1, , o3] = ids(estado.opcoesP as never);
      kms.zerar();
      const r = await painel(U.comTexto, gP);
      expect(r.status).toBe(200);
      const om = r.body.items[0].answers.find((a: { scaleCode: string }) => a.scaleCode === 'OM');
      expect(om).toMatchObject({ picksCount: 2, picks: [{ id: o1, label: A }, { id: o3, label: C }] });
      expect(om).not.toHaveProperty('picksRedacted');
      expect(kms.decrypts).toBeGreaterThanOrEqual(2);
    });
  });
});
