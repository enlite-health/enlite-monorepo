/**
 * 599 (change reporte-diario-pendente-om-cifra, T016) — o texto do relato NUNCA vai ao log: PUT, leitura do painel e o caminho de falha do KMS.
 *
 * Express real + controllers e repositórios REAIS + supertest + Postgres da stack; o KMS é um espião (para poder falhar sob comando). O logger (pino) escreve
 * no fd 1/2 por `fs.writeSync`: o teste captura `fs.writeSync` (fd 1/2), `process.stdout/stderr.write` e `console.*` durante cada passo e conta o marcador.
 * Controle positivo: (a) o captador enxerga o que a API escreve (o `reportId` aceito e `daily_report_received` aparecem, ≥ 1) e enxerga o marcador quando ele
 * É logado (≥ 1); (b) a sabotagem registrada na evidência (logar o texto no controller) faz a contagem virar ≥ 1.
 * Texto de teste: "Prueba automática QA, sin datos reales." + `NARRATIVA-ESPIA-599` (relato) e `CIFRADO-ESPIA` (ciphertext). O log capturado vai para
 * `DAILY_REPORT_LOG_CAPTURE` (default: tmpdir) para o verificador contar com `grep -c`.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import request from 'supertest';
import { Pool } from 'pg';
import { v4 as uuidv4 } from 'uuid';
import { logger } from '../../src/shared/logging';
import { catalogoItens, inserirPti, semearGuarda, limparGuarda, type CatalogoItens, type Guarda } from './helpers/seedDailyReport092';
import { occurrenceIdOf } from '../../src/modules/case/infrastructure/WorkerItineraryReader';
import { PgDailyReportRepository } from '../../src/modules/case/infrastructure/PgDailyReportRepository';
import { PgDailyReportAdminReader } from '../../src/modules/case/infrastructure/PgDailyReportAdminReader';
import { SubmitDailyReportUseCase } from '../../src/modules/case/application/dailyReport/SubmitDailyReportUseCase';
import { GetPatientDailyReportsUseCase } from '../../src/modules/case/application/dailyReport/GetPatientDailyReportsUseCase';
import { WorkerDailyReportMeController } from '../../src/modules/case/interfaces/controllers/WorkerDailyReportMeController';
import { AdminDailyReportController } from '../../src/modules/case/interfaces/controllers/AdminDailyReportController';
import { KMSEncryptionService } from '../../src/shared/security/KMSEncryptionService';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const TAG = 'e2e599-log';
const ESPIA = 'NARRATIVA-ESPIA-599';
const TEXTO = `Prueba automática QA, sin datos reales. ${ESPIA}`;
const CAPTURE_FILE = process.env.DAILY_REPORT_LOG_CAPTURE || path.join(os.tmpdir(), 'daily-reports-log-capture.log');
const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

class KmsEspiao extends KMSEncryptionService {
  modo: 'ok' | 'encrypt_lanca' | 'decrypt_lanca' = 'ok';
  async encrypt(t: string | null | undefined): Promise<string | null> {
    if (this.modo === 'encrypt_lanca') throw new Error(`KMS fora ${TEXTO}`);
    return t ? `CIFRADO-ESPIA|${Buffer.from(t, 'utf8').toString('base64')}` : null;
  }
  async decrypt(c: string | null | undefined): Promise<string> {
    if (this.modo === 'decrypt_lanca') throw new Error(`KMS fora ${c}`);
    return c ? Buffer.from(c.split('|')[1], 'base64').toString('utf8') : '';
  }
}

/** Captura tudo que o processo escreve em stdout/stderr (pino via `fs.writeSync`, `process.std*.write`, `console.*`) enquanto `fn` roda. */
async function capturar(fn: () => Promise<void>): Promise<string> {
  const out: string[] = [];
  const realWriteSync = fs.writeSync;
  const writeSync = jest.spyOn(fs, 'writeSync').mockImplementation(((fd: number, data: unknown, ...rest: unknown[]) => {
    if (fd === 1 || fd === 2) out.push(String(data));
    return (realWriteSync as (...a: unknown[]) => number)(fd, data, ...rest);
  }) as never);
  const so = jest.spyOn(process.stdout, 'write').mockImplementation(((d: unknown) => { out.push(String(d)); return true; }) as never);
  const se = jest.spyOn(process.stderr, 'write').mockImplementation(((d: unknown) => { out.push(String(d)); return true; }) as never);
  const con = (['log', 'info', 'warn', 'error'] as const).map((m) => jest.spyOn(console, m).mockImplementation(((...a: unknown[]) => { out.push(a.map(String).join(' ')); }) as never));
  try {
    await fn();
  } finally {
    [writeSync, so, se, ...con].forEach((s) => s.mockRestore());
  }
  return out.join('\n');
}

