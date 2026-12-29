/**
 * Spec 092 (F2, T203, CA-3/CA-5) — as 3 rotas do prestador do informe da guarda, PELA BORDA HTTP (app real, banco real, sem mock de repositório).
 *
 * CA-3: PUT 201 / 200 / 409 daily_report_conflict / 409 daily_report_exists / 422 × os 9 códigos do contrato (+ 400 e 401/403).
 * CA-5: o texto-espião `NARRATIVA-ESPIA-092` NÃO aparece no log da API (0 ocorrências), com CONTROLE POSITIVO: o mesmo log tem o `reportId` do
 *       informe aceito (≥ 1) — prova que o captador enxerga o que a API escreve. A sabotagem (logar a narrativa) vira ≥ 1 (registrada na evidência).
 *
 * Log da API: `E2E_API_LOG_FILE` (stack local rodando em processo) ou `docker logs` do container `api` (CI). Dado 100% sintético.
 */
import axios, { AxiosResponse } from 'axios';
import express from 'express';
import request from 'supertest';
import { readFileSync } from 'fs';
import { Pool } from 'pg';
import { v4 as uuidv4 } from 'uuid';
import { apiContainerLogs } from './helpers/apiContainer';
import { catalogoItens, inserirPti, semearGuarda, limparGuarda, segundaAnterior, hojeAr, somaDias, type CatalogoItens, type Guarda } from './helpers/seedDailyReport092';
import { seedRequestForAssignment } from './helpers/seedSubstitutionRequest';
import { occurrenceIdOf } from '../../src/modules/case/infrastructure/WorkerItineraryReader';
import { PgDailyReportRepository } from '../../src/modules/case/infrastructure/PgDailyReportRepository';
import { SubmitDailyReportUseCase } from '../../src/modules/case/application/dailyReport/SubmitDailyReportUseCase';
import { WorkerDailyReportMeController } from '../../src/modules/case/interfaces/controllers/WorkerDailyReportMeController';
import { buildOpenApiDocument } from '../../src/shared/openapi/document';
import { KMSEncryptionService } from '../../src/shared/security/KMSEncryptionService';
import { GetReportTemplatesUseCase } from '../../src/modules/case/application/dailyReport/GetReportTemplatesUseCase';

const API_URL = process.env.API_URL || 'http://localhost:8080';
const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const ATTENDANCE_STUB_URL = process.env.ATTENDANCE_STUB_URL || 'http://localhost:59070';
const ESPIA = 'NARRATIVA-ESPIA-092';
const TAG = 'e2e092-api';

const bearer = (uid: string) =>
  `Bearer mock_${Buffer.from(JSON.stringify({ uid, email: `${uid}@e2e.local`, role: 'worker', country: 'AR' })).toString('base64')}`;
const http = axios.create({ baseURL: API_URL, validateStatus: () => true });
const as = (uid: string) => ({ headers: { Authorization: bearer(uid) } });

/** Fixa a presença da guarda no stub do attendance (`test-fixtures/attendance-presence-stub.mjs`). Sem fixar, o stub responde `CLOSED`. */
const setPresence = (occurrenceId: string, status: 'NONE' | 'OPEN' | 'CLOSED' | 'CLOSED_DECLARED') =>
  axios.put(`${ATTENDANCE_STUB_URL}/_presence/${occurrenceId}`, { status }).then((r) => expect(r.status).toBe(200));

function apiLog(): string {
  return process.env.E2E_API_LOG_FILE ? readFileSync(process.env.E2E_API_LOG_FILE, 'utf8') : apiContainerLogs();
}
const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

