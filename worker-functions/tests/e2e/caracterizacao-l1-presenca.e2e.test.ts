/**
 * Caracterização L1 (patient-service) — grupo PRESENÇA (3 rotas; T280 nº 259, 260, 421; card #72, T283).
 *
 *   259 GET  /api/admin/presence/review-queue                      (fila de revisão de presença, country-scoped)
 *   260 POST /api/admin/presence/exceptions/:eventId/decision      (aprovar/recusar uma exceção)
 *   421 POST /api/internal/presence/alerts                         (job: alerta de presença à coordenação; X-Internal-Secret)
 *
 * HTTP real contra a API da stack de teste, Postgres real. O ÚNICO destino de saída destas rotas é o attendance
 * (`ATTENDANCE_SERVICE_URL`): na stack de teste ele é o `attendance-stub` (`docker-compose.attendance-stub.yml`, `ATTENDANCE_AUTH=none`).
 * O stub foi estendido de forma ADITIVA para servir fila/decisão/abertas/recusadas e REGISTRAR cada pedido recebido em `GET /_requests`:
 * esse registro é o contador da prova de "canal real NÃO chamado" (o attendance real e o canal de e-mail/in-app do alerta nunca
 * são alcançados: as respostas do 421 trazem `emailsSent/emailsFailed/inAppDelivered` = 0 e o stub vê EXATAMENTE as 2 leituras).
 * Nenhuma massa de negócio é criada: ocorrência/prestador do stub são UUIDs sintéticos que o banco não conhece.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - 259/260 repassam o código do attendance (404 EXCEPTION_NOT_FOUND, 409 EXCEPTION_ALREADY_DECIDED) com o MESMO status; o
 *     monólito não traduz nem enriquece o erro. Quem extrair o patient-service precisa manter esse mapa.
 *   - 260 manda ao attendance `countries` = TODOS os países efetivos do ator (AR+BR para o admin dos e2e), não só o do país da exceção.
 *   - 421 devolve 200 com o resumo (11 contadores) mesmo quando o attendance devolve algo que ele não consegue resolver
 *     (`unresolved`), e 500 genérico (sem código) quando o attendance cai — o job fica sem diagnóstico no corpo.
 */
import axios from 'axios';
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { staffAuth } from './helpers/staffAuth';
import { hojeAr } from './helpers/seedItinerarioB2';
import { ATTENDANCE_STUB_URL, clienteApi, headersInternos, novoPool, UUID_INEXISTENTE } from './helpers/caracterizacaoL1';

const stub = axios.create({ baseURL: ATTENDANCE_STUB_URL, validateStatus: () => true });
// O log do stub é global: um pedido tardio de outra suíte (outro caminho) não pode quebrar a igualdade exata. Só contam os caminhos que
// as rotas DESTE arquivo chamam (`/internal/v1/presence/*`); dentro deles a asserção continua exata.
const pedidosAoStub = async (): Promise<Array<Record<string, unknown>>> =>
  ((await stub.get('/_requests')).data as Array<Record<string, unknown>>).filter((r) => String(r.path).startsWith('/internal/v1/presence/'));
const soCaminhos = (rs: Array<Record<string, unknown>>): string[] => rs.map((r) => String(r.path));

const CONTADORES_421 = [
  'alerted', 'alertedPresenceOpen', 'alertedRefusedNoEntry', 'alreadyAlerted', 'unresolved', 'skippedTest',
  'inAppDelivered', 'emailsSent', 'emailsSkipped', 'emailsFailed', 'failures',
];
const ZERADO_421 = Object.fromEntries(CONTADORES_421.map((k) => [k, 0]));