describe('log (599) — o texto do relato nunca chega ao log @integration', () => {
  let pool: Pool;
  let cat: CatalogoItens;
  let kms: KmsEspiao;
  let app: express.Express;
  let g: Guarda; let pti: string; let occ: string;
  let g2: Guarda; let pti2: string; let occ2: string;
  const capturado: string[] = [];

  const answers = () => [
    { objectiveId: cat.objAut, scaleCode: 'AUT', optionCode: 'no_lo_hizo', reasonCode: 'rechazo' },
    { objectiveId: cat.objSn, scaleCode: 'SN', optionCode: 'si' },
    { objectiveId: cat.objCnt, scaleCode: 'CNT', countValue: 3 },
    { activityId: cat.actSn, scaleCode: 'SN', optionCode: 'no' },
  ];
  const corpo = (occurrenceId: string, ptiVersionId: string, over: Record<string, unknown> = {}) => ({
    occurrenceId, ptiVersionId, narrative: TEXTO, narrativeSource: 'TYPED', deviceSubmittedAt: '2026-11-20T20:00:00.000Z', appVersion: '1.0.0', answers: answers(), ...over,
  });
  const put = (uid: string, id: string, b: object) => request(app).put(`/api/workers/me/daily-reports/${id}`).set('x-uid', uid).send(b);
  const lista = (patientId: string) => request(app).get(`/api/admin/patients/${patientId}/daily-reports`);

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 3 });
    await limparGuarda(pool, TAG);
    cat = await catalogoItens(pool);
    const itens = { objectiveIds: [cat.objAut, cat.objSn, cat.objCnt], activityIds: [cat.actSn] };
    g = await semearGuarda(pool, `${TAG}-a`);
    pti = await inserirPti(pool, { patientId: g.patientId, serviceId: g.serviceId, start: '2026-01-01', end: '2027-12-31', ...itens });
    occ = occurrenceIdOf(g.slotSegId, g.onDate, g.workerId);
    g2 = await semearGuarda(pool, `${TAG}-b`);
    pti2 = await inserirPti(pool, { patientId: g2.patientId, serviceId: g2.serviceId, start: '2026-01-01', end: '2027-12-31', ...itens });
    occ2 = occurrenceIdOf(g2.slotSegId, g2.onDate, g2.workerId);

    kms = new KmsEspiao();
    const submit = new SubmitDailyReportUseCase(new PgDailyReportRepository(pool, kms), { statusOf: async () => 'CLOSED' });
    const worker = new WorkerDailyReportMeController({} as never, {} as never, submit);
    const admin = new AdminDailyReportController(new GetPatientDailyReportsUseCase(new PgDailyReportAdminReader(pool, kms)));
    app = express();
    app.use(express.json());
    app.put('/api/workers/me/daily-reports/:reportId', (req, res) => {
      (req as unknown as { user: { uid: string } }).user = { uid: String(req.headers['x-uid']) };
      void worker.put(req, res);
    });
    app.get('/api/admin/patients/:patientId/daily-reports', (req, res) => {
      (req as unknown as { permissionCells: string[] }).permissionCells = ['daily_report:read', 'daily_report_narrative:read'];
      void admin.list(req, res);
    });
  });
  afterAll(async () => {
    fs.writeFileSync(CAPTURE_FILE, capturado.join('\n'));
    await limparGuarda(pool, TAG);
    await pool.end();
  });
  beforeEach(() => { kms.modo = 'ok'; });

  it('controle do captador: o marcador LOGADO é visto (≥ 1) e o logger comum também (o zero das provas abaixo não é cegueira)', async () => {
    const log = await capturar(async () => { logger.info({ msg: 'controle_captador', t: ESPIA }); });
    expect(count(log, ESPIA)).toBeGreaterThanOrEqual(1);
  });

  describe('log', () => {
    it('PUT (201, replay 200, 409, 400): 0 ocorrências do texto; controle positivo: o reportId aceito e `daily_report_received` aparecem (≥ 1)', async () => {
      const id = uuidv4();
      const log = await capturar(async () => {
        expect((await put(g.authUid, id, corpo(occ, pti))).status).toBe(201);
        expect((await put(g.authUid, id, corpo(occ, pti))).status).toBe(200);
        expect((await put(g.authUid, id, corpo(occ, pti, { narrative: `${TEXTO} outra` }))).status).toBe(409);
        expect((await put(g.authUid, uuidv4(), corpo(occ, pti, { narrative: '   ', narrativeSource: ESPIA }))).status).toBe(400);
      });
      capturado.push(log);
      expect(count(log, id)).toBeGreaterThanOrEqual(1);
      expect(count(log, 'daily_report_received')).toBeGreaterThanOrEqual(1);
      expect(count(log, ESPIA)).toBe(0);
    });

    it('leitura do painel COM a célula: o texto sai na resposta (decifrado) e 0 ocorrências no log', async () => {
      let texto = '';
      const log = await capturar(async () => {
        const r = await lista(g.patientId);
        expect(r.status).toBe(200);
        texto = r.body.items[0].narrative;
      });
      capturado.push(log);
      expect(texto).toBe(TEXTO); // controle positivo: o texto atravessou o leitor; mesmo assim não está no log
      expect(count(log, ESPIA)).toBe(0);
    });

    it('caminho de falha do KMS (cifrar, decifrar no replay e decifrar no painel): 503/503/500 sem texto; 0 ocorrências; controle: o aviso `daily_report_narrative_kms_unavailable` aparece (≥ 1)', async () => {
      const log = await capturar(async () => {
        kms.modo = 'encrypt_lanca';
        const novo = await put(g2.authUid, uuidv4(), corpo(occ2, pti2));
        expect([novo.status, novo.body]).toEqual([503, { code: 'UPSTREAM_UNAVAILABLE' }]);
        kms.modo = 'ok';
        const id = uuidv4();
        expect((await put(g2.authUid, id, corpo(occ2, pti2))).status).toBe(201);
        kms.modo = 'decrypt_lanca';
        const replay = await put(g2.authUid, id, corpo(occ2, pti2));
        expect([replay.status, replay.body]).toEqual([503, { code: 'UPSTREAM_UNAVAILABLE' }]);
        const painel = await lista(g2.patientId);
        expect(painel.status).toBe(500);
        expect(JSON.stringify(painel.body)).not.toContain(ESPIA);
      });
      capturado.push(log);
      expect(count(log, 'daily_report_narrative_kms_unavailable')).toBeGreaterThanOrEqual(1);
      expect(count(log, 'narrative_decrypt_failed')).toBeGreaterThanOrEqual(1);
      expect(count(log, ESPIA)).toBe(0);
      expect(count(log, 'CIFRADO-ESPIA')).toBe(0);
    });
  });
});