describe('informe da guarda — rotas do prestador pela borda HTTP (spec 092) @integration', () => {
  let pool: Pool;
  let cat: CatalogoItens;
  let a: Guarda; // fluxo principal
  let ptiA: string;
  let occA: string;
  let b: Guarda; // matriz de 422
  let ptiB: string;
  let occB: string;
  let occBClosed: string; // guarda de 2 semanas atrás: fora da janela de aceite
  let ptiOutroServico: string;
  let occAnul: string; // guardas de pacientes sem PTI vigente: só ANULADA / só VENCIDA
  let ptiAnulada: string;
  let occVenc: string;
  let ptiVencida: string;
  let dd: Guarda; // PTI vigente + relato null (offline-first)
  let occDd: string;
  let anul: Guarda;
  let venc: Guarda;

  const answersOk = () => [
    { objectiveId: cat.objAut, scaleCode: 'AUT', optionCode: 'no_lo_hizo', reasonCode: 'rechazo' },
    { objectiveId: cat.objSn, scaleCode: 'SN', optionCode: 'si' },
    { objectiveId: cat.objCnt, scaleCode: 'CNT', countValue: 3 },
    { activityId: cat.actSn, scaleCode: 'SN', optionCode: 'no' },
  ];
  const body = (occurrenceId: string, ptiVersionId: string | null, over: Record<string, unknown> = {}) => ({
    occurrenceId, ptiVersionId, narrative: ESPIA, narrativeSource: 'TYPED', deviceSubmittedAt: new Date().toISOString(), appVersion: '1.0.0', answers: answersOk(), ...over,
  });
  const put = (uid: string, id: string, b2: unknown): Promise<AxiosResponse> => http.put(`/api/workers/me/daily-reports/${id}`, b2, as(uid));

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 3 });
    await limparGuarda(pool, TAG);
    cat = await catalogoItens(pool);
    const hoje = await hojeAr(pool);
    const itens = { objectiveIds: [cat.objAut, cat.objSn, cat.objCnt, cat.objOm, cat.objSemPergunta], activityIds: [cat.actSn, cat.actSemEscala] };

    a = await semearGuarda(pool, `${TAG}-a`);
    ptiA = await inserirPti(pool, { patientId: a.patientId, serviceId: a.serviceId, start: '2026-01-01', end: '2027-12-31', ...itens });
    // 2º serviço do MESMO paciente, com PTI mais novo e só 1 objetivo: nunca pode vazar para a guarda do 1º serviço
    const s2 = await pool.query<{ id: string }>(
      `INSERT INTO patient_contracted_services (patient_id, service_code, country, created_by, updated_by) VALUES ($1, 'AT', 'AR', $2, $2) RETURNING id`, [a.patientId, TAG]);
    await inserirPti(pool, { patientId: a.patientId, serviceId: s2.rows[0].id, start: '2026-01-01', end: '2027-12-31', objectiveIds: [cat.objSemPergunta], activityIds: [cat.actSn], major: 2, createdAt: new Date(Date.now() + 60_000).toISOString() });
    occA = occurrenceIdOf(a.slotSegId, a.onDate, a.workerId);

    b = await semearGuarda(pool, `${TAG}-b`);
    ptiB = await inserirPti(pool, { patientId: b.patientId, serviceId: b.serviceId, start: '2026-01-01', end: '2027-12-31', ...itens });
    occB = occurrenceIdOf(b.slotSegId, b.onDate, b.workerId);
    const fechada = await segundaAnterior(pool, hoje, 2);
    occBClosed = occurrenceIdOf(b.slotSegId, fechada, b.workerId);
    // PTI de OUTRO paciente/serviço (para pti_version_mismatch)
    ptiOutroServico = await inserirPti(pool, { patientId: a.patientId, serviceId: s2.rows[0].id, start: '2026-02-01', end: '2027-12-31', major: 3, objectiveIds: [cat.objSn], activityIds: [cat.actSn] });

    dd = await semearGuarda(pool, `${TAG}-dd`);
    await inserirPti(pool, { patientId: dd.patientId, serviceId: dd.serviceId, start: '2026-01-01', end: '2027-12-31', ...itens });
    occDd = occurrenceIdOf(dd.slotSegId, dd.onDate, dd.workerId);
    anul = await semearGuarda(pool, `${TAG}-anul`);
    ptiAnulada = await inserirPti(pool, { patientId: anul.patientId, serviceId: anul.serviceId, start: '2026-01-01', end: '2027-12-31', annulled: true, ...itens });
    occAnul = occurrenceIdOf(anul.slotSegId, anul.onDate, anul.workerId);
    venc = await semearGuarda(pool, `${TAG}-venc`);
    ptiVencida = await inserirPti(pool, { patientId: venc.patientId, serviceId: venc.serviceId, start: '2025-01-01', end: '2025-12-31', ...itens });
    occVenc = occurrenceIdOf(venc.slotSegId, venc.onDate, venc.workerId);
  });
  afterAll(async () => {
    await limparGuarda(pool, TAG);
    await pool.end();
  });

  describe('GET /api/workers/me/daily-report-scales', () => {
    it('401 sem token; 200 com as 18 escalas, ETag, e 304 com If-None-Match', async () => {
      expect((await http.get('/api/workers/me/daily-report-scales')).status).toBe(401);
      const r = await http.get('/api/workers/me/daily-report-scales', as(a.authUid));
      expect(r.status).toBe(200);
      expect(r.data.scales).toHaveLength(18);
      const aut = r.data.scales.find((s: { code: string }) => s.code === 'AUT');
      expect(aut.options.find((o: { code: string }) => o.code === 'no_lo_hizo')).toMatchObject({ asksReason: true });
      expect(aut.reasons).toHaveLength(5);
      expect(r.headers.etag).toBe(`"${r.data.version}"`);
      const again = await http.get('/api/workers/me/daily-report-scales', { headers: { ...as(a.authUid).headers, 'If-None-Match': r.headers.etag } });
      expect(again.status).toBe(304);
    });
  });

  describe('GET /api/workers/me/daily-report-templates', () => {
    it('molde da guarda: PTI do SERVIÇO da guarda (não o mais novo do outro serviço), sem OM/legado, atividade sem escala vira SN, sem dado do paciente', async () => {
      const r = await http.get(`/api/workers/me/daily-report-templates?from=${a.onDate}&to=${a.onDate}`, as(a.authUid));
      expect(r.status).toBe(200);
      expect(r.data.items).toHaveLength(1);
      const t = r.data.items[0];
      expect(t.occurrenceId).toBe(occA);
      expect(t.ptiVersionId).toBe(ptiA);
      expect(t.objectives.map((o: { id: string }) => o.id).sort()).toEqual([cat.objAut, cat.objSn, cat.objCnt].sort());
      expect(t.activities.map((x: { id: string; scaleCode: string }) => [x.id, x.scaleCode]).sort()).toEqual([[cat.actSemEscala, 'SN'], [cat.actSn, 'SN']].sort());
      expect(Date.parse(t.dueAt)).toBeGreaterThan(Date.parse(`${a.onDate}T00:00:00Z`));
      expect(Date.parse(t.acceptUntil) - Date.parse(t.dueAt)).toBe(7 * 24 * 3_600_000); // DC-7: o servidor manda a janela; o app não soma 7 dias
      const wire = JSON.stringify(r.data);
      for (const proibido of ['patient_id', 'patientId', 'diagnos', 'clinical_context', 'general_objective', a.patientId]) expect(wire).not.toContain(proibido);
    });
    it('a OpenAPI registra `acceptUntil` no item do molde (e `dueAt` segue lá)', () => {
      const doc = buildOpenApiDocument() as unknown as { paths: Record<string, { get: { responses: Record<string, { content: Record<string, { schema: { properties: { items: { items: { properties: Record<string, unknown> } } } } }> }> } }> };
      const props = doc.paths['/api/workers/me/daily-report-templates'].get.responses['200'].content['application/json'].schema.properties.items.items.properties;
      expect(Object.keys(props)).toEqual(expect.arrayContaining(['dueAt', 'acceptUntil']));
    });
    it('400 em janela inválida (from > to, mais de 9 dias, formato); outro prestador não vê a guarda dele', async () => {
      expect((await http.get(`/api/workers/me/daily-report-templates?from=${a.onDate}&to=2020-01-01`, as(a.authUid))).status).toBe(400);
      expect((await http.get(`/api/workers/me/daily-report-templates?from=2026-01-01&to=2026-02-01`, as(a.authUid))).status).toBe(400);
      expect((await http.get(`/api/workers/me/daily-report-templates?from=ontem&to=hoje`, as(a.authUid))).status).toBe(400);
      const alheio = await http.get(`/api/workers/me/daily-report-templates?from=${a.onDate}&to=${a.onDate}`, as(b.authUid));
      expect(alheio.data.items.map((i: { occurrenceId: string }) => i.occurrenceId)).not.toContain(occA);
    });
  });

  describe('PUT /api/workers/me/daily-reports/:id — fluxo feliz e idempotência', () => {
    const id = uuidv4();
    it('401 sem token; 400 com corpo inválido (só caminhos, nunca o valor); 403 conta desativada', async () => {
      expect((await http.put(`/api/workers/me/daily-reports/${id}`, body(occA, ptiA))).status).toBe(401);
      const ruim = await put(a.authUid, id, { ...body(occA, ptiA), narrative: '   ', narrativeSource: ESPIA });
      expect(ruim.status).toBe(400);
      expect(ruim.data.details).toEqual(expect.arrayContaining(['narrative', 'narrativeSource']));
      expect(JSON.stringify(ruim.data)).not.toContain(ESPIA);
      expect((await put(a.authUid, 'nao-e-uuid', body(occA, ptiA))).status).toBe(400);
      const inativo = `${TAG}-disabled`;
      await pool.query(`INSERT INTO workers (auth_uid, email, country, status, occupation) VALUES ($1, $2, 'AR', 'DISABLED', 'AT')`, [inativo, `${inativo}@e2e.local`]);
      const r = await put(inativo, id, body(occA, ptiA));
      expect([r.status, r.data.code]).toEqual([403, 'ACCOUNT_INACTIVE']);
    });
    it('201 cria; o banco tem 1 informe e 4 respostas, e a nota sai por join (DC-6)', async () => {
      const r = await put(a.authUid, id, body(occA, ptiA));
      expect([r.status, r.data]).toEqual([201, { id }]);
      const n = await pool.query(`SELECT (SELECT count(*) FROM daily_reports WHERE id = $1)::int AS r, (SELECT count(*) FROM daily_report_answers WHERE report_id = $1)::int AS a`, [id]);
      expect(n.rows[0]).toEqual({ r: 1, a: 4 });
      const rep = await pool.query(`SELECT worker_id, slot_id, to_char(on_date, 'YYYY-MM-DD') AS d, pti_version_id FROM daily_reports WHERE id = $1`, [id]);
      expect(rep.rows[0]).toEqual({ worker_id: a.workerId, slot_id: a.slotSegId, d: a.onDate, pti_version_id: ptiA });
    });
    it('200 no retry idêntico (nada duplica)', async () => {
      const igual = body(occA, ptiA);
      const first = await http.get(`/api/workers/me/daily-report-scales`, as(a.authUid));
      expect(first.status).toBe(200);
      const original = (await pool.query(`SELECT device_submitted_at, app_version, narrative_source FROM daily_reports WHERE id = $1`, [id])).rows[0];
      const r = await put(a.authUid, id, { ...igual, deviceSubmittedAt: original.device_submitted_at.toISOString(), appVersion: original.app_version, narrativeSource: original.narrative_source });
      expect([r.status, r.data]).toEqual([200, { id }]);
      expect(Number((await pool.query(`SELECT count(*) AS n FROM daily_reports WHERE worker_id = $1`, [a.workerId])).rows[0].n)).toBe(1);
    });
    it('409 daily_report_conflict: mesmo id, narrativa diferente', async () => {
      const r = await put(a.authUid, id, { ...body(occA, ptiA), narrative: `${ESPIA} outra` });
      expect([r.status, r.data.code]).toEqual([409, 'daily_report_conflict']);
      expect(JSON.stringify(r.data)).not.toContain(ESPIA);
    });
    it('409 daily_report_exists: outro id para a mesma guarda', async () => {
      const r = await put(a.authUid, uuidv4(), body(occA, ptiA));
      expect([r.status, r.data.code]).toEqual([409, 'daily_report_exists']);
    });
  });

  describe('PUT — os 9 códigos 422 (corpo nunca ecoa narrativa nem respostas)', () => {
    const codeOf = async (occ: string, pti: string | null, over: Record<string, unknown> = {}) => {
      const r = await put(b.authUid, uuidv4(), body(occ, pti, over));
      expect(JSON.stringify(r.data)).not.toContain(ESPIA);
      return [r.status, r.data.code];
    };
    it('occurrence_unknown: guarda inexistente e guarda de OUTRO prestador', async () => {
      expect(await codeOf(uuidv4(), ptiB)).toEqual([422, 'occurrence_unknown']);
      expect(await codeOf(occA, ptiB)).toEqual([422, 'occurrence_unknown']);
    });
    it('daily_report_window_closed: guarda de 2 semanas atrás (prazo + 7 dias vencido)', async () => {
      expect(await codeOf(occBClosed, ptiB)).toEqual([422, 'daily_report_window_closed']);
    });
    it('R-19: com PTI vigente o servidor decide; versão inexistente ou de OUTRO serviço → 409 retentável daily_report_template_outdated (não 422)', async () => {
      expect(await codeOf(occB, uuidv4())).toEqual([409, 'daily_report_template_outdated']);
      expect(await codeOf(occB, ptiOutroServico)).toEqual([409, 'daily_report_template_outdated']);
    });
    it('pti_version_mismatch pela vigência: PTI ANULADO e PTI VENCIDO (endDate < data) não valem; sem vigente, só relato (null) passa', async () => {
      const tenta = async (g: Guarda, occ: string, pti: string | null, answers: unknown[]) => {
        const r = await put(g.authUid, uuidv4(), body(occ, pti, { answers }));
        expect(JSON.stringify(r.data)).not.toContain(ESPIA);
        return [r.status, r.data.code];
      };
      expect(await tenta(anul, occAnul, ptiAnulada, answersOk())).toEqual([422, 'pti_version_mismatch']);
      expect(await tenta(venc, occVenc, ptiVencida, answersOk())).toEqual([422, 'pti_version_mismatch']);
      expect((await tenta(anul, occAnul, null, []))[0]).toBe(201); // controle: sem vigente, relato puro é aceito
      expect((await tenta(venc, occVenc, null, []))[0]).toBe(201);
    });
    it('R-19 (revoga o DC-4 com PTI vigente): ptiVersionId null com PTI VIGENTE → 409 daily_report_template_outdated e nada gravado', async () => {
      const r = await put(dd.authUid, uuidv4(), body(occDd, null, { answers: [] }));
      expect([r.status, r.data.code]).toEqual([409, 'daily_report_template_outdated']);
      expect(Number((await pool.query(`SELECT count(*) AS n FROM daily_reports WHERE worker_id = $1`, [dd.workerId])).rows[0].n)).toBe(0);
    });
    it('item_not_in_pti: objetivo OM, objetivo legado e atividade fora do PTI', async () => {
      expect(await codeOf(occB, ptiB, { answers: [...answersOk(), { objectiveId: cat.objOm, scaleCode: 'OM', optionCode: 'x' }] })).toEqual([422, 'item_not_in_pti']);
      expect(await codeOf(occB, ptiB, { answers: [...answersOk(), { objectiveId: cat.objSemPergunta, scaleCode: 'SN', optionCode: 'si' }] })).toEqual([422, 'item_not_in_pti']);
      expect(await codeOf(occB, null)).toEqual([409, 'daily_report_template_outdated']); // R-19: null com PTI vigente é molde desatualizado, antes de olhar as respostas
    });
    it('scale_mismatch, option_unknown, reason_required, reason_not_allowed', async () => {
      const trocar = (i: number, over: Record<string, unknown>) => answersOk().map((x, k) => (k === i ? { ...x, ...over } : x));
      expect(await codeOf(occB, ptiB, { answers: trocar(1, { scaleCode: 'AUT' }) })).toEqual([422, 'scale_mismatch']);
      expect(await codeOf(occB, ptiB, { answers: trocar(1, { optionCode: 'talvez' }) })).toEqual([422, 'option_unknown']);
      expect(await codeOf(occB, ptiB, { answers: trocar(0, { reasonCode: undefined }) })).toEqual([422, 'reason_required']);
      expect(await codeOf(occB, ptiB, { answers: trocar(0, { optionCode: 'solo' }) })).toEqual([422, 'reason_not_allowed']);
    });
    it('objective_answer_missing: objetivo do molde sem resposta (DC-8)', async () => {
      expect(await codeOf(occB, ptiB, { answers: answersOk().slice(0, 2) })).toEqual([422, 'objective_answer_missing']);
    });
    it('controle positivo: o MESMO corpo válido passa (os 422 acima são pela regra, não por corpo quebrado) e DC-4 aceita só relatório', async () => {
      expect((await put(b.authUid, uuidv4(), body(occB, ptiB))).status).toBe(201);
      const c = await semearGuarda(pool, `${TAG}-c`);
      const r = await put(c.authUid, uuidv4(), body(occurrenceIdOf(c.slotSegId, c.onDate, c.workerId), null, { answers: [] }));
      expect(r.status).toBe(201);
      expect((await pool.query(`SELECT pti_version_id FROM daily_reports WHERE worker_id = $1`, [c.workerId])).rows[0].pti_version_id).toBeNull();
    });
  });

  describe('PUT — presença (emenda 077, attendance FAKE no stub)', () => {
    let p: Guarda;
    let ptiP: string;
    let occP: string;
    beforeAll(async () => {
      p = await semearGuarda(pool, `${TAG}-presenca`);
      const itens = { objectiveIds: [cat.objAut, cat.objSn, cat.objCnt, cat.objOm, cat.objSemPergunta], activityIds: [cat.actSn, cat.actSemEscala] };
      ptiP = await inserirPti(pool, { patientId: p.patientId, serviceId: p.serviceId, start: '2026-01-01', end: '2027-12-31', ...itens });
      occP = occurrenceIdOf(p.slotSegId, p.onDate, p.workerId);
    });
    const informes = async () => Number((await pool.query(`SELECT count(*) AS n FROM daily_reports WHERE worker_id = $1`, [p.workerId])).rows[0].n);

    it('presença ABERTA (e NONE) → 409 daily_report_presence_open, nada gravado; o stub recebeu o lookup da guarda', async () => {
      await setPresence(occP, 'OPEN');
      const aberta = await put(p.authUid, uuidv4(), body(occP, ptiP));
      expect([aberta.status, aberta.data.code]).toEqual([409, 'daily_report_presence_open']);
      await setPresence(occP, 'NONE');
      const sem = await put(p.authUid, uuidv4(), body(occP, ptiP));
      expect([sem.status, sem.data.code]).toEqual([409, 'daily_report_presence_open']);
      expect(await informes()).toBe(0);
      const reqs = (await axios.get(`${ATTENDANCE_STUB_URL}/_requests`)).data as Array<{ occurrence_ids: string[]; auth: boolean }>;
      const meus = reqs.filter((r) => r.occurrence_ids.includes(occP));
      expect(meus.length).toBeGreaterThanOrEqual(2);
      expect(meus.every((r) => r.auth === false)).toBe(true); // modo ATTENDANCE_AUTH=none: sem ID token
    });

    it('presença FECHADA → 201 (controle positivo: o MESMO corpo que acabou de dar 409)', async () => {
      await setPresence(occP, 'CLOSED_DECLARED');
      const r = await put(p.authUid, uuidv4(), body(occP, ptiP));
      expect(r.status).toBe(201);
      expect(await informes()).toBe(1);
    });
  });

  describe('log (CA-5)', () => {
    it('0 ocorrências de NARRATIVA-ESPIA-092 no log da API depois de 201/200/400/409/422; controle positivo: o reportId aceito aparece (≥ 1)', async () => {
      const log = apiLog();
      const aceito = (await pool.query<{ id: string }>(`SELECT id FROM daily_reports WHERE worker_id = $1`, [a.workerId])).rows[0].id;
      expect(count(log, aceito)).toBeGreaterThanOrEqual(1); // controle: o captador enxerga o que a API escreve
      expect(count(log, 'daily_report_received')).toBeGreaterThanOrEqual(1);
      expect(count(log, ESPIA)).toBe(0);
    });
  });
});

