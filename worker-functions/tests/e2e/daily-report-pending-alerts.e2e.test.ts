/**
 * change reporte-diario-pendente-om-cifra (T038, D840/DC-6) — `POST /api/internal/daily-report/pending-alerts` pela BORDA HTTP.
 *
 * (A) Express real montado PELA MESMA função que o `index.ts` usa (`mountDailyReportPendingAlertsInternal`: `systemContextMiddleware` + `internalAuthMiddleware` + rota), caso de uso REAL com os adapters reais
 *     (leitor HTTP do attendance contra o STUB na fronteira de saída, itinerário, existência, store e canais em Postgres real). A ÚNICA troca é o
 *     resolvedor de destinatários: ele depende de grupo/célula e este teste NÃO escreve em tabela de grupo; o resolvedor real tem teste próprio.
 *     O e-mail passa pelo `EmailService` real: em NODE_ENV=test vira SKIPPED_TEST (`emailsSkipped`), nada sai.
 * (B) O processo REAL da API (a montagem de verdade do `index.ts`): sem segredo → 403; com segredo e o attendance sem saída fechada → 200 só com contagens.
 * Dado 100% sintético; nenhum texto clínico; nenhum canal real.
 */
import axios from 'axios';
import express from 'express';
import request from 'supertest';
import { Pool } from 'pg';
import { catalogoItens, inserirPti, semearGuarda, limparGuarda, type Guarda } from './helpers/seedDailyReport092';
import { occurrenceIdOf } from '../../src/modules/case/infrastructure/WorkerItineraryReader';
import { DailyReportPendingAlertUseCase } from '../../src/modules/case/application/DailyReportPendingAlertUseCase';
import { DailyReportPendingAlertsInternalController } from '../../src/modules/case/interfaces/controllers/DailyReportPendingAlertsInternalController';
import { createDailyReportPendingAlertsInternalRoutes, mountDailyReportPendingAlertsInternal } from '../../src/modules/case/interfaces/routes/dailyReportPendingAlertsInternalRoutes';
import { HttpAttendancePresenceAlertReader } from '../../src/modules/case/infrastructure/HttpAttendancePresenceAlertReader';
import { ItineraryShiftDirectory } from '../../src/modules/case/infrastructure/ItineraryShiftDirectory';
import { PgDailyReportExistence } from '../../src/modules/case/infrastructure/PgDailyReportExistence';
import { PgCoordinationAlertStore } from '../../src/modules/case/infrastructure/PgCoordinationAlertStore';
import { InAppCoordinationAlertChannel } from '../../src/modules/case/infrastructure/InAppCoordinationAlertChannel';
import { EmailCoordinationAlertChannel } from '../../src/modules/case/infrastructure/EmailCoordinationAlertChannel';
import { internalAuthMiddleware } from '../../src/modules/notification';

const API_URL = process.env.API_URL || 'http://localhost:8080';
const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const STUB_URL = process.env.ATTENDANCE_STUB_URL || 'http://localhost:59070';
const SECRET = process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only';
const TAG = 'e2e599-pend';
const ROUTE = '/api/internal/daily-report/pending-alerts';
const RECIPIENT = { uid: 'e2e599-coord-1', email: 'coord1@example.test', countries: ['AR'] };
const HOUR = 3_600_000;