describe('L1 · presença — 3 rotas (caracterização pela borda, attendance = stub)', () => {
  const api = clienteApi();
  let pool: Pool;
  let admin: Awaited<ReturnType<typeof staffAuth>>;
  let recruiter: Awaited<ReturnType<typeof staffAuth>>;
  let hoje: string;

  beforeAll(async () => {
    pool = novoPool();
    admin = await staffAuth('crl1-pr-admin', 'admin');
    recruiter = await staffAuth('crl1-pr-recruiter', 'recruiter');
    hoje = await hojeAr(pool);
    expect((await stub.get('/health')).status).toBe(200); // sem o stub de pé a stack não é a do CI: falha aqui, com causa clara
    await stub.delete('/_state');
  });

  afterAll(async () => {
    await stub.delete('/_state');
    await pool.end();
  });

  beforeEach(async () => {
    await stub.delete('/_state');
  });

  // ── 259 GET /api/admin/presence/review-queue ──────────────────────────────────────────────────────────────────────

  describe('#259 GET /api/admin/presence/review-queue', () => {
    const item = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
      kind: 'CLOCK_UNVERIFIED',
      id: 'evt-sintetico-1',
      occurrence_id: randomUUID(),
      worker_id: randomUUID(),
      slot_id: null,
      on_date: hoje,
      occurred_at: '2026-12-01T12:00:00.000Z',
      reason: 'motivo-sintetico',
      exception_kind: null,
      distance_m: null,
      accuracy_m: null,
      ...over,
    });

    it('200 `{ success, data: { country, countries, items, nextCursor } }`: país padrão = 1º país efetivo; item do attendance sem turno conhecido sai com nome/caso/horas null', async () => {
      const it1 = item();
      await stub.put('/_review_queue', { items: [it1] });

      const res = await api.get('/api/admin/presence/review-queue', { headers: admin.headers });

      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      const d = res.data.data;
      expect(Object.keys(d).sort()).toEqual(['countries', 'country', 'items', 'nextCursor']);
      expect(d.country).toBe('AR');
      expect(d.countries).toEqual(expect.arrayContaining(['AR']));
      expect(d.nextCursor).toBeNull();
      expect(d.items).toEqual([
        {
          kind: 'CLOCK_UNVERIFIED', id: 'evt-sintetico-1', occurrenceId: it1.occurrence_id, workerId: it1.worker_id, slotId: null, occurredAt: '2026-12-01T12:00:00.000Z', reason: 'motivo-sintetico', exceptionKind: null,
          distanceM: null, accuracyM: null, workerName: null, caseNumber: null, startTime: null, endTime: null, onDate: hoje,
        },
      ]);
      // contador do canal: UMA leitura ao stub, com o país resolvido e sem filtro
      expect(await pedidosAoStub()).toEqual([
        { path: '/internal/v1/presence/review-queue', auth: false, country: 'AR', kind: null, cursor: null },
      ]);
    });

    it('repassa `kind`, `cursor` e `country` ao attendance; `country` fora do escopo do ator = 403 COUNTRY_SCOPE_REQUIRED SEM chamar o stub', async () => {
      await stub.put('/_review_queue', { items: [] });
      const ok = await api.get('/api/admin/presence/review-queue?country=BR&kind=CLOCK_UNVERIFIED&cursor=abc', { headers: admin.headers });
      expect(ok.status).toBe(200);
      expect(ok.data.data).toMatchObject({ country: 'BR', items: [], nextCursor: null });
      expect(await pedidosAoStub()).toEqual([
        { path: '/internal/v1/presence/review-queue', auth: false, country: 'BR', kind: 'CLOCK_UNVERIFIED', cursor: 'abc' },
      ]);

      await stub.delete('/_state');
      const fora = await api.get('/api/admin/presence/review-queue?country=US', { headers: admin.headers });
      expect([fora.status, fora.data]).toEqual([403, { success: false, code: 'COUNTRY_SCOPE_REQUIRED' }]);
      expect(await pedidosAoStub()).toEqual([]);
    });

    it('400 INVALID_QUERY (kind desconhecido, país em minúscula, parâmetro extra por `.strict()`) sem chamar o stub', async () => {
      for (const qs of ['kind=NAO_EXISTE', 'country=ar', 'extra=1']) {
        const res = await api.get(`/api/admin/presence/review-queue?${qs}`, { headers: admin.headers });
        expect([res.status, res.data]).toEqual([400, { success: false, code: 'INVALID_QUERY' }]);
      }
      expect(await pedidosAoStub()).toEqual([]);
    });

    it('resposta inválida do attendance (item sem `occurrence_id`) = 503 UPSTREAM_UNAVAILABLE; 401 sem token; 403 para recrutador (só admin)', async () => {
      await stub.put('/_review_queue', { items: [item({ occurrence_id: 'nao-e-uuid' })] });
      const invalida = await api.get('/api/admin/presence/review-queue', { headers: admin.headers });
      expect([invalida.status, invalida.data]).toEqual([503, { success: false, code: 'UPSTREAM_UNAVAILABLE' }]);

      expect((await api.get('/api/admin/presence/review-queue')).status).toBe(401);
      const recr = await api.get('/api/admin/presence/review-queue', { headers: recruiter.headers });
      expect(recr.status).toBe(403);
      expect(recr.data).toMatchObject({ success: false });
    });
  });

  // ── 260 POST /api/admin/presence/exceptions/:eventId/decision ─────────────────────────────────────────────────────

  describe('#260 POST /api/admin/presence/exceptions/:eventId/decision', () => {
    const url = (id: string): string => `/api/admin/presence/exceptions/${id}/decision`;
    const corpo = { decision: 'APPROVED', resolution_code: 'INDOOR_CONFIRMED' };

    it('200 `{ success, data: { eventId, decision, resolutionCode } }` e o attendance recebe a decisão com o ator e os países EFETIVOS (nunca do corpo)', async () => {
      const eventId = randomUUID();
      await stub.put(`/_exceptions/${eventId}`);

      const res = await api.post(url(eventId), corpo, { headers: admin.headers });

      expect(res.status).toBe(200);
      expect(res.data).toEqual({ success: true, data: { eventId, decision: 'APPROVED', resolutionCode: 'INDOOR_CONFIRMED' } });
      expect(await pedidosAoStub()).toEqual([
        {
          path: `/internal/v1/presence/exceptions/${eventId}/decision`,
          auth: false,
          body: { decision: 'APPROVED', resolution_code: 'INDOOR_CONFIRMED', decided_by_uid: expect.any(String), countries: expect.arrayContaining(['AR']) },
        },
      ]);
    });

    it('repassa o status do attendance sem traduzir: 409 EXCEPTION_ALREADY_DECIDED na 2ª decisão e 404 EXCEPTION_NOT_FOUND para exceção desconhecida', async () => {
      const eventId = randomUUID();
      await stub.put(`/_exceptions/${eventId}`);
      expect((await api.post(url(eventId), { decision: 'REFUSED', resolution_code: 'NO_EVIDENCE' }, { headers: admin.headers })).status).toBe(200);

      const denovo = await api.post(url(eventId), { decision: 'APPROVED', resolution_code: 'INDOOR_CONFIRMED' }, { headers: admin.headers });
      expect([denovo.status, denovo.data]).toEqual([409, { success: false, code: 'EXCEPTION_ALREADY_DECIDED' }]);

      const nenhuma = await api.post(url(UUID_INEXISTENTE), corpo, { headers: admin.headers });
      expect([nenhuma.status, nenhuma.data]).toEqual([404, { success: false, code: 'EXCEPTION_NOT_FOUND' }]);
    });

    it('400 INVALID_DECISION SEM chamar o stub: id fora de UUID, decisão/código fora do enum, campo extra (`decided_by_uid` no corpo é recusado)', async () => {
      const id = randomUUID();
      const casos: Array<[string, unknown]> = [
        ['nao-e-uuid', corpo],
        [id, { decision: 'TALVEZ', resolution_code: 'INDOOR_CONFIRMED' }],
        [id, { decision: 'APPROVED', resolution_code: 'QUALQUER' }],
        [id, { decision: 'APPROVED' }],
        [id, { ...corpo, decided_by_uid: 'outra-pessoa' }],
      ];
      for (const [eventId, body] of casos) {
        const res = await api.post(url(eventId), body, { headers: admin.headers });
        expect([res.status, res.data]).toEqual([400, { success: false, code: 'INVALID_DECISION' }]);
      }
      expect(await pedidosAoStub()).toEqual([]);
    });

    it('401 sem token; 403 para recrutador (só admin) — nenhum dos dois chega ao stub', async () => {
      const eventId = randomUUID();
      await stub.put(`/_exceptions/${eventId}`);
      expect((await api.post(url(eventId), corpo)).status).toBe(401);
      const recr = await api.post(url(eventId), corpo, { headers: recruiter.headers });
      expect(recr.status).toBe(403);
      expect(recr.data).toMatchObject({ success: false });
      expect(await pedidosAoStub()).toEqual([]);
    });
  });

  // ── 421 POST /api/internal/presence/alerts ────────────────────────────────────────────────────────────────────────

  describe('#421 POST /api/internal/presence/alerts', () => {
    const url = '/api/internal/presence/alerts';

    it('200 com os 11 contadores em zero quando o attendance não tem presença aberta nem entrada recusada; o stub vê as 2 leituras e nada mais', async () => {
      const res = await api.post(url, {}, { headers: headersInternos });

      expect(res.status).toBe(200);
      expect(res.data).toEqual(ZERADO_421);
      const pedidos = await pedidosAoStub();
      expect(soCaminhos(pedidos)).toEqual(['/internal/v1/presence/open', '/internal/v1/presence/refused-without-entry']);
      expect(pedidos[0]).toMatchObject({ on_date_from: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
      expect(pedidos[1]).toMatchObject({ since: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) });
    });

    it('presença aberta que o banco não conhece = `unresolved: 1` e NENHUM alerta/e-mail/in-app (os canais de saída ficam em 0)', async () => {
      await stub.put('/_open', {
        items: [{ occurrence_id: randomUUID(), worker_id: randomUUID(), slot_id: randomUUID(), on_date: hoje }],
      });

      const res = await api.post(url, {}, { headers: headersInternos });

      expect(res.status).toBe(200);
      expect(res.data).toEqual({ ...ZERADO_421, unresolved: 1 });
      expect(res.data.emailsSent + res.data.emailsFailed + res.data.inAppDelivered + res.data.alerted).toBe(0);
      expect(soCaminhos(await pedidosAoStub())).toEqual(['/internal/v1/presence/open', '/internal/v1/presence/refused-without-entry']);
    });

    it('resposta inválida do attendance (presença aberta sem `slot_id` UUID) = 500 genérico `{ error }` — LISTA: sem código no corpo', async () => {
      await stub.put('/_open', { items: [{ occurrence_id: randomUUID(), worker_id: randomUUID(), slot_id: 'x', on_date: hoje }] });
      const res = await api.post(url, {}, { headers: headersInternos });
      expect([res.status, res.data]).toEqual([500, { error: 'Internal server error' }]);
    });

    it('403 sem `X-Internal-Secret` ou com segredo errado — o stub não é consultado', async () => {
      const sem = await api.post(url, {});
      expect(sem.status).toBe(403);
      const errado = await api.post(url, {}, { headers: { 'X-Internal-Secret': 'segredo-errado' } });
      expect(errado.status).toBe(403);
      expect(await pedidosAoStub()).toEqual([]);
    });
  });
});