/**
 * 599 (change reporte-diario-pendente-om-cifra, T014) — relato CIFRADO, replay e KMS fora, pela borda HTTP: Express real + controller e repositório REAIS
 * + supertest + Postgres da stack; só o KMS é um espião controlável (o resto do processo da API não deixa o teste fazer o KMS falhar) e a presença é fixada em CLOSED.
 * Texto de teste: "Prueba automática QA, sin datos reales." + marcador `NARRATIVA-ESPIA-599`; marcador do ciphertext: `CIFRADO-ESPIA`.
 */
describe('informe — relato cifrado, replay e KMS fora (599) @integration', () => {
  const TAG_K = `${TAG}-kms`;
  const TEXTO = 'Prueba automática QA, sin datos reales. NARRATIVA-ESPIA-599';
  const FIXO_EM = '2026-11-20T20:00:00.000Z';

  /** KMS espião: cifra com o marcador `CIFRADO-ESPIA|` (≠ texto), conta chamadas e falha sob comando. */
  class KmsEspiao extends KMSEncryptionService {
    encrypts = 0;
    decrypts = 0;
    modo: 'ok' | 'encrypt_lanca' | 'encrypt_null' | 'decrypt_lanca' = 'ok';
    async encrypt(t: string | null | undefined): Promise<string | null> {
      this.encrypts += 1;
      if (this.modo === 'encrypt_lanca') throw new Error(`KMS fora ${TEXTO}`);
      if (this.modo === 'encrypt_null') return null;
      return t ? `CIFRADO-ESPIA|${Buffer.from(t, 'utf8').toString('base64')}` : null;
    }
    async decrypt(c: string | null | undefined): Promise<string> {
      this.decrypts += 1;
      if (this.modo === 'decrypt_lanca') throw new Error(`KMS fora ${c}`);
      return c ? Buffer.from(c.split('|')[1], 'base64').toString('utf8') : '';
    }
  }

  let pool: Pool;
  let cat: CatalogoItens;
  let kms: KmsEspiao;
  let app: express.Express;
  let k: Guarda;
  let ptiK: string;
  let occK: string;
  let l: Guarda;
  let ptiL: string;
  let occL: string;

  const answers = () => [
    { objectiveId: cat.objAut, scaleCode: 'AUT', optionCode: 'no_lo_hizo', reasonCode: 'rechazo' },
    { objectiveId: cat.objSn, scaleCode: 'SN', optionCode: 'si' },
    { objectiveId: cat.objCnt, scaleCode: 'CNT', countValue: 3 },
    { activityId: cat.actSn, scaleCode: 'SN', optionCode: 'no' },
  ];
  const corpo = (occurrenceId: string, ptiVersionId: string, over: Record<string, unknown> = {}) => ({
    occurrenceId, ptiVersionId, narrative: TEXTO, narrativeSource: 'TYPED', deviceSubmittedAt: FIXO_EM, appVersion: '1.0.0', answers: answers(), ...over,
  });
  const putK = (uid: string, id: string, b: unknown) => request(app).put(`/api/workers/me/daily-reports/${id}`).set('x-uid', uid).send(b as object);
  const linhas = async (workerId: string) => (await pool.query(`SELECT id, narrative, narrative_encrypted FROM daily_reports WHERE worker_id = $1`, [workerId])).rows;

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 3 });
    await limparGuarda(pool, TAG_K);
    cat = await catalogoItens(pool);
    const itens = { objectiveIds: [cat.objAut, cat.objSn, cat.objCnt], activityIds: [cat.actSn] };
    k = await semearGuarda(pool, `${TAG_K}-k`);
    ptiK = await inserirPti(pool, { patientId: k.patientId, serviceId: k.serviceId, start: '2026-01-01', end: '2027-12-31', ...itens });
    occK = occurrenceIdOf(k.slotSegId, k.onDate, k.workerId);
    l = await semearGuarda(pool, `${TAG_K}-l`);
    ptiL = await inserirPti(pool, { patientId: l.patientId, serviceId: l.serviceId, start: '2026-01-01', end: '2027-12-31', ...itens });
    occL = occurrenceIdOf(l.slotSegId, l.onDate, l.workerId);

    kms = new KmsEspiao();
    const submit = new SubmitDailyReportUseCase(new PgDailyReportRepository(pool, kms), { statusOf: async () => 'CLOSED' });
    const ctrl = new WorkerDailyReportMeController({} as never, {} as never, submit);
    app = express();
    app.use(express.json());
    app.put('/api/workers/me/daily-reports/:reportId', (req, res) => {
      (req as unknown as { user: { uid: string } }).user = { uid: String(req.headers['x-uid']) };
      void ctrl.put(req, res);
    });
  });
  afterAll(async () => {
    await limparGuarda(pool, TAG_K);
    await pool.end();
  });
  beforeEach(() => { kms.modo = 'ok'; kms.encrypts = 0; kms.decrypts = 0; });

  it.each(['encrypt_lanca', 'encrypt_null'] as const)('KMS fora no PUT novo (%s) → 503 UPSTREAM_UNAVAILABLE (retentável, nunca 500), nada gravado, sem texto no corpo', async (modo) => {
    kms.modo = modo;
    const r = await putK(k.authUid, uuidv4(), corpo(occK, ptiK));
    expect([r.status, r.body]).toEqual([503, { code: 'UPSTREAM_UNAVAILABLE' }]);
    expect(JSON.stringify(r.body)).not.toContain('NARRATIVA-ESPIA-599');
    expect(await linhas(k.workerId)).toHaveLength(0);
  });

  const idK = uuidv4();
  it('PUT novo → 201: encrypt ×1, a coluna gravada é o retorno do espião (≠ texto) e a coluna em claro fica NULL', async () => {
    const r = await putK(k.authUid, idK, corpo(occK, ptiK));
    expect(r.status).toBe(201);
    expect(kms.encrypts).toBe(1);
    const [row] = await linhas(k.workerId);
    expect(row.narrative).toBeNull();
    expect(row.narrative_encrypted).toMatch(/^CIFRADO-ESPIA\|/);
    expect(row.narrative_encrypted).not.toContain('NARRATIVA-ESPIA-599');
  });

  it('replay: mesmo `id` e mesmo corpo → 200 (o texto decifrado é o recebido; decrypt ≥ 1) e nada novo é gravado', async () => {
    const r = await putK(k.authUid, idK, corpo(occK, ptiK));
    expect(r.status).toBe(200);
    expect(kms.decrypts).toBeGreaterThanOrEqual(1);
    expect(await linhas(k.workerId)).toHaveLength(1);
  });

  it('mesmo `id` e texto diferente → 409 daily_report_conflict, sem eco do texto', async () => {
    const r = await putK(k.authUid, idK, corpo(occK, ptiK, { narrative: `${TEXTO} outra` }));
    expect([r.status, r.body.code]).toEqual([409, 'daily_report_conflict']);
    expect(JSON.stringify(r.body)).not.toContain('NARRATIVA-ESPIA-599');
  });

  it('KMS lançando na decifra do replay → 503 UPSTREAM_UNAVAILABLE (retentável), nunca 500; o corpo não carrega texto nem ciphertext', async () => {
    kms.modo = 'decrypt_lanca';
    const r = await putK(k.authUid, idK, corpo(occK, ptiK));
    expect([r.status, r.body]).toEqual([503, { code: 'UPSTREAM_UNAVAILABLE' }]);
    expect(JSON.stringify(r.body)).not.toMatch(/NARRATIVA-ESPIA-599|CIFRADO-ESPIA/);
  });

  describe('linha LEGADA (em claro, inserida com o trigger 599 desabilitado pelo dono do teste)', () => {
    const idL = uuidv4();
    beforeAll(async () => {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query(`ALTER TABLE daily_reports DISABLE TRIGGER trg_599_narrative_so_cifrada`);
        await c.query(
          `INSERT INTO daily_reports (id, worker_id, slot_id, on_date, pti_version_id, narrative, narrative_source, device_submitted_at, app_version)
           VALUES ($1, $2, $3, $4, $5, $6, 'TYPED', $7, '1.0.0')`, [idL, l.workerId, l.slotSegId, l.onDate, ptiL, TEXTO, FIXO_EM]);
        await c.query(`ALTER TABLE daily_reports ENABLE TRIGGER trg_599_narrative_so_cifrada`);
        for (const a of answers()) {
          await c.query(
            `INSERT INTO daily_report_answers (report_id, objective_id, activity_id, scale_code, option_code, count_value, reason_code) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [idL, a.objectiveId ?? null, a.activityId ?? null, a.scaleCode, (a as { optionCode?: string }).optionCode ?? null, (a as { countValue?: number }).countValue ?? null, (a as { reasonCode?: string }).reasonCode ?? null]);
        }
        await c.query('COMMIT');
      } catch (e) {
        await c.query('ROLLBACK');
        throw e;
      } finally {
        c.release();
      }
    });

    it('replay do legado: mesmo corpo → 200 (lido em claro, KMS não é chamado); texto diferente → 409', async () => {
      const ok = await putK(l.authUid, idL, corpo(occL, ptiL));
      expect(ok.status).toBe(200);
      expect(kms.decrypts).toBe(0);
      const outro = await putK(l.authUid, idL, corpo(occL, ptiL, { narrative: `${TEXTO} outra` }));
      expect([outro.status, outro.body.code]).toEqual([409, 'daily_report_conflict']);
    });
  });
});

/**
 * F4B (T064) — "lista menor" do servidor pela borda HTTP: Express real + controller, use cases e repositório REAIS + supertest + Postgres da stack;
 * só a presença é fixada em CLOSED (o attendance é de outro serviço) e o KMS é o do processo de teste (NODE_ENV=test: passthrough base64).
 *   1. `asksReason`: "No lo hizo" com motivo ⇒ 201; sem ⇒ 422 reason_required; motivo em opção que não pede (ou motivo que a escala não tem) ⇒ 422 reason_not_allowed.
 *   2. `narrativeSource` DICTATED e MIXED ⇒ 201, e o que foi relido (fonte + relato decifrado + replay idêntico = 200) é igual ao enviado.
 *   3. PTI por CID com `diagnosis_plans` SEM item (Passo 0, `evidencias/f4b-passo0.txt`): o `[]` literal o banco recusa; o bloco vazio dá molde "só relato"
 *      (ptiVersionId preenchido, 0 perguntas, DC-4) e o PUT com `answers: []` é 201. Nenhum código de produção mudou por causa deste caso.
 */
describe('informe — lista menor do servidor: asksReason, DICTATED/MIXED e plano por CID vazio (F4B) @integration', () => {
  const TAG_L = `${TAG}-lm`;
  const TEXTO_L = 'Prueba automática QA, sin datos reales. NARRATIVA-ESPIA-4B-LM';
  const FIXO_EM = '2026-11-20T20:00:00.000Z';
  let pool: Pool;
  let cat: CatalogoItens;
  let app: express.Express;
  const guardas: Record<string, { g: Guarda; pti: string; occ: string }> = {};

  const answersL = (over: Record<string, unknown> = {}) => [
    { objectiveId: cat.objAut, scaleCode: 'AUT', optionCode: 'no_lo_hizo', reasonCode: 'rechazo', ...over },
    { objectiveId: cat.objSn, scaleCode: 'SN', optionCode: 'si' },
    { objectiveId: cat.objCnt, scaleCode: 'CNT', countValue: 3 },
  ];
  const corpoL = (k: string, over: Record<string, unknown> = {}) => ({
    occurrenceId: guardas[k].occ, ptiVersionId: guardas[k].pti, narrative: TEXTO_L, narrativeSource: 'TYPED', deviceSubmittedAt: FIXO_EM, appVersion: '1.0.0', answers: answersL(), ...over,
  });
  const putL = (k: string, id: string, b: unknown) => request(app).put(`/api/workers/me/daily-reports/${id}`).set('x-uid', guardas[k].g.authUid).send(b as object);
  const moldeL = (k: string) => request(app).get(`/api/workers/me/daily-report-templates?from=${guardas[k].g.onDate}&to=${guardas[k].g.onDate}`).set('x-uid', guardas[k].g.authUid);
  const informes = async (k: string): Promise<number> => Number((await pool.query(`SELECT count(*) AS n FROM daily_reports WHERE worker_id = $1`, [guardas[k].g.workerId])).rows[0].n);

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 3 });
    await limparGuarda(pool, TAG_L);
    cat = await catalogoItens(pool);
    const itens = { objectiveIds: [cat.objAut, cat.objSn, cat.objCnt], activityIds: [cat.actSn] };
    for (const k of ['motivo422', 'motivo201', 'ditado', 'misto', 'vazio']) {
      const g = await semearGuarda(pool, `${TAG_L}-${k}`);
      const pti = k === 'vazio'
        ? (await pool.query<{ id: string }>(
          `INSERT INTO patient_therapeutic_projects (patient_id, major, minor, contracted_service_id, diagnoses, clinical_context, general_objective, specific_objectives, activities,
             diagnosis_plans, pathology_types, start_date, end_date, created_by)
           VALUES ($1, 1, 0, $2, '[{"uri":"u1","code":"6A23","title":"Sintético"}]', 'contexto sintético', 'objetivo sintético', '[]', '[]',
             '[{"diagnosisUri":"u1","categoryCode":null,"objectives":[],"activities":[]}]', '[{"id":"x","label":"sintético"}]', '2026-01-01', '2027-12-31', 'e2e-4b') RETURNING id`,
          [g.patientId, g.serviceId])).rows[0].id
        : await inserirPti(pool, { patientId: g.patientId, serviceId: g.serviceId, start: '2026-01-01', end: '2027-12-31', ...itens });
      guardas[k] = { g, pti, occ: occurrenceIdOf(g.slotSegId, g.onDate, g.workerId) };
    }
    const repo = new PgDailyReportRepository(pool, new KMSEncryptionService());
    const ctrl = new WorkerDailyReportMeController({} as never, new GetReportTemplatesUseCase(repo), new SubmitDailyReportUseCase(repo, { statusOf: async () => 'CLOSED' }));
    app = express();
    app.use(express.json());
    const comUsuario = (h: (req: express.Request, res: express.Response) => Promise<void>) => (req: express.Request, res: express.Response): void => {
      (req as unknown as { user: { uid: string } }).user = { uid: String(req.headers['x-uid']) };
      void h(req, res);
    };
    app.put('/api/workers/me/daily-reports/:reportId', comUsuario((q, r) => ctrl.put(q, r)));
    app.get('/api/workers/me/daily-report-templates', comUsuario((q, r) => ctrl.getTemplates(q, r)));
  });
  afterAll(async () => {
    await limparGuarda(pool, TAG_L);
    await pool.end();
  });

  describe('asksReason', () => {
    it('"No lo hizo" SEM motivo → 422 reason_required; nada gravado', async () => {
      const r = await putL('motivo422', uuidv4(), corpoL('motivo422', { answers: answersL({ reasonCode: undefined }) }));
      expect([r.status, r.body.code]).toEqual([422, 'reason_required']);
      expect(JSON.stringify(r.body)).not.toContain('NARRATIVA-ESPIA-4B-LM');
      expect(await informes('motivo422')).toBe(0);
    });
    it('motivo em opção que NÃO pede ("solo") → 422 reason_not_allowed; motivo que a escala não tem, em "No lo hizo" → 422 reason_not_allowed', async () => {
      const comSolo = await putL('motivo422', uuidv4(), corpoL('motivo422', { answers: answersL({ optionCode: 'solo' }) }));
      expect([comSolo.status, comSolo.body.code]).toEqual([422, 'reason_not_allowed']);
      const inexistente = await putL('motivo422', uuidv4(), corpoL('motivo422', { answers: answersL({ reasonCode: 'motivo_que_nao_existe' }) }));
      expect([inexistente.status, inexistente.body.code]).toEqual([422, 'reason_not_allowed']);
      expect(await informes('motivo422')).toBe(0);
    });
    it('"No lo hizo" COM motivo da escala → 201 (controle positivo dos 422 acima) e o banco guarda opção e motivo', async () => {
      const r = await putL('motivo201', uuidv4(), corpoL('motivo201'));
      expect(r.status).toBe(201);
      const row = (await pool.query(`SELECT option_code, reason_code FROM daily_report_answers a JOIN daily_reports r ON r.id = a.report_id WHERE r.worker_id = $1 AND a.scale_code = 'AUT'`, [guardas.motivo201.g.workerId])).rows[0];
      expect(row).toEqual({ option_code: 'no_lo_hizo', reason_code: 'rechazo' });
    });
  });

  describe('narrativeSource DICTATED e MIXED', () => {
    it.each([['ditado', 'DICTATED'], ['misto', 'MIXED']] as const)('%s: %s ⇒ 201, a fonte e o relato relidos são os enviados e o replay idêntico dá 200 (nada duplica)', async (k, fonte) => {
      const id = uuidv4();
      const corpo = corpoL(k, { narrativeSource: fonte });
      const r = await putL(k, id, corpo);
      expect([r.status, r.body]).toEqual([201, { id }]);
      const row = (await pool.query(`SELECT narrative_source, narrative, narrative_encrypted FROM daily_reports WHERE id = $1`, [id])).rows[0];
      expect(row.narrative_source).toBe(fonte);
      expect(row.narrative).toBeNull();
      expect(Buffer.from(row.narrative_encrypted, 'base64').toString('utf8')).toBe(TEXTO_L);
      const replay = await putL(k, id, corpo);
      expect([replay.status, replay.body]).toEqual([200, { id }]);
      expect(await informes(k)).toBe(1);
      const outraFonte = await putL(k, id, corpoL(k, { narrativeSource: fonte === 'MIXED' ? 'DICTATED' : 'MIXED' }));
      expect([outraFonte.status, outraFonte.body.code]).toEqual([409, 'daily_report_conflict']);
    });
    it('fonte fora da lista → 400 com só o caminho', async () => {
      const r = await putL('motivo422', uuidv4(), corpoL('motivo422', { narrativeSource: 'AUDIO' }));
      expect([r.status, r.body.details]).toEqual([400, ['narrativeSource']]);
    });
  });

  describe('PTI por CID com `diagnosis_plans` sem item (Passo 0)', () => {
    it('o `[]` literal é recusado pelo banco (diagnoses exige ≥ 1 e um plano por diagnóstico): o estado é inalcançável', async () => {
      const g = guardas.vazio.g;
      await expect(pool.query(
        `INSERT INTO patient_therapeutic_projects (patient_id, major, minor, contracted_service_id, diagnoses, clinical_context, general_objective, specific_objectives, activities,
           diagnosis_plans, pathology_types, start_date, end_date, created_by)
         VALUES ($1, 9, 0, $2, '[]', 'c', 'o', '[]', '[]', '[]', '[{"id":"x","label":"s"}]', '2026-01-01', '2027-12-31', 'e2e-4b')`, [g.patientId, g.serviceId],
      )).rejects.toMatchObject({ constraint: 'ptp_diagnoses_lista' });
    });
    it('bloco sem objetivo nem atividade → molde "só relato": 200, ptiVersionId PREENCHIDO, 0 perguntas (DC-4); sem erro nem pergunta inventada', async () => {
      const r = await moldeL('vazio');
      expect(r.status).toBe(200);
      expect(r.body.items).toHaveLength(1);
      expect(r.body.items[0]).toMatchObject({ occurrenceId: guardas.vazio.occ, ptiVersionId: guardas.vazio.pti, objectives: [], activities: [] });
    });
    it('PUT só com relato nessa versão → 201 (e um item inventado → 422 item_not_in_pti)', async () => {
      const inventado = await putL('vazio', uuidv4(), corpoL('vazio', { answers: [{ objectiveId: cat.objSn, scaleCode: 'SN', optionCode: 'si' }] }));
      expect([inventado.status, inventado.body.code]).toEqual([422, 'item_not_in_pti']);
      const r = await putL('vazio', uuidv4(), corpoL('vazio', { answers: [] }));
      expect(r.status).toBe(201);
      expect((await pool.query(`SELECT pti_version_id FROM daily_reports WHERE worker_id = $1`, [guardas.vazio.g.workerId])).rows[0].pti_version_id).toBe(guardas.vazio.pti);
    });
  });
});


/**
 * Spec 133 B4 — what the patient plan reads from the template, over the real HTTP route: two caregivers, each one with her own shifts only, the
 * exact fields that go out, and the access trail (one line per patient delivered). Synthetic data; the clinical markers are plain words.
 */
describe('templates for the patient plan (133 B4) @integration', () => {
  const TAG_P = `${TAG}-plan`;
  const MARKERS = { diagnosis: 'MARKER_DIAGNOSIS', clinicalContext: 'MARKER_CONTEXT', generalObjective: 'MARKER_OBJECTIVE' };
  const BIRTH_DATE = '1950-01-10';
  let pool: Pool;
  let cat: CatalogoItens;
  let ana: Guarda;
  let bea: Guarda;
  let noProject: Guarda;
  let nextMonday: string;
  let coveredMonday: string; // Ana's own allocation is over by then; she covers Bea's shift

  type Item = Record<string, unknown> & { occurrenceId: string };
  const templates = (uid: string, from: string, to: string): Promise<AxiosResponse> => http.get(`/api/workers/me/daily-report-templates?from=${from}&to=${to}`, as(uid));
  const occurrences = (r: AxiosResponse): string[] => {
    expect(r.status).toBe(200);
    return (r.data.items as Item[]).map((i) => i.occurrenceId).sort();
  };
  const occ = (g: Guarda, onDate: string, workerId = g.workerId) => occurrenceIdOf(g.slotSegId, onDate, workerId);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

  /** Patients in the trail of `uid`. The line is written after the response, so wait for `expected` and then a little more, to catch extra ones. */
  async function trailOf(uid: string, expected: number): Promise<string[]> {
    const read = async () => (await pool.query<{ resource_id: string }>(
      `SELECT resource_id FROM resource_access_log WHERE operator_uid = $1 AND operator_role = 'worker' AND resource_type = 'patient' AND action = 'worker_sync_plan' AND origin = 'system'`, [uid],
    )).rows.map((r) => r.resource_id).sort();
    for (let i = 0; i < 50 && (await read()).length < expected; i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
    await settle();
    return read();
  }
  const clearTrail = () => pool.query(`DELETE FROM resource_access_log WHERE operator_uid LIKE $1`, [`${TAG_P}%`]);

  async function newWorker(name: string, status: string, mergedInto: string | null = null): Promise<string> {
    const uid = `${TAG_P}-${name}`;
    await pool.query(`INSERT INTO workers (auth_uid, email, country, status, occupation, merged_into_id) VALUES ($1, $2, 'AR', $3, 'AT', $4)`, [uid, `${uid}@e2e.local`, status, mergedInto]);
    return uid;
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 3 });
    await limparGuarda(pool, TAG_P);
    cat = await catalogoItens(pool);
    const project = { start: '2026-01-01', end: '2027-12-31', objectiveIds: [cat.objSn], activityIds: [cat.actSn, cat.actOm], markers: MARKERS };
    ana = await semearGuarda(pool, `${TAG_P}-ana`);
    bea = await semearGuarda(pool, `${TAG_P}-bea`);
    noProject = await semearGuarda(pool, `${TAG_P}-none`);
    for (const g of [ana, bea]) await inserirPti(pool, { patientId: g.patientId, serviceId: g.serviceId, ...project });
    await pool.query(`UPDATE patients SET birth_date = $2 WHERE id = $1`, [ana.patientId, BIRTH_DATE]);
    await pool.query(`UPDATE patient_contracted_services SET required_professions = '{AT}' WHERE id = $1`, [ana.serviceId]);
    nextMonday = await somaDias(pool, ana.onDate, 7);
    coveredMonday = await somaDias(pool, ana.onDate, 14);
    await pool.query(`UPDATE patient_itinerary_assignment SET valid_to = $2::date WHERE id = $1`, [ana.segAllocations[0], nextMonday]);
    const substitutionRequest = await seedRequestForAssignment(pool, bea.segAllocations[0], { createdBy: TAG_P });
    const application = await pool.query<{ id: string }>(
      `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'QUICK_RESPONSE_TEAM', 'manual') RETURNING id`, [ana.workerId, bea.vacancyId]);
    await pool.query(
      `INSERT INTO patient_itinerary_absence (assignment_id, on_date, substitute_worker_id, substitute_application_id, created_by, updated_by, request_id) VALUES ($1, $2::date, $3, $4, $5, $5, $6)`,
      [bea.segAllocations[0], coveredMonday, ana.workerId, application.rows[0].id, TAG_P, substitutionRequest]);
  });
  beforeEach(clearTrail);
  afterAll(async () => {
    await clearTrail();
    await limparGuarda(pool, TAG_P);
    await pool.end();
  });

  it('each caregiver gets only her own shifts; after her allocation ends, Ana gets only the shift she covers, and the absent holder loses it', async () => {
    expect(occurrences(await templates(ana.authUid, ana.onDate, nextMonday))).toEqual([occ(ana, ana.onDate), occ(ana, nextMonday)].sort());
    expect(occurrences(await templates(bea.authUid, ana.onDate, nextMonday))).toEqual([occ(bea, ana.onDate), occ(bea, nextMonday)].sort());
    expect(occurrences(await templates(ana.authUid, coveredMonday, coveredMonday))).toEqual([occ(bea, coveredMonday, ana.workerId)]);
    expect(occurrences(await templates(bea.authUid, coveredMonday, coveredMonday))).toEqual([]);
  });

  it('the second window of the app (today+8 to today+14) answers 200', async () => {
    const r = await templates(noProject.authUid, await somaDias(pool, noProject.hoje, 8), await somaDias(pool, noProject.hoje, 14));
    expect(occurrences(r)).toHaveLength(1);
  });

  it('the item has exactly the contract fields; no clinical marker, birth date or patient id in the body', async () => {
    const r = await templates(ana.authUid, ana.onDate, ana.onDate);
    expect(r.status).toBe(200);
    expect(Object.keys(r.data)).toEqual(['items']);
    const [item] = r.data.items;
    expect(Object.keys(item).sort()).toEqual(
      ['acceptUntil', 'activities', 'ageRange', 'dueAt', 'objectives', 'occurrenceId', 'ptiVersionId', 'requiredProfessions', 'serviceCode', 'unaskedActivities']);
    expect(item.activities.map((x: { id: string }) => x.id)).toEqual([cat.actSn]);
    expect(item.unaskedActivities).toEqual([{ id: cat.actOm, title: expect.any(String), frequency: item.unaskedActivities[0].frequency }]);
    expect(item.serviceCode).toBe('AT');
    expect(item.requiredProfessions).toEqual(['AT']);
    expect(Object.keys(item.ageRange).sort()).toEqual(['max', 'min']);
    expect(item.ageRange.max).toBe(item.ageRange.min + 9);
    const wire = JSON.stringify(r.data);
    for (const hidden of [...Object.values(MARKERS), BIRTH_DATE, ana.patientId]) expect(wire).not.toContain(hidden);
  });

  it('no project, no birth date and no profession: empty lists and nulls, and nothing in the trail', async () => {
    const r = await templates(noProject.authUid, noProject.onDate, noProject.onDate);
    expect(r.data.items).toEqual([expect.objectContaining({
      ptiVersionId: null, activities: [], unaskedActivities: [], serviceCode: 'AT', requiredProfessions: null, ageRange: null,
    })]);
    expect(await trailOf(noProject.authUid, 0)).toEqual([]);
  });

  it('trail: two shifts of one patient, one line; two patients, two lines', async () => {
    expect((await templates(ana.authUid, ana.onDate, nextMonday)).data.items).toHaveLength(2);
    expect(await trailOf(ana.authUid, 1)).toEqual([ana.patientId]);
    await clearTrail();
    expect((await templates(ana.authUid, nextMonday, coveredMonday)).data.items).toHaveLength(2);
    expect(await trailOf(ana.authUid, 2)).toEqual([ana.patientId, bea.patientId].sort());
  });

  it('a merged account reads through the surviving record', async () => {
    const absorbed = await newWorker('absorbed', 'REGISTERED', ana.workerId);
    // the real merge unifies the login too, or the route policy refuses it
    for (const uid of [absorbed, ana.authUid]) await pool.query(`SELECT iam.ensure_person('firebase', $1)`, [uid]);
    await pool.query(`SELECT iam.merge_person($1, $2, NULL)`, [absorbed, ana.authUid]);
    expect(occurrences(await templates(absorbed, ana.onDate, ana.onDate))).toEqual([occ(ana, ana.onDate)]);
    // the line is written after the response: wait for it here, or it lands in the next case, which expects an empty trail
    expect(await trailOf(absorbed, 1)).toEqual([ana.patientId]);
  });

  it('401 without a token, 403 for a disabled account, 400 for an invalid window: nothing in the trail', async () => {
    const disabled = await newWorker('disabled', 'DISABLED');
    expect((await http.get(`/api/workers/me/daily-report-templates?from=${ana.onDate}&to=${ana.onDate}`)).status).toBe(401);
    const refused = await templates(disabled, ana.onDate, ana.onDate);
    expect([refused.status, refused.data.code]).toEqual([403, 'ACCOUNT_INACTIVE']);
    expect((await templates(ana.authUid, nextMonday, ana.onDate)).status).toBe(400);
    await settle();
    expect((await pool.query(`SELECT 1 FROM resource_access_log WHERE operator_uid LIKE $1`, [`${TAG_P}%`])).rowCount).toBe(0);
  });

  it('a failure to write the trail does not change the response, and the log carries neither the patient nor a clinical marker', async () => {
    const boom = 'e2e133_b4_trail_boom';
    await pool.query(`CREATE OR REPLACE FUNCTION ${boom}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '${boom}'; END $$`);
    await pool.query(`CREATE TRIGGER ${boom} BEFORE INSERT ON resource_access_log FOR EACH ROW WHEN (NEW.operator_uid = '${bea.authUid}') EXECUTE FUNCTION ${boom}()`);
    try {
      expect(occurrences(await templates(bea.authUid, bea.onDate, bea.onDate))).toEqual([occ(bea, bea.onDate)]);
      expect(await trailOf(bea.authUid, 0)).toEqual([]);
    } finally {
      await pool.query(`DROP FUNCTION ${boom}() CASCADE`);
    }
    const log = apiLog();
    expect(count(log, boom)).toBeGreaterThanOrEqual(1); // control: the write was attempted and the log is readable
    for (const hidden of [...Object.values(MARKERS), BIRTH_DATE, bea.patientId]) expect(count(log, hidden)).toBe(0);
  });
});