describe('POST /api/internal/daily-report/pending-alerts @integration', () => {
  let pool: Pool;
  let g: Guarda;
  let occ: string;
  let app: express.Express;

  const post = (body?: object, secret: string | null = SECRET) => {
    const r = request(app).post(ROUTE);
    if (secret !== null) r.set('X-Internal-Secret', secret);
    return r.send(body ?? {});
  };
  const alertRows = async () => (await pool.query(`SELECT alert_id, kind FROM coordination_alert WHERE occurrence_id = $1`, [occ])).rows;
  const deliveries = async () => (await pool.query(
    `SELECT d.channel, d.status FROM coordination_alert_delivery d JOIN coordination_alert a ON a.alert_id = d.alert_id WHERE a.occurrence_id = $1 ORDER BY d.channel`, [occ])).rows;
  const events = async () => Number((await pool.query(
    `SELECT count(*) AS n FROM notification_events e JOIN notifications n ON n.event_id = e.id WHERE e.type_code = 'DAILY_REPORT_PENDING' AND e.patient_id = $1`, [g.patientId])).rows[0].n);
  const fixarSaida = (closedAt: Date) => axios.put(`${STUB_URL}/_closed`, {
    items: [{ occurrence_id: occ, worker_id: g.workerId, slot_id: g.slotSegId, on_date: g.onDate, closed_at: closedAt.toISOString(), exit_source: 'APP' }],
  });

  beforeAll(async () => {
    process.env.INTERNAL_TOKEN_SECRET ??= SECRET; // o `internalAuthMiddleware` do processo do teste compara com o env dele
    pool = new Pool({ connectionString: DATABASE_URL, max: 4 });
    await limparGuarda(pool, TAG);
    const cat = await catalogoItens(pool);
    g = await semearGuarda(pool, TAG);
    await inserirPti(pool, { patientId: g.patientId, serviceId: g.serviceId, start: '2026-01-01', end: '2027-12-31', objectiveIds: [cat.objSn], activityIds: [cat.actSn] });
    occ = occurrenceIdOf(g.slotSegId, g.onDate, g.workerId);

    const useCase = new DailyReportPendingAlertUseCase(
      new HttpAttendancePresenceAlertReader({ baseUrl: STUB_URL, authNone: true, timeoutMs: 3000 }),
      new ItineraryShiftDirectory(pool),
      new PgDailyReportExistence(pool),
      { resolve: async () => [RECIPIENT] },
      new PgCoordinationAlertStore(pool),
      new InAppCoordinationAlertChannel(),
      new EmailCoordinationAlertChannel(),
      { lookbackHours: 24 * 30 }, // a guarda da massa é a segunda-feira anterior (até 7 dias atrás)
    );
    app = express();
    app.use(express.json());
    mountDailyReportPendingAlertsInternal(app, new DailyReportPendingAlertsInternalController(useCase)); // a MESMA montagem do index.ts
    await axios.delete(`${STUB_URL}/_state`);
  });
  afterAll(async () => {
    await axios.delete(`${STUB_URL}/_state`).catch(() => undefined);
    await pool.query(`DELETE FROM coordination_alert_delivery WHERE alert_id IN (SELECT alert_id FROM coordination_alert WHERE occurrence_id = $1)`, [occ]);
    await pool.query(`DELETE FROM coordination_alert WHERE occurrence_id = $1`, [occ]);
    await pool.query(`DELETE FROM notification_events WHERE patient_id = $1`, [g.patientId]);
    await limparGuarda(pool, TAG);
    await pool.end();
  });

  describe('(A) fluxo completo, montado como o index.ts', () => {
    it('sem segredo ou com segredo errado → 403 e nada gravado', async () => {
      await fixarSaida(new Date(Date.now() - 5 * HOUR));
      expect((await post({}, null)).status).toBe(403);
      expect((await post({}, 'segredo-errado')).status).toBe(403);
      expect(await alertRows()).toHaveLength(0);
    });

    it('corpo inválido (dryRun não booleano, chave extra) → 400 sem eco do que veio', async () => {
      for (const ruim of [{ dryRun: 'sim' }, { outra: 1 }]) {
        const r = await post(ruim);
        expect([r.status, r.body]).toEqual([400, { error: 'invalid_body' }]);
      }
    });

    it('dryRun:true → 200, o atraso é medido (pending 1) e NADA é gravado (0 alertas, 0 entregas, 0 eventos)', async () => {
      const r = await post({ dryRun: true });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ dryRun: true, candidates: 1, pending: 1, alerted: 0, inAppDelivered: 0, failures: 0 });
      expect(await alertRows()).toHaveLength(0);
      expect(await deliveries()).toHaveLength(0);
      expect(await events()).toBe(0);
    });

    it('1ª chamada real → 1 linha coordination_alert (DAILY_REPORT_PENDING), entregas IN_APP + EMAIL e 1 evento por destinatário; e-mail em teste = emailsSkipped', async () => {
      const r = await post({});
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ dryRun: false, alerted: 1, inAppDelivered: 1, emailsSent: 0, emailsSkipped: 1, emailsFailed: 0, failures: 0 });
      expect((await alertRows()).map((a) => a.kind)).toEqual(['DAILY_REPORT_PENDING']);
      expect(await deliveries()).toEqual([{ channel: 'EMAIL', status: 'SKIPPED_TEST' }, { channel: 'IN_APP', status: 'SENT' }]);
      expect(await events()).toBe(1);
    });

    it('2ª chamada → 0 linhas novas (alreadyAlerted 1), 1 evento só', async () => {
      const r = await post({});
      expect(r.body).toMatchObject({ alerted: 0, alreadyAlerted: 1, failures: 0 });
      expect(await alertRows()).toHaveLength(1);
      expect(await events()).toBe(1);
    });

    it('a resposta carrega só contagens e o flag dryRun (nenhum id, uid ou e-mail)', async () => {
      const r = await post({ dryRun: true });
      const wire = JSON.stringify(r.body);
      for (const proibido of [occ, g.workerId, g.patientId, RECIPIENT.uid, RECIPIENT.email]) expect(wire).not.toContain(proibido);
      expect(Object.values(r.body).every((v) => typeof v === 'number' || typeof v === 'boolean')).toBe(true);
    });

    it('attendance fora do ar → 500 sem corpo útil (o Scheduler re-tenta)', async () => {
      const fora = new DailyReportPendingAlertsInternalController(new DailyReportPendingAlertUseCase(
        new HttpAttendancePresenceAlertReader({ baseUrl: 'http://127.0.0.1:1', authNone: true, timeoutMs: 300 }),
        new ItineraryShiftDirectory(pool), new PgDailyReportExistence(pool), { resolve: async () => [RECIPIENT] }, new PgCoordinationAlertStore(pool),
        new InAppCoordinationAlertChannel(), new EmailCoordinationAlertChannel(), { lookbackHours: 48 },
      ));
      const a = express();
      a.use(express.json());
      a.use('/api/internal', internalAuthMiddleware, createDailyReportPendingAlertsInternalRoutes(fora));
      const r = await request(a).post(ROUTE).set('X-Internal-Secret', SECRET).send({});
      expect([r.status, r.body]).toEqual([500, { error: 'Internal server error' }]);
    });
  });

  describe('(B) o processo REAL da API (montagem do index.ts)', () => {
    const http = axios.create({ baseURL: API_URL, validateStatus: () => true });

    it('sem segredo → 403 (internalAuthMiddleware na montagem real)', async () => {
      expect((await http.post(ROUTE, {})).status).toBe(403);
      expect((await http.post(ROUTE, {}, { headers: { 'X-Internal-Secret': 'segredo-errado' } })).status).toBe(403);
    });

    it('com segredo e nenhuma saída fechada no attendance → 200 só com contagens (candidates 0) e 0 linhas novas; dryRun idem', async () => {
      await axios.delete(`${STUB_URL}/_state`);
      const antes = Number((await pool.query(`SELECT count(*) AS n FROM coordination_alert WHERE kind = 'DAILY_REPORT_PENDING'`)).rows[0].n);
      for (const body of [{ dryRun: true }, {}]) {
        const r = await http.post(ROUTE, body, { headers: { 'X-Internal-Secret': SECRET } });
        expect(r.status).toBe(200);
        expect(r.data).toMatchObject({ candidates: 0, alerted: 0, failures: 0 });
        expect(Object.values(r.data).every((v) => typeof v === 'number' || typeof v === 'boolean')).toBe(true);
      }
      expect(Number((await pool.query(`SELECT count(*) AS n FROM coordination_alert WHERE kind = 'DAILY_REPORT_PENDING'`)).rows[0].n)).toBe(antes);
    });
  });
});
